import { NextResponse } from "next/server";
import { IssueBillOrInvoiceInputSchema } from "@hkharp/contracts";
import { crmRules, getAppSettings, requireSharedDb } from "@hkharp/db";
import {
  applyPromotionRules,
  calculateBillTotals,
  calculateCrmPoints,
  createIssuedInvoice,
  parsePosRoundSpec,
  posRound,
  type PromotionRule,
} from "@hkharp/domain";

export async function POST(request: Request) {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = IssueBillOrInvoiceInputSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: "Validation failed", issues: parsed.error.issues }, { status: 400 });
  }

  let promoRules: PromotionRule[] = [];
  let enabledRids: Set<number> | undefined;
  let storedRoundOpts: { roundLevel?: number; billItemRound?: string; billTotalRound?: string } | undefined;

  const rawBody = (raw && typeof raw === "object" ? raw : {}) as {
    promotionRules?: PromotionRule[];
    roundSpec?: string;
  };
  try {
    const [settings, ruleRows] = await Promise.all([
      getAppSettings(),
      requireSharedDb()
        .db.select({ legacyRid: crmRules.legacyRid, enabled: crmRules.enabled })
        .from(crmRules),
    ]);
    if (Array.isArray(rawBody.promotionRules)) {
      promoRules = rawBody.promotionRules;
    } else {
      const stored = settings.promotion_rules as { rules?: PromotionRule[] } | undefined;
      if (Array.isArray(stored?.rules)) promoRules = stored.rules;
    }
    if (ruleRows.length > 0) {
      enabledRids = new Set(ruleRows.filter((r) => Boolean(r.enabled)).map((r) => r.legacyRid));
    }
    const ep = settings.erun_pos_params as Record<string, unknown> | undefined;
    if (ep) {
      const rl = Number(ep.roundLevel ?? 0);
      storedRoundOpts = {
        roundLevel: rl === 1 || rl === 2 ? rl : 0,
        billItemRound: typeof ep.billItemRound === "string" ? ep.billItemRound : "1U",
        billTotalRound: typeof ep.billTotalRound === "string" ? ep.billTotalRound : "10U",
      };
    }
  } catch {
    if (Array.isArray(rawBody.promotionRules)) {
      promoRules = rawBody.promotionRules;
    }
  }

  const promoResult = applyPromotionRules(
    parsed.data.lines.map((line) => ({
      sku: line.sku,
      categoryC1: line.categoryC1,
      quantity: line.quantity,
      unitPriceHkd: line.unitPriceHkd,
      discountRate: line.discountRate,
    })),
    promoRules,
  );

  const totals = calculateBillTotals(
    parsed.data.lines.map((line, i) => ({
      sku: line.sku,
      quantity: line.quantity,
      unitPriceHkd: line.unitPriceHkd,
      discountRate: promoResult.lines[i]?.discountRate ?? line.discountRate,
      lineDiscountAmountHkd: line.lineDiscountAmountHkd,
      dk: i + 1,
    })),
    rawBody.roundSpec ? undefined : storedRoundOpts,
  );

  const preRoundNet = Math.max(0, totals.netAmountHkd - promoResult.billDiscountHkd);
  let roundedNetAmountHkd = preRoundNet;
  if (rawBody.roundSpec) {
    const roundRule = parsePosRoundSpec(rawBody.roundSpec);
    roundedNetAmountHkd = posRound(preRoundNet, roundRule.unit, roundRule.mode);
  }

  const crm = calculateCrmPoints(
    parsed.data.lines.map((line, idx) => ({
      sku: line.sku,
      categoryC1: line.categoryC1,
      quantity: line.quantity,
      lineNetAmountHkd: totals.lines[idx]?.netHkd ?? 0,
      excludeFromCrmBonus: line.excludeFromCrmBonus,
    })),
    parsed.data.customerCurrentPoints,
    enabledRids ? { enabledRids } : undefined,
  );

  if (!crm.redemptionAllowed) {
    return NextResponse.json({ error: crm.redemptionError }, { status: 422 });
  }

  const nowIso = new Date().toISOString();
  const invoice = createIssuedInvoice({
    invoiceNo: `${parsed.data.docType === "SALES_INVOICE" ? "INV" : "POS"}-${String(parsed.data.shopId).padStart(2, "0")}${String(parsed.data.terminalId ?? 1).padStart(2, "0")}-PREVIEW`,
    docType: parsed.data.docType,
    netAmountHkd: roundedNetAmountHkd,
    issuedAtIso: nowIso,
    initialPayments: parsed.data.initialPayments.map((p) => ({
      tenderCode: p.tenderCode,
      amountHkd: p.amountHkd,
      paidAtIso: p.paidAtIso ?? nowIso,
      referenceNo: p.referenceNo,
    })),
  });

  return NextResponse.json({
    totals,
    promotions: promoResult,
    roundedNetAmountHkd,
    crm,
    invoice,
  });
}
