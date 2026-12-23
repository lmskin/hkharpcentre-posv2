import { NextResponse } from "next/server";
import { IssueBillOrInvoiceInputSchema } from "@hkharp/contracts";
import { crmRules, getAppSettings, requireSharedDb, validateCouponForCart } from "@hkharp/db";
import {
  applyPromotionRules,
  calculateBillTotals,
  calculateCrmPoints,
  createIssuedInvoice,
  parsePosRoundSpec,
  posRound,
  type PromotionRule,
} from "@hkharp/domain";
import { requireAuthenticatedSession } from "@/lib/session";

export async function POST(request: Request) {
  const auth = await requireAuthenticatedSession(1);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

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
      getAppSettings(auth.session.shopId),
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
      isFixedPrice: line.isFixedPrice,
    })),
    promoRules,
  );

  let couponDiscountHkd = 0;
  if (parsed.data.couponCode) {
    try {
      const preCoupon = Math.max(
        0,
        parsed.data.lines.reduce(
          (s, l, i) => s + l.quantity * l.unitPriceHkd * (1 - (promoResult.lines[i]?.discountRate ?? l.discountRate)),
          0,
        ) - promoResult.billDiscountHkd - (parsed.data.billDiscountHkd ?? 0),
      );
      const { coupon } = await validateCouponForCart(parsed.data.couponCode, preCoupon);
      couponDiscountHkd = Math.min(coupon.faceValueHkd, preCoupon);
    } catch (err) {
      return NextResponse.json({ error: err instanceof Error ? err.message : "Invalid coupon" }, { status: 422 });
    }
  }

  const combinedBillDiscountHkd =
    promoResult.billDiscountHkd + (parsed.data.billDiscountHkd ?? 0) + couponDiscountHkd;

  const totals = calculateBillTotals(
    parsed.data.lines.map((line, i) => ({
      sku: line.sku,
      quantity: line.quantity,
      unitPriceHkd: line.unitPriceHkd,
      discountRate: promoResult.lines[i]?.discountRate ?? line.discountRate,
      lineDiscountAmountHkd: line.lineDiscountAmountHkd,
      dk: i + 1,
    })),
    rawBody.roundSpec
      ? { billDiscountHkd: combinedBillDiscountHkd }
      : { ...storedRoundOpts, billDiscountHkd: combinedBillDiscountHkd },
  );

  let roundedNetAmountHkd = totals.netAmountHkd;
  if (rawBody.roundSpec) {
    const roundRule = parsePosRoundSpec(rawBody.roundSpec);
    roundedNetAmountHkd = Math.max(0, posRound(totals.netAmountHkd, roundRule.unit, roundRule.mode));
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

  try {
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
      couponDiscountHkd,
      roundedNetAmountHkd,
      crm,
      invoice,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to calculate invoice preview" },
      { status: 422 },
    );
  }
}
