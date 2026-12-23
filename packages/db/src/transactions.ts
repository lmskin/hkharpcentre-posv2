import crypto from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { BillDocType, RecordPaymentInput, TenderCode } from "@hkharp/contracts";
import {
  calculateBillTotals,
  calculateCrmPoints,
  createIssuedInvoice,
  fromScaled4,
  roundToCents,
  settleInvoicePayment,
  toScaled4,
} from "@hkharp/domain";
import type { HarpDb } from "./client";
import { allocateNextDocumentNumberInTx } from "./sequence";
import { restoreCouponForVoidedInvoice } from "./erun-maint";
import { auditLogs } from "./schema/org-auth";
import { products } from "./schema/catalog";
import { crmPointLedger, crmRules, customers } from "./schema/crm";
import { harpInventory } from "./schema/harps";
import { billLines, bills, deliveryOrders, pettyCashVouchers } from "./schema/sales-ar";
import { billPayments, octopusTransactions, payMethods } from "./schema/payments";
import {
  appSettings,
  dailyHourlySales,
  dayEndBatches,
  dayEndTenderCounts,
  stockBalances,
  stockMovements,
  stockTakeLines,
  stockTakes,
} from "./schema/stock-ops";

interface RuntimeTxConfig {
  enabledRids: Set<number>;
  roundLevel: number;
  billItemRound: string;
  billTotalRound: string;
  allowNegStockSelling: boolean;
  allowZeroDeposit: boolean;
}

async function loadRuntimeTxConfig(tx: DbTransaction): Promise<RuntimeTxConfig> {
  const [ruleRows, paramRows] = await Promise.all([
    tx.select({ legacyRid: crmRules.legacyRid, enabled: crmRules.enabled }).from(crmRules),
    tx
      .select({ settingValue: appSettings.settingValue })
      .from(appSettings)
      .where(and(eq(appSettings.shopId, 0), eq(appSettings.settingKey, "erun_pos_params")))
      .limit(1),
  ]);
  const enabledRids =
    ruleRows.length > 0
      ? new Set(ruleRows.filter((r) => Boolean(r.enabled)).map((r) => r.legacyRid))
      : new Set([1, 2, 3]);
  const raw = (paramRows[0]?.settingValue ?? {}) as Record<string, unknown>;
  const rl = Number(raw.roundLevel ?? 0);
  return {
    enabledRids,
    roundLevel: rl === 1 || rl === 2 ? rl : 0,
    billItemRound: typeof raw.billItemRound === "string" ? raw.billItemRound : "1U",
    billTotalRound: typeof raw.billTotalRound === "string" ? raw.billTotalRound : "10U",
    allowNegStockSelling: raw.allowNegStockSelling !== false,
    allowZeroDeposit: raw.allowZeroDeposit !== false,
  };
}

const OFFICE_ONLY_DOC_TYPES: BillDocType[] = [
  "GOODS_RECEIPT",
  "PURCHASE_RETURN",
  "STOCK_TRANSFER_OUT",
  "STOCK_TRANSFER_IN",
  "WRITE_OFF",
  "STOCK_ADJUSTMENT",
  "STOCKTAKE",
];
const NO_STOCK_DOC_TYPES: BillDocType[] = ["PETTY_PAYOUT", "CRM_POINT_TXN"];

async function resolveOrEnsurePayMethodId(tx: DbTransaction, tenderCode: TenderCode): Promise<number> {
  const [pmRow] = await tx.select().from(payMethods).where(eq(payMethods.code, tenderCode)).limit(1);
  if (pmRow) {
    if (!pmRow.active) {
      throw new Error(`付款方式 ${tenderCode} 已停用`);
    }
    return pmRow.id;
  }
  if (tenderCode === "ALIPAY" || tenderCode === "WECHAT_PAY") {
    const nameZh = tenderCode === "ALIPAY" ? "支付寶" : "WeChat Pay";
    const nameEn = tenderCode === "ALIPAY" ? "Alipay" : "WeChat Pay";
    await tx
      .insert(payMethods)
      .values({
        legacyPm: null,
        code: tenderCode,
        mode: "credit_card_standalone",
        nameZh,
        nameEn,
        active: true,
      })
      .onDuplicateKeyUpdate({ set: { nameZh, nameEn, active: true } });
    const [inserted] = await tx.select().from(payMethods).where(eq(payMethods.code, tenderCode)).limit(1);
    if (inserted) return inserted.id;
  }
  throw new Error(`Unsupported tender code: ${tenderCode}`);
}

async function applyStockAndCrmForBillLinesInTx(
  tx: DbTransaction,
  params: {
    billId: number;
    invoiceNo: string;
    shopId: number;
    docType: BillDocType;
    customerId: number | null;
    lines: Array<{
      productId: number | null;
      sku: string;
      categoryC1: number;
      quantity: number;
      unitPriceHkd: number;
      lineTotalHkd: number;
      excludeFromCrmBonus?: boolean;
    }>;
    now: Date;
    auditSuffix: string;
  },
) {
  const runtimeCfg = await loadRuntimeTxConfig(tx);
  const existingLedger = params.customerId
    ? await tx
        .select({ id: crmPointLedger.id })
        .from(crmPointLedger)
        .where(eq(crmPointLedger.billId, params.billId))
        .limit(1)
    : [];
  let customerPoints = 0;
  if (params.customerId && existingLedger.length === 0) {
    const custRows = await tx
      .select({ id: customers.id, pointsBalance: customers.pointsBalance })
      .from(customers)
      .where(eq(customers.id, params.customerId))
      .for("update");
    customerPoints = custRows[0]?.pointsBalance ?? 0;
  }
  const crm = calculateCrmPoints(
    params.lines.map((l) => ({
      sku: l.sku,
      categoryC1: l.categoryC1,
      quantity: l.quantity,
      lineNetAmountHkd: l.lineTotalHkd,
      excludeFromCrmBonus: Boolean(l.excludeFromCrmBonus),
    })),
    customerPoints,
    { enabledRids: runtimeCfg.enabledRids },
  );
  if (!crm.redemptionAllowed) {
    throw new Error(crm.redemptionError ?? "Insufficient CRM points");
  }
  if (params.customerId && existingLedger.length === 0) {
    const signedDelta = params.docType === "SALES_RETURN" ? -crm.earnedPoints : crm.netPointDelta;
    if (signedDelta !== 0) {
      await tx.insert(crmPointLedger).values({
        customerId: params.customerId,
        billId: params.billId,
        ruleRid: crm.redeemedPoints > 0 ? 3 : 1,
        deltaPoints: signedDelta,
        reason: `Bill ${params.invoiceNo} ${params.auditSuffix} (${signedDelta >= 0 ? `+${signedDelta}` : signedDelta})`,
      });
      await tx
        .update(customers)
        .set({ pointsBalance: sql`${customers.pointsBalance} + ${signedDelta}` })
        .where(eq(customers.id, params.customerId));
    }
  }

  if (!NO_STOCK_DOC_TYPES.includes(params.docType)) {
    const existingMovements = await tx
      .select({ id: stockMovements.id })
      .from(stockMovements)
      .where(eq(stockMovements.billId, params.billId))
      .limit(1);
    if (existingMovements.length === 0) {
      const { xc } = prefixForDocType(params.docType);
      for (const l of params.lines) {
        if (!l.productId) continue;
        let sign = -1;
        let moveType = "SALE";
        if (params.docType === "SALES_RETURN") { sign = 1; moveType = "RETURN"; }
        else if (params.docType === "GOODS_RECEIPT") { sign = 1; moveType = "PURCHASE_IN"; }
        else if (params.docType === "PURCHASE_RETURN") { sign = -1; moveType = "PURCHASE_RETURN"; }
        else if (params.docType === "STOCK_TRANSFER_OUT") { sign = -1; moveType = "TRANSFER_OUT"; }
        else if (params.docType === "STOCK_TRANSFER_IN") { sign = 1; moveType = "TRANSFER_IN"; }
        else if (params.docType === "WRITE_OFF") { sign = -1; moveType = "WRITE_OFF"; }
        else if (params.docType === "STOCK_ADJUSTMENT") { sign = 1; moveType = "ADJUST"; }
        else if (params.docType === "STOCKTAKE") { sign = 0; moveType = "STOCKTAKE"; }

        const balRows = await tx
          .select()
          .from(stockBalances)
          .where(and(eq(stockBalances.shopId, params.shopId), eq(stockBalances.productId, l.productId)))
          .for("update");
        const currentQty = Number(balRows[0]?.onHandQty ?? 0);
        const currentCost = Number(balRows[0]?.movingAvgCost ?? 0);
        const delta = params.docType === "STOCKTAKE" ? l.quantity - currentQty : sign * l.quantity;
        const nextQty = params.docType === "STOCKTAKE" ? l.quantity : currentQty + delta;
        if (
          (params.docType === "RETAIL_SALE" || params.docType === "SALES_INVOICE") &&
          !runtimeCfg.allowNegStockSelling &&
          delta < 0 &&
          nextQty < -0.0001
        ) {
          throw new Error(`庫存不足（已禁止負庫存銷售）：${l.sku} 現存 ${currentQty}`);
        }
        if (balRows.length === 0) {
          await tx.insert(stockBalances).values({
            shopId: params.shopId,
            productId: l.productId,
            onHandQty: nextQty.toFixed(4),
            movingAvgCost: currentCost.toFixed(4),
          });
        } else {
          await tx
            .update(stockBalances)
            .set({ onHandQty: nextQty.toFixed(4), updatedAt: params.now })
            .where(eq(stockBalances.id, balRows[0]!.id));
        }
        await tx.insert(stockMovements).values({
          shopId: params.shopId,
          productId: l.productId,
          billId: params.billId,
          movementType: moveType,
          legacyXc: xc,
          onHandDelta: delta.toFixed(4),
          unitCost: currentCost.toFixed(4),
          movingAvgCostAfter: currentCost.toFixed(4),
        });
      }
    }
  }
}

async function resolveHarpCustomerLabelInTx(
  tx: DbTransaction,
  customerId: number | null | undefined,
): Promise<{ customerName: string; customerTel: string }> {
  if (!customerId) return { customerName: "", customerTel: "" };
  const [cRow] = await tx
    .select({
      nameZh: customers.nameZh,
      nameEn: customers.nameEn,
      legacyId: customers.legacyId,
      phone: customers.phone,
      phone2: customers.phone2,
    })
    .from(customers)
    .where(eq(customers.id, customerId))
    .limit(1);
  if (!cRow) return { customerName: "", customerTel: "" };
  const displayName = (cRow.nameEn || cRow.nameZh || "").trim();
  const lid = (cRow.legacyId || "").trim();
  const customerName = displayName && lid ? `${displayName} (${lid})` : displayName || (lid ? `(${lid})` : "");
  const customerTel = (cRow.phone || cRow.phone2 || "").trim();
  return { customerName, customerTel };
}

async function promoteHeldBillOnPaymentInTx(
  tx: DbTransaction,
  bill: typeof bills.$inferSelect,
  now: Date,
) {
  if (bill.status !== "held") return;
  const rows = await tx
    .select({
      productId: billLines.productId,
      sku: billLines.sku,
      categoryC1: billLines.categoryC1,
      quantity: billLines.quantity,
      unitPrice: billLines.unitPrice,
      lineTotal: billLines.lineTotal,
      cancelled: billLines.cancelled,
      legacyDk: billLines.legacyDk,
      serialNo: billLines.serialNo,
      excludeFromCrmBonus: products.excludeFromCrmBonus,
    })
    .from(billLines)
    .leftJoin(products, eq(products.id, billLines.productId))
    .where(eq(billLines.billId, bill.id));

  const activeLines = rows
    .filter((r) => !r.cancelled && r.legacyDk > 0)
    .map((r) => ({
      productId: r.productId,
      sku: r.sku,
      categoryC1: r.categoryC1,
      quantity: Number(r.quantity),
      unitPriceHkd: Number(r.unitPrice),
      lineTotalHkd: Number(r.lineTotal),
      serialNo: (r.serialNo ?? "").trim(),
      excludeFromCrmBonus: Boolean(r.excludeFromCrmBonus),
    }));

  await applyStockAndCrmForBillLinesInTx(tx, {
    billId: bill.id,
    invoiceNo: bill.invoiceNo,
    shopId: bill.shopId,
    docType: bill.docType as BillDocType,
    customerId: bill.customerId,
    lines: activeLines,
    now,
    auditSuffix: "promoted from held",
  });

  const serials = activeLines.map((l) => l.serialNo).filter((s) => s.length > 0);
  if (serials.length > 0 && (bill.docType === "RETAIL_SALE" || bill.docType === "SALES_INVOICE")) {
    const { customerName, customerTel } = await resolveHarpCustomerLabelInTx(tx, bill.customerId);
    for (const sn of serials) {
      await tx
        .update(harpInventory)
        .set({
          hInvoiceNo: bill.invoiceNo,
          customerId: bill.customerId ?? null,
          ...(customerName ? { customerName } : {}),
          ...(customerTel ? { customerTel } : {}),
          inventoryStatus: "SOLD_PENDING_DELIVERY",
          paymentRemark: "Deposit",
          updatedAt: now,
        })
        .where(eq(harpInventory.serialNo, sn));
    }
  }
}

export function calculateVoidStockDelta(docType: string, quantity: number, originalDelta?: number): number {
  if (docType === "STOCK_ADJUSTMENT" || docType === "STOCKTAKE") {
    if (originalDelta === undefined) throw new Error("Original stock adjustment movement is required for void");
    return -originalDelta;
  }
  const reverseSign =
    docType === "SALES_RETURN" || docType === "GOODS_RECEIPT" || docType === "STOCK_TRANSFER_IN" ? -1 : 1;
  return reverseSign * quantity;
}

export function formatHktBusinessDate(date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Hong_Kong",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

/** Formats 19-char legacy V47 RL keys (e.g. R992609010110127547 -> R9901127547) matching legacy ByBill reports. */
export function formatLegacyByBill(invoiceNo: string): string {
  const trimmed = invoiceNo.trim();
  if (/^[RT]\d{18}$/.test(trimmed)) {
    return trimmed.slice(0, 3) + trimmed.slice(9, 11) + trimmed.slice(13);
  }
  return trimmed;
}

/** Splits a delivery address across up to 3 lines for legacy Delivery.xls columns. */
export function splitDeliveryAddressLines(raw: string | null | undefined): [string, string, string] {
  const cleaned = (raw ?? "").trim();
  if (!cleaned) return ["", "", ""];
  const parts = cleaned
    .split(/\r?\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length >= 2) {
    return [
      parts[0]!.slice(0, 200),
      (parts[1] ?? "").slice(0, 200),
      parts.slice(2).join(", ").slice(0, 200),
    ];
  }
  return [cleaned.slice(0, 200), "", ""];
}

function prefixForDocType(docType: BillDocType): { prefix: string; xc: number; xt: number; sd: number } {
  switch (docType) {
    case "SALES_INVOICE":
      return { prefix: "INV", xc: 23, xt: 6, sd: -1 };
    case "SALES_RETURN":
      return { prefix: "RTN", xc: 9, xt: 1, sd: 1 };
    case "PETTY_PAYOUT":
      return { prefix: "PAY", xc: 12, xt: 5, sd: 1 };
    case "GOODS_RECEIPT":
      return { prefix: "GRC", xc: 1, xt: 5, sd: 1 };
    case "PURCHASE_RETURN":
      return { prefix: "PRC", xc: 4, xt: 2, sd: -1 };
    case "STOCK_TRANSFER_OUT":
      return { prefix: "TRF", xc: 13, xt: 5, sd: -1 };
    case "STOCK_TRANSFER_IN":
      return { prefix: "TRI", xc: 14, xt: 5, sd: 1 };
    case "WRITE_OFF":
      return { prefix: "WOF", xc: 10, xt: 5, sd: -1 };
    case "STOCK_ADJUSTMENT":
      return { prefix: "ADJ", xc: 15, xt: 5, sd: 1 };
    case "STOCKTAKE":
      return { prefix: "STK", xc: 93, xt: 11, sd: 0 };
    case "CRM_POINT_TXN":
      return { prefix: "CRM", xc: 54, xt: 17, sd: 0 };
    default:
      return { prefix: "POS", xc: 99, xt: 1, sd: -1 };
  }
}

export interface CreateBillOrInvoiceTxInput {
  clientIdempotencyKey: string;
  shopId: number;
  terminalId: number;
  staffId: number;
  actorStaffId?: number;
  docType: BillDocType;
  status?: "completed" | "held";
  amendInvoiceNo?: string;
  supersedeInvoiceNo?: string;
  createDeliveryOrder?: boolean;
  deliveryInfo?: {
    scheduledDate?: string;
    recipientPhone?: string;
    deliveryAddress?: string;
    remarks?: string;
  };
  businessDateOverride?: string;
  sourceTable?: "POS_V2" | "OfficeXHeader";
  legacySc?: string | null;
  customerId?: number;
  lines: Array<{
    sku: string;
    nameZh: string;
    nameEn?: string;
    categoryC1: number;
    quantity: number;
    stockQuantity?: number;
    unitPriceHkd: number;
    discountRate?: number;
    lineDiscountAmountHkd?: number;
    excludeFromCrmBonus?: boolean;
    notes?: string;
    serialNo?: string;
  }>;
  initialPayments: RecordPaymentInput[];
  billDiscountHkd?: number;
  notes?: string;
}

export async function createBillOrInvoiceTx(db: HarpDb, input: CreateBillOrInvoiceTxInput) {
  const existing = await db
    .select()
    .from(bills)
    .where(eq(bills.clientIdempotencyKey, input.clientIdempotencyKey))
    .limit(1);

  if (existing.length > 0) {
    const b = existing[0]!;
    return {
      idempotentReplay: true,
      billId: b.id,
      invoiceNo: b.invoiceNo,
      docType: b.docType,
      status: b.status,
      paymentStatus: b.paymentStatus,
      netAmountHkd: Number(b.netAmount),
      paidAmountHkd: Number(b.paidAmount),
      balanceDueHkd: Number(b.balanceDue),
      issuedAtIso: b.issuedAt.toISOString(),
    };
  }

  if (input.amendInvoiceNo) {
    return amendBillOrInvoiceInPlaceTx(db, input);
  }

  const now = new Date();
  const businessDate =
    input.businessDateOverride && /^\d{4}-\d{2}-\d{2}$/.test(input.businessDateOverride)
      ? input.businessDateOverride
      : formatHktBusinessDate(now);
  const { prefix, xc, xt, sd } = prefixForDocType(input.docType);

  return db.transaction(async (tx) => {
    const closedBatch = await tx
      .select({ id: dayEndBatches.id })
      .from(dayEndBatches)
      .where(
        and(
          eq(dayEndBatches.shopId, input.shopId),
          eq(dayEndBatches.businessDate, businessDate),
          eq(dayEndBatches.closed, true),
        ),
      )
      .limit(1);
    if (closedBatch.length > 0) {
      throw new Error(`Business date ${businessDate} is sealed by day-end`);
    }

    const runtimeCfg = await loadRuntimeTxConfig(tx);
    const totals = calculateBillTotals(
      input.lines.map((l, idx) => ({
        sku: l.sku,
        quantity: l.quantity,
        unitPriceHkd: l.unitPriceHkd,
        discountRate: l.discountRate ?? 0,
        lineDiscountAmountHkd: l.lineDiscountAmountHkd ?? 0,
        dk: idx + 1,
      })),
      {
        roundLevel: runtimeCfg.roundLevel,
        billItemRound: runtimeCfg.billItemRound,
        billTotalRound: runtimeCfg.billTotalRound,
        billDiscountHkd: input.billDiscountHkd ?? 0,
      },
    );

    const isHeld = input.status === "held";
    if (!isHeld && input.docType === "SALES_INVOICE" && !runtimeCfg.allowZeroDeposit) {
      const initSum = input.initialPayments.reduce((s, p) => s + Number(p.amountHkd || 0), 0);
      if (initSum <= 0) {
        throw new Error("系統設定不允許零訂金開立發票，請先輸入訂金");
      }
    }
    let customerPoints = 0;
    if (input.customerId) {
      const custRows = await tx
        .select({ id: customers.id, pointsBalance: customers.pointsBalance })
        .from(customers)
        .where(eq(customers.id, input.customerId))
        .for("update");
      if (custRows.length === 0) {
        throw new Error(`Customer #${input.customerId} not found`);
      }
      customerPoints = custRows[0]!.pointsBalance;
    }

    const crm = calculateCrmPoints(
      input.lines.map((l, idx) => ({
        sku: l.sku,
        categoryC1: l.categoryC1,
        quantity: l.quantity,
        lineNetAmountHkd: totals.lines[idx]?.netHkd ?? 0,
        excludeFromCrmBonus: l.excludeFromCrmBonus,
      })),
      customerPoints,
      { enabledRids: runtimeCfg.enabledRids },
    );

    if (!isHeld && !crm.redemptionAllowed) {
      throw new Error(crm.redemptionError ?? "Insufficient CRM points");
    }

    const invoiceNo = await allocateNextDocumentNumberInTx(tx, {
      shopId: input.shopId,
      terminalId: input.terminalId,
      docType: input.docType,
      prefix,
      businessDate,
    });

    if (input.supersedeInvoiceNo) {
      const oldRows = await tx
        .select()
        .from(bills)
        .where(eq(bills.invoiceNo, input.supersedeInvoiceNo))
        .for("update");
      if (oldRows.length === 0) {
        throw new Error(`Original bill ${input.supersedeInvoiceNo} not found for amendment`);
      }
      await voidLockedBillInsideTx(
        tx,
        oldRows[0]!,
        input.actorStaffId ?? input.staffId,
        `Superseded by ${invoiceNo}`,
      );
    }

    const invoiceState = createIssuedInvoice({
      invoiceNo,
      docType: input.docType,
      netAmountHkd: totals.netAmountHkd,
      issuedAtIso: now.toISOString(),
      initialPayments: isHeld
        ? []
        : input.initialPayments.map((p) => ({
            tenderCode: p.tenderCode,
            amountHkd: p.amountHkd,
            paidAtIso: p.paidAtIso ?? now.toISOString(),
            referenceNo: p.referenceNo,
          })),
    });

    if (!isHeld && OFFICE_ONLY_DOC_TYPES.includes(input.docType)) {
      invoiceState.paymentStatus = "paid";
      invoiceState.balanceDueHkd = 0;
      invoiceState.paidAtIso = now.toISOString();
    }

    const billStatus = isHeld ? ("held" as const) : ("completed" as const);
    const isSalesDoc =
      input.docType === "RETAIL_SALE" || input.docType === "SALES_INVOICE" || input.docType === "SALES_RETURN";
    const isDepositOrder =
      isSalesDoc &&
      (Boolean(input.createDeliveryOrder) ||
        input.docType === "SALES_INVOICE" ||
        (!isHeld && invoiceState.paymentStatus !== "paid"));
    const fulfilledBusinessDate = isHeld
      ? null
      : input.createDeliveryOrder
        ? null
        : !isSalesDoc
          ? businessDate
          : !isDepositOrder || invoiceState.paymentStatus === "paid"
            ? businessDate
            : null;
    const billInsert = await tx.insert(bills).values({
      clientIdempotencyKey: input.clientIdempotencyKey,
      shopId: input.shopId,
      terminalId: input.terminalId,
      staffId: input.staffId,
      customerId: input.customerId ?? null,
      invoiceNo,
      docType: input.docType,
      sourceTable: input.sourceTable ?? (OFFICE_ONLY_DOC_TYPES.includes(input.docType) || input.docType === "PETTY_PAYOUT" ? "OfficeXHeader" : "POS_V2"),
      legacySc: input.legacySc ?? null,
      legacyXc: xc,
      legacyXt: xt,
      legacySd: sd,
      status: billStatus,
      paymentStatus: invoiceState.paymentStatus,
      businessDate,
      grossAmount: totals.grossAmountHkd.toFixed(4),
      discountAmount: totals.discountAmountHkd.toFixed(4),
      netAmount: totals.netAmountHkd.toFixed(4),
      paidAmount: invoiceState.paidAmountHkd.toFixed(4),
      balanceDue: invoiceState.balanceDueHkd.toFixed(4),
      issuedAt: now,
      updatedAt: now,
      paidAt: !isHeld && invoiceState.paymentStatus === "paid" ? now : null,
      fulfilledBusinessDate,
      pickupDate: null,
      isDepositOrder,
      notes: input.notes ?? null,
    });
    const billId = Number(billInsert[0].insertId);

    const skus = Array.from(new Set(input.lines.map((l) => l.sku)));
    const prodMap = new Map<string, { id: number; avgCost: string }>();
    if (skus.length > 0) {
      const allProdRows = await tx
        .select({ id: products.id, shopId: products.shopId, barcode: products.barcode, avgCost: products.avgCost })
        .from(products)
        .where(inArray(products.barcode, skus))
        .catch(async () => [] as Array<{ id: number; shopId: number; barcode: string; avgCost: string }>);
      allProdRows.sort((a, b) => (a.shopId === input.shopId ? 0 : 1) - (b.shopId === input.shopId ? 0 : 1) || a.id - b.id);
      for (const p of allProdRows) {
        if (!prodMap.has(p.barcode)) prodMap.set(p.barcode, { id: p.id, avgCost: p.avgCost });
      }
    }

    await tx.insert(billLines).values(
      input.lines.map((l, idx) => {
        const lineCalc = totals.lines[idx]!;
        const prod = prodMap.get(l.sku);
        return {
          billId,
          lineNo: idx + 1,
          productId: prod?.id ?? null,
          sku: l.sku,
          nameZh: l.nameZh.slice(0, 200),
          nameEn: (l.nameEn ?? "").slice(0, 200),
          categoryC1: l.categoryC1,
          legacyDk: idx + 1,
          quantity: (input.docType === "STOCK_ADJUSTMENT" ? (l.stockQuantity ?? l.quantity) : l.quantity).toFixed(4),
          unitPrice: l.unitPriceHkd.toFixed(4),
          discountRate: (l.discountRate ?? 0).toFixed(6),
          lineDiscountAmount: (l.lineDiscountAmountHkd ?? 0).toFixed(4),
          lineTotal: lineCalc.netHkd.toFixed(4),
          cancelled: false,
          isModifier: false,
          notes: (l.notes ?? "").trim().slice(0, 300),
          serialNo: (l.serialNo ?? "").trim().slice(0, 80),
        };
      }),
    );

    if (isHeld) {
      await tx.insert(auditLogs).values({
        shopId: input.shopId,
        staffId: input.actorStaffId ?? input.staffId,
        action: "HOLD_BILL",
        entityType: "bills",
        entityId: invoiceNo,
        details: {
          netAmountHkd: totals.netAmountHkd,
          supersededInvoiceNo: input.supersedeInvoiceNo ?? null,
        },
      });
      return {
        idempotentReplay: false,
        billId,
        invoiceNo,
        docType: input.docType,
        status: "held" as const,
        paymentStatus: invoiceState.paymentStatus,
        netAmountHkd: totals.netAmountHkd,
        paidAmountHkd: 0,
        balanceDueHkd: totals.netAmountHkd,
        issuedAtIso: now.toISOString(),
      };
    }

    if (input.createDeliveryOrder) {
      const scheduledDate =
        input.deliveryInfo?.scheduledDate && /^\d{4}-\d{2}-\d{2}$/.test(input.deliveryInfo.scheduledDate)
          ? new Date(`${input.deliveryInfo.scheduledDate}T00:00:00+08:00`)
          : null;
      const rawAddr = (input.deliveryInfo?.deliveryAddress ?? "").trim().slice(0, 500);
      const [addressLine1, addressLine2, addressLine3] = splitDeliveryAddressLines(rawAddr);
      await tx.insert(deliveryOrders).values({
        billId,
        deliveryNo: `DLY-${invoiceNo}`,
        scheduledDate,
        deliveredDate: null,
        recipientPhone: (input.deliveryInfo?.recipientPhone ?? "").trim().slice(0, 60),
        deliveryAddress: rawAddr,
        addressLine1,
        addressLine2,
        addressLine3,
        deliveryStatus: "pending",
        remarks:
          (input.deliveryInfo?.remarks ?? (input.notes ? input.notes.slice(0, 255) : ""))
            .trim()
            .slice(0, 255) || null,
      });
    }

    if (input.initialPayments.length > 0) {
      for (let i = 0; i < input.initialPayments.length; i++) {
        const rawPmt = input.initialPayments[i]!;
        const applied = invoiceState.payments[i]!;
        const payMethodId = await resolveOrEnsurePayMethodId(tx, rawPmt.tenderCode);

        const paidDateObj = rawPmt.paidAtIso ? new Date(rawPmt.paidAtIso) : now;
        const pmtBusinessDate = rawPmt.paidAtIso
          ? formatHktBusinessDate(paidDateObj)
          : businessDate;
        const pmtRes = await tx.insert(billPayments).values({
          billId,
          payMethodId,
          clientIdempotencyKey: `${rawPmt.clientIdempotencyKey}#${i}`,
          staffId: input.actorStaffId ?? input.staffId,
          tenderCode: rawPmt.tenderCode,
          amount: applied.amountHkd.toFixed(4),
          tipsAmount: "0.0000",
          paidAt: paidDateObj,
          businessDate: pmtBusinessDate,
          approvalCode: rawPmt.approvalCode ?? null,
          cardLast4: rawPmt.cardLast4 ?? null,
          maskedPan: rawPmt.cardLast4 ? `************${rawPmt.cardLast4}` : null,
          referenceNo: rawPmt.referenceNo ?? null,
          remarks: rawPmt.remarks ?? null,
          voided: false,
        });
        const billPaymentId = Number(pmtRes[0].insertId);

        if (rawPmt.tenderCode === "OCTOPUS" && rawPmt.octopusCardId) {
          await tx.insert(octopusTransactions).values({
            billId,
            billPaymentId,
            shopId: input.shopId,
            terminalId: input.terminalId,
            requestId: `${input.clientIdempotencyKey}-octo-${i}`,
            cardId: rawPmt.octopusCardId,
            deviceId: rawPmt.octopusDeviceId ?? "RWL-01",
            amountCents: Math.round(applied.amountHkd * 100),
            remainingValueCents:
              rawPmt.octopusRemainingHkd !== undefined ? Math.round(rawPmt.octopusRemainingHkd * 100) : null,
            resultCode: 0,
            incomplete100022Recovered: false,
            transactedAt: paidDateObj,
          });
        }
      }
    }

    if (input.docType === "PETTY_PAYOUT") {
      await tx.insert(pettyCashVouchers).values({
        shopId: input.shopId,
        billId,
        amount: totals.netAmountHkd.toFixed(4),
        reason: (input.notes || "POS Petty Cash Payout").slice(0, 255),
      });
    }

    if (input.customerId) {
      const signedPointDelta = input.docType === "SALES_RETURN" ? -crm.earnedPoints : crm.netPointDelta;
      if (signedPointDelta !== 0) {
        await tx.insert(crmPointLedger).values({
          customerId: input.customerId,
          billId,
          ruleRid: crm.redeemedPoints > 0 ? 3 : 1,
          deltaPoints: signedPointDelta,
          reason:
            input.docType === "SALES_RETURN"
              ? `Sales return ${invoiceNo} (reverse -${crm.earnedPoints})`
              : `Bill ${invoiceNo} (earn +${crm.earnedPoints}, redeem -${crm.redeemedPoints})`,
        });
        await tx
          .update(customers)
          .set({ pointsBalance: sql`${customers.pointsBalance} + ${signedPointDelta}` })
          .where(eq(customers.id, input.customerId));
      }
    }

    if (!NO_STOCK_DOC_TYPES.includes(input.docType)) {
      for (const l of input.lines) {
        const prod = prodMap.get(l.sku);
        if (!prod) continue;
        let sign = -1;
        let moveType = "SALE";
        if (input.docType === "SALES_RETURN") { sign = 1; moveType = "RETURN"; }
        else if (input.docType === "GOODS_RECEIPT") { sign = 1; moveType = "PURCHASE_IN"; }
        else if (input.docType === "PURCHASE_RETURN") { sign = -1; moveType = "PURCHASE_RETURN"; }
        else if (input.docType === "STOCK_TRANSFER_OUT") { sign = -1; moveType = "TRANSFER_OUT"; }
        else if (input.docType === "STOCK_TRANSFER_IN") { sign = 1; moveType = "TRANSFER_IN"; }
        else if (input.docType === "WRITE_OFF") { sign = -1; moveType = "WRITE_OFF"; }
        else if (input.docType === "STOCK_ADJUSTMENT") { sign = 1; moveType = "ADJUST"; }
        else if (input.docType === "STOCKTAKE") { sign = 0; moveType = "STOCKTAKE"; }

        const stockQuantity = l.stockQuantity ?? l.quantity;
        const balRows = await tx
          .select()
          .from(stockBalances)
          .where(and(eq(stockBalances.shopId, input.shopId), eq(stockBalances.productId, prod.id)))
          .for("update");

        const currentQty = Number(balRows[0]?.onHandQty ?? 0);
        const currentCost = Number(balRows[0]?.movingAvgCost ?? prod.avgCost ?? 0);
        const delta = input.docType === "STOCKTAKE" ? stockQuantity - currentQty : sign * stockQuantity;
        const nextQty = input.docType === "STOCKTAKE" ? stockQuantity : currentQty + delta;
        if (
          !isHeld &&
          (input.docType === "RETAIL_SALE" || input.docType === "SALES_INVOICE") &&
          !runtimeCfg.allowNegStockSelling &&
          delta < 0 &&
          nextQty < -0.0001
        ) {
          throw new Error(`庫存不足（已禁止負庫存銷售）：${l.sku} 現存 ${currentQty}`);
        }
        let nextCost = currentCost;
        if (input.docType === "GOODS_RECEIPT" && nextQty > 0) {
          nextCost = roundToCents((Math.max(0, currentQty) * currentCost + stockQuantity * l.unitPriceHkd) / nextQty);
        }
        const deltaText = delta.toFixed(4);
        const nextCostText = nextCost.toFixed(4);
        if (balRows.length === 0) {
          await tx.insert(stockBalances).values({
            shopId: input.shopId,
            productId: prod.id,
            onHandQty: nextQty.toFixed(4),
            movingAvgCost: nextCostText,
          });
        } else {
          await tx
            .update(stockBalances)
            .set({ onHandQty: nextQty.toFixed(4), movingAvgCost: nextCostText, updatedAt: now })
            .where(eq(stockBalances.id, balRows[0]!.id));
        }
        if (input.docType === "GOODS_RECEIPT") {
          await tx.update(products).set({ lastPurchaseCost: l.unitPriceHkd.toFixed(4), avgCost: nextCostText }).where(eq(products.id, prod.id));
        }
        await tx.insert(stockMovements).values({
          shopId: input.shopId,
          productId: prod.id,
          billId,
          movementType: moveType,
          legacyXc: xc,
          onHandDelta: deltaText,
          unitCost: currentCost.toFixed(4),
          movingAvgCostAfter: nextCostText,
        });
      }
    }

    if (!isHeld && (input.docType === "RETAIL_SALE" || input.docType === "SALES_INVOICE")) {
      const serialLines = input.lines
        .map((l) => (l.serialNo ?? "").trim())
        .filter((s) => s.length > 0);
      if (serialLines.length > 0) {
        const { customerName: custName, customerTel: custTel } = await resolveHarpCustomerLabelInTx(
          tx,
          input.customerId,
        );
        const nextHarpStatus =
          input.createDeliveryOrder || invoiceState.paymentStatus !== "paid"
            ? "SOLD_PENDING_DELIVERY"
            : "COMPLETED";
        const nextPaymentRemark = invoiceState.paymentStatus === "paid" ? "Full paid" : "Deposit";
        for (const sn of serialLines) {
          await tx
            .update(harpInventory)
            .set({
              hInvoiceNo: invoiceNo,
              customerId: input.customerId ?? null,
              ...(custName ? { customerName: custName } : {}),
              ...(custTel ? { customerTel: custTel } : {}),
              paymentRemark: nextPaymentRemark,
              inventoryStatus: nextHarpStatus,
              updatedAt: now,
            })
            .where(eq(harpInventory.serialNo, sn));
        }
      }
    } else if (!isHeld && input.docType === "SALES_RETURN") {
      const returnSerials = input.lines.map((l) => (l.serialNo ?? "").trim()).filter((s) => s.length > 0);
      for (const sn of returnSerials) {
        await tx
          .update(harpInventory)
          .set({
            inventoryStatus: "IN_STOCK",
            hInvoiceNo: "",
            customerId: null,
            customerName: "",
            customerTel: "",
            paymentRemark: "",
            updatedAt: now,
          })
          .where(eq(harpInventory.serialNo, sn));
      }
    }

    await tx.insert(auditLogs).values({
      shopId: input.shopId,
      staffId: input.actorStaffId ?? input.staffId,
      action: input.docType === "SALES_INVOICE" ? "ISSUE_INVOICE" : "CREATE_BILL",
      entityType: "bills",
      entityId: invoiceNo,
      details: {
        paymentStatus: invoiceState.paymentStatus,
        netAmountHkd: totals.netAmountHkd,
        paidAmountHkd: invoiceState.paidAmountHkd,
        balanceDueHkd: invoiceState.balanceDueHkd,
        supersededInvoiceNo: input.supersedeInvoiceNo ?? null,
      },
    });

    return {
      idempotentReplay: false,
      billId,
      invoiceNo,
      docType: input.docType,
      status: "completed" as const,
      paymentStatus: invoiceState.paymentStatus,
      netAmountHkd: totals.netAmountHkd,
      paidAmountHkd: invoiceState.paidAmountHkd,
      balanceDueHkd: invoiceState.balanceDueHkd,
      issuedAtIso: now.toISOString(),
    };
  });
}

export async function settleInvoiceArTx(
  db: HarpDb,
  input: {
    invoiceNo: string;
    staffId: number;
    payment: RecordPaymentInput;
  },
) {
  const existingPmt = await db
    .select()
    .from(billPayments)
    .where(eq(billPayments.clientIdempotencyKey, input.payment.clientIdempotencyKey))
    .limit(1);

  if (existingPmt.length > 0) {
    const [b] = await db.select().from(bills).where(eq(bills.id, existingPmt[0]!.billId)).limit(1);
    return {
      idempotentReplay: true,
      invoiceNo: b?.invoiceNo ?? input.invoiceNo,
      paymentStatus: b?.paymentStatus ?? "paid",
      paidAmountHkd: Number(b?.paidAmount ?? 0),
      balanceDueHkd: Number(b?.balanceDue ?? 0),
    };
  }

  return db.transaction(async (tx) => {
    const lockedBills = await tx
      .select()
      .from(bills)
      .where(eq(bills.invoiceNo, input.invoiceNo))
      .for("update");

    if (lockedBills.length === 0) {
      throw new Error(`Invoice ${input.invoiceNo} not found`);
    }
    const row = lockedBills[0]!;

    const paidDate = input.payment.paidAtIso ? new Date(input.payment.paidAtIso) : new Date();
    const updatedState = settleInvoicePayment(
      {
        invoiceNo: row.invoiceNo,
        docType: row.docType as BillDocType,
        status: row.status as "completed" | "open" | "held" | "intraday" | "sealed" | "cancelled",
        paymentStatus: row.paymentStatus as "unpaid" | "partial" | "paid" | "voided",
        netAmountHkd: Number(row.netAmount),
        paidAmountHkd: Number(row.paidAmount),
        balanceDueHkd: Number(row.balanceDue),
        issuedAtIso: row.issuedAt.toISOString(),
        paidAtIso: row.paidAt?.toISOString(),
        payments: [],
      },
      {
        tenderCode: input.payment.tenderCode,
        amountHkd: input.payment.amountHkd,
        paidAtIso: paidDate.toISOString(),
        referenceNo: input.payment.referenceNo,
      },
    );

    const payMethodId = await resolveOrEnsurePayMethodId(tx, input.payment.tenderCode);

    const appliedAmt = updatedState.payments[0]!.amountHkd;
    const pmtInsert = await tx.insert(billPayments).values({
      billId: row.id,
      payMethodId,
      clientIdempotencyKey: input.payment.clientIdempotencyKey,
      staffId: input.staffId,
      tenderCode: input.payment.tenderCode,
      amount: appliedAmt.toFixed(4),
      tipsAmount: "0.0000",
      paidAt: paidDate,
      businessDate: formatHktBusinessDate(paidDate),
      approvalCode: input.payment.approvalCode ?? null,
      cardLast4: input.payment.cardLast4 ?? null,
      maskedPan: input.payment.cardLast4 ? `************${input.payment.cardLast4}` : null,
      referenceNo: input.payment.referenceNo ?? null,
      remarks: input.payment.remarks ?? null,
      voided: false,
    });
    const billPaymentId = Number(pmtInsert[0].insertId);

    if (input.payment.tenderCode === "OCTOPUS" && input.payment.octopusCardId) {
      await tx.insert(octopusTransactions).values({
        billId: row.id,
        billPaymentId,
        shopId: row.shopId,
        terminalId: row.terminalId,
        requestId: `${input.payment.clientIdempotencyKey}-octo`,
        cardId: input.payment.octopusCardId,
        deviceId: input.payment.octopusDeviceId ?? "RWL-01",
        amountCents: Math.round(appliedAmt * 100),
        remainingValueCents:
          input.payment.octopusRemainingHkd !== undefined ? Math.round(input.payment.octopusRemainingHkd * 100) : null,
        resultCode: 0,
        incomplete100022Recovered: false,
        transactedAt: paidDate,
      });
    }

    const promotedFromHeld = row.status === "held" && (updatedState.paidAmountHkd > 0 || updatedState.paymentStatus === "paid");
    if (promotedFromHeld) {
      await promoteHeldBillOnPaymentInTx(tx, row, paidDate);
    }

    const paidDateHkt = formatHktBusinessDate(paidDate);
    const existingDeliveries = await tx
      .select({ deliveryStatus: deliveryOrders.deliveryStatus })
      .from(deliveryOrders)
      .where(eq(deliveryOrders.billId, row.id))
      .limit(1);
    const hasPendingDelivery = Boolean(existingDeliveries[0] && existingDeliveries[0].deliveryStatus !== "delivered");
    const nextIsDepositOrder = row.isDepositOrder || promotedFromHeld;
    const nextFulfilledDate =
      updatedState.paymentStatus === "paid" && !hasPendingDelivery
        ? row.fulfilledBusinessDate ?? paidDateHkt
        : row.fulfilledBusinessDate;
    const nextPickupDate =
      updatedState.paymentStatus === "paid" && !hasPendingDelivery && nextIsDepositOrder
        ? row.pickupDate ?? paidDateHkt
        : row.pickupDate;

    await tx
      .update(bills)
      .set({
        status: promotedFromHeld ? "completed" : row.status,
        paymentStatus: updatedState.paymentStatus,
        paidAmount: updatedState.paidAmountHkd.toFixed(4),
        balanceDue: updatedState.balanceDueHkd.toFixed(4),
        updatedAt: new Date(),
        paidAt: updatedState.paymentStatus === "paid" ? paidDate : row.paidAt,
        isDepositOrder: nextIsDepositOrder,
        fulfilledBusinessDate: nextFulfilledDate,
        pickupDate: nextPickupDate,
      })
      .where(eq(bills.id, row.id));

    if (updatedState.paymentStatus === "paid") {
      await tx
        .update(harpInventory)
        .set({
          paymentRemark: "Full paid",
          ...(hasPendingDelivery ? {} : { inventoryStatus: "COMPLETED" }),
          updatedAt: paidDate,
        })
        .where(eq(harpInventory.hInvoiceNo, row.invoiceNo));
    }

    await tx.insert(auditLogs).values({
      shopId: row.shopId,
      staffId: input.staffId,
      action: "SETTLE_INVOICE_AR",
      entityType: "bills",
      entityId: row.invoiceNo,
      details: {
        tenderCode: input.payment.tenderCode,
        appliedAmountHkd: appliedAmt,
        newPaymentStatus: updatedState.paymentStatus,
        newBalanceDueHkd: updatedState.balanceDueHkd,
        referenceNo: input.payment.referenceNo ?? null,
      },
    });

    return {
      idempotentReplay: false,
      invoiceNo: row.invoiceNo,
      paymentStatus: updatedState.paymentStatus,
      paidAmountHkd: updatedState.paidAmountHkd,
      balanceDueHkd: updatedState.balanceDueHkd,
      paidAtIso: updatedState.paidAtIso,
    };
  });
}

function parseScheduledDate(raw?: string): Date | null {
  if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  return new Date(`${raw}T00:00:00+08:00`);
}

export async function amendBillOrInvoiceInPlaceTx(db: HarpDb, input: CreateBillOrInvoiceTxInput) {
  const targetNo = input.amendInvoiceNo?.trim();
  if (!targetNo) throw new Error("amendInvoiceNo is required");

  const now = new Date();
  const isHeld = input.status === "held";
  const { xc, xt, sd } = prefixForDocType(input.docType);

  return db.transaction(async (tx) => {
    const lockedBills = await tx
      .select()
      .from(bills)
      .where(eq(bills.invoiceNo, targetNo))
      .for("update");
    if (lockedBills.length === 0) {
      throw new Error(`Original bill ${targetNo} not found for amendment`);
    }
    const oldBill = lockedBills[0]!;
    if (oldBill.status === "sealed") {
      throw new Error(`Bill ${oldBill.invoiceNo} is sealed by day-end`);
    }
    if (oldBill.status === "cancelled") {
      throw new Error(`Bill ${oldBill.invoiceNo} is cancelled and cannot be amended`);
    }
    const closedBatch = await tx
      .select({ id: dayEndBatches.id })
      .from(dayEndBatches)
      .where(
        and(
          eq(dayEndBatches.shopId, oldBill.shopId),
          eq(dayEndBatches.businessDate, oldBill.businessDate),
          eq(dayEndBatches.closed, true),
        ),
      )
      .limit(1);
    if (closedBatch.length > 0) {
      throw new Error(`Business date ${oldBill.businessDate} is sealed by day-end`);
    }

    const wasHeld = oldBill.status === "held";
    if (!wasHeld && !NO_STOCK_DOC_TYPES.includes(oldBill.docType as BillDocType)) {
      const oldLines = await tx.select().from(billLines).where(eq(billLines.billId, oldBill.id));
      const originalMovements =
        oldBill.docType === "STOCK_ADJUSTMENT" || oldBill.docType === "STOCKTAKE"
          ? await tx.select().from(stockMovements).where(eq(stockMovements.billId, oldBill.id))
          : [];
      for (const l of oldLines) {
        if (!l.productId || l.cancelled) continue;
        const originalDelta = originalMovements.find((m) => m.productId === l.productId)?.onHandDelta;
        const deltaNum = calculateVoidStockDelta(
          oldBill.docType,
          Number(l.quantity),
          originalDelta === undefined ? undefined : Number(originalDelta),
        );
        const delta = deltaNum.toFixed(4);
        const balRows = await tx
          .select()
          .from(stockBalances)
          .where(and(eq(stockBalances.shopId, oldBill.shopId), eq(stockBalances.productId, l.productId)))
          .for("update");
        const currentCost = Number(balRows[0]?.movingAvgCost ?? 0);
        if (balRows.length === 0) {
          await tx.insert(stockBalances).values({
            shopId: oldBill.shopId,
            productId: l.productId,
            onHandQty: delta,
            movingAvgCost: currentCost.toFixed(4),
          });
        } else {
          await tx
            .update(stockBalances)
            .set({ onHandQty: sql`${stockBalances.onHandQty} + ${delta}`, updatedAt: now })
            .where(eq(stockBalances.id, balRows[0]!.id));
        }
        await tx.insert(stockMovements).values({
          shopId: oldBill.shopId,
          productId: l.productId,
          billId: oldBill.id,
          movementType: "AMEND_REVERSAL",
          onHandDelta: delta,
          unitCost: currentCost.toFixed(4),
          movingAvgCostAfter: currentCost.toFixed(4),
        });
      }
    }

    if (!wasHeld && oldBill.customerId) {
      const ledgerEntries = await tx
        .select()
        .from(crmPointLedger)
        .where(eq(crmPointLedger.billId, oldBill.id));
      const netOldDelta = ledgerEntries.reduce((acc, r) => acc + r.deltaPoints, 0);
      if (netOldDelta !== 0) {
        await tx.insert(crmPointLedger).values({
          customerId: oldBill.customerId,
          billId: oldBill.id,
          deltaPoints: -netOldDelta,
          reason: `In-place amend reversal for ${oldBill.invoiceNo}`,
        });
        await tx
          .update(customers)
          .set({ pointsBalance: sql`${customers.pointsBalance} - ${netOldDelta}` })
          .where(eq(customers.id, oldBill.customerId));
      }
    }

    const runtimeCfg = await loadRuntimeTxConfig(tx);
    const totals = calculateBillTotals(
      input.lines.map((l, idx) => ({
        sku: l.sku,
        quantity: l.quantity,
        unitPriceHkd: l.unitPriceHkd,
        discountRate: l.discountRate ?? 0,
        lineDiscountAmountHkd: l.lineDiscountAmountHkd ?? 0,
        dk: idx + 1,
      })),
      {
        roundLevel: runtimeCfg.roundLevel,
        billItemRound: runtimeCfg.billItemRound,
        billTotalRound: runtimeCfg.billTotalRound,
        billDiscountHkd: input.billDiscountHkd ?? 0,
      },
    );

    let customerPoints = 0;
    if (input.customerId) {
      const custRows = await tx
        .select({ id: customers.id, pointsBalance: customers.pointsBalance })
        .from(customers)
        .where(eq(customers.id, input.customerId))
        .for("update");
      if (custRows.length === 0) {
        throw new Error(`Customer #${input.customerId} not found`);
      }
      customerPoints = custRows[0]!.pointsBalance;
    }

    const crm = calculateCrmPoints(
      input.lines.map((l, idx) => ({
        sku: l.sku,
        categoryC1: l.categoryC1,
        quantity: l.quantity,
        lineNetAmountHkd: totals.lines[idx]?.netHkd ?? 0,
        excludeFromCrmBonus: l.excludeFromCrmBonus,
      })),
      customerPoints,
      { enabledRids: runtimeCfg.enabledRids },
    );

    if (!isHeld && !crm.redemptionAllowed) {
      throw new Error(crm.redemptionError ?? "Insufficient CRM points");
    }

    const existingPmts = await tx
      .select({ amount: billPayments.amount })
      .from(billPayments)
      .where(and(eq(billPayments.billId, oldBill.id), eq(billPayments.voided, false)));
    const existingPaidHkd = roundToCents(existingPmts.reduce((acc, p) => acc + Number(p.amount), 0));
    if (!isHeld && existingPaidHkd > totals.netAmountHkd + 0.005) {
      throw new Error(
        `修改後單據總額 HK$${totals.netAmountHkd.toFixed(2)} 低於已收款項 HK$${existingPaidHkd.toFixed(2)}，請先取消或修改多收訂金，或改用「作廢原單重開新單」`,
      );
    }

    let newlyPaidHkd = 0;
    if (!isHeld && input.initialPayments.length > 0) {
      for (let i = 0; i < input.initialPayments.length; i++) {
        const rawPmt = input.initialPayments[i]!;
        const remainingBefore = Math.max(0, roundToCents(totals.netAmountHkd - existingPaidHkd - newlyPaidHkd));
        const appliedAmt = remainingBefore > 0 ? roundToCents(Math.min(rawPmt.amountHkd, remainingBefore)) : 0;
        if (appliedAmt <= 0) continue;

        const payMethodId = await resolveOrEnsurePayMethodId(tx, rawPmt.tenderCode);
        const paidDateObj = rawPmt.paidAtIso ? new Date(rawPmt.paidAtIso) : now;
        const pmtBusinessDate = rawPmt.paidAtIso ? formatHktBusinessDate(paidDateObj) : oldBill.businessDate;

        const pmtRes = await tx.insert(billPayments).values({
          billId: oldBill.id,
          payMethodId,
          clientIdempotencyKey: `${rawPmt.clientIdempotencyKey}#amend#${i}`,
          staffId: input.actorStaffId ?? input.staffId,
          tenderCode: rawPmt.tenderCode,
          amount: appliedAmt.toFixed(4),
          tipsAmount: "0.0000",
          paidAt: paidDateObj,
          businessDate: pmtBusinessDate,
          approvalCode: rawPmt.approvalCode ?? null,
          cardLast4: rawPmt.cardLast4 ?? null,
          maskedPan: rawPmt.cardLast4 ? `************${rawPmt.cardLast4}` : null,
          referenceNo: rawPmt.referenceNo ?? null,
          remarks: rawPmt.remarks ?? null,
          voided: false,
        });
        const billPaymentId = Number(pmtRes[0].insertId);
        newlyPaidHkd = roundToCents(newlyPaidHkd + appliedAmt);

        if (rawPmt.tenderCode === "OCTOPUS" && rawPmt.octopusCardId) {
          await tx.insert(octopusTransactions).values({
            billId: oldBill.id,
            billPaymentId,
            shopId: oldBill.shopId,
            terminalId: oldBill.terminalId,
            requestId: `${input.clientIdempotencyKey}-octo-${i}`,
            cardId: rawPmt.octopusCardId,
            deviceId: rawPmt.octopusDeviceId ?? "RWL-01",
            amountCents: Math.round(appliedAmt * 100),
            remainingValueCents:
              rawPmt.octopusRemainingHkd !== undefined ? Math.round(rawPmt.octopusRemainingHkd * 100) : null,
            resultCode: 0,
            incomplete100022Recovered: false,
            transactedAt: paidDateObj,
          });
        }
      }
    }

    const totalPaidHkd = roundToCents(existingPaidHkd + newlyPaidHkd);
    let balanceDueHkd = Math.max(0, roundToCents(totals.netAmountHkd - totalPaidHkd));
    let nextPaymentStatus: "unpaid" | "partial" | "paid" =
      balanceDueHkd <= 0.005 ? "paid" : totalPaidHkd > 0 ? "partial" : "unpaid";

    if (isHeld) {
      nextPaymentStatus = totalPaidHkd > 0 ? "partial" : "unpaid";
    } else if (OFFICE_ONLY_DOC_TYPES.includes(input.docType)) {
      nextPaymentStatus = "paid";
      balanceDueHkd = 0;
    }

    const skus = Array.from(new Set(input.lines.map((l) => l.sku)));
    const prodMap = new Map<string, { id: number; avgCost: string }>();
    if (skus.length > 0) {
      const allProdRows = await tx
        .select({ id: products.id, shopId: products.shopId, barcode: products.barcode, avgCost: products.avgCost })
        .from(products)
        .where(inArray(products.barcode, skus))
        .catch(async () => [] as Array<{ id: number; shopId: number; barcode: string; avgCost: string }>);
      allProdRows.sort((a, b) => (a.shopId === oldBill.shopId ? 0 : 1) - (b.shopId === oldBill.shopId ? 0 : 1) || a.id - b.id);
      for (const p of allProdRows) {
        if (!prodMap.has(p.barcode)) prodMap.set(p.barcode, { id: p.id, avgCost: p.avgCost });
      }
    }

    await tx.delete(billLines).where(eq(billLines.billId, oldBill.id));
    await tx.insert(billLines).values(
      input.lines.map((l, idx) => {
        const lineCalc = totals.lines[idx]!;
        const prod = prodMap.get(l.sku);
        return {
          billId: oldBill.id,
          lineNo: idx + 1,
          productId: prod?.id ?? null,
          sku: l.sku,
          nameZh: l.nameZh.slice(0, 200),
          nameEn: (l.nameEn ?? "").slice(0, 200),
          categoryC1: l.categoryC1,
          legacyDk: idx + 1,
          quantity: (input.docType === "STOCK_ADJUSTMENT" ? (l.stockQuantity ?? l.quantity) : l.quantity).toFixed(4),
          unitPrice: l.unitPriceHkd.toFixed(4),
          discountRate: (l.discountRate ?? 0).toFixed(6),
          lineDiscountAmount: (l.lineDiscountAmountHkd ?? 0).toFixed(4),
          lineTotal: lineCalc.netHkd.toFixed(4),
          cancelled: false,
          isModifier: false,
          notes: (l.notes ?? "").trim().slice(0, 300),
          serialNo: (l.serialNo ?? "").trim().slice(0, 80),
        };
      }),
    );

    const existingDeliveryRows = await tx
      .select()
      .from(deliveryOrders)
      .where(eq(deliveryOrders.billId, oldBill.id))
      .limit(1);
    let existingDelivery = existingDeliveryRows[0];

    if (!input.createDeliveryOrder && existingDelivery && existingDelivery.deliveryStatus !== "delivered") {
      await tx.delete(deliveryOrders).where(eq(deliveryOrders.id, existingDelivery.id));
      existingDelivery = undefined;
    }

    if (input.createDeliveryOrder) {
      const scheduledDate = parseScheduledDate(input.deliveryInfo?.scheduledDate);
      const phone = (input.deliveryInfo?.recipientPhone ?? "").trim().slice(0, 60);
      const addr = (input.deliveryInfo?.deliveryAddress ?? "").trim().slice(0, 500);
      const [line1, line2, line3] = splitDeliveryAddressLines(addr);
      const dlyRemarks =
        (input.deliveryInfo?.remarks ?? (input.notes ? input.notes.slice(0, 255) : ""))
          .trim()
          .slice(0, 255) || null;
      if (existingDelivery) {
        const nextAddr = input.deliveryInfo?.deliveryAddress !== undefined ? addr : existingDelivery.deliveryAddress;
        const [u1, u2, u3] = splitDeliveryAddressLines(nextAddr);
        await tx
          .update(deliveryOrders)
          .set({
            deliveryNo: existingDelivery.deliveryNo ?? `DLY-${oldBill.invoiceNo}`,
            scheduledDate: scheduledDate ?? existingDelivery.scheduledDate,
            recipientPhone: input.deliveryInfo?.recipientPhone !== undefined ? phone : existingDelivery.recipientPhone,
            deliveryAddress: nextAddr,
            addressLine1: u1,
            addressLine2: u2,
            addressLine3: u3,
            remarks: dlyRemarks ?? existingDelivery.remarks,
          })
          .where(eq(deliveryOrders.id, existingDelivery.id));
      } else {
        await tx.insert(deliveryOrders).values({
          billId: oldBill.id,
          deliveryNo: `DLY-${oldBill.invoiceNo}`,
          scheduledDate,
          deliveredDate: null,
          recipientPhone: phone,
          deliveryAddress: addr,
          addressLine1: line1,
          addressLine2: line2,
          addressLine3: line3,
          deliveryStatus: "pending",
          remarks: dlyRemarks,
        });
      }
    }

    const nextBillStatus = isHeld ? ("held" as const) : ("completed" as const);
    const isSalesDoc =
      input.docType === "RETAIL_SALE" || input.docType === "SALES_INVOICE" || input.docType === "SALES_RETURN";
    const hasDeliveryOrder = Boolean(input.createDeliveryOrder || existingDelivery);
    const nextIsDepositOrder =
      oldBill.isDepositOrder ||
      (isSalesDoc && (hasDeliveryOrder || input.docType === "SALES_INVOICE" || (!isHeld && nextPaymentStatus !== "paid")));
    const nextFulfilledDate = isHeld
      ? null
      : existingDelivery
        ? existingDelivery.deliveryStatus === "delivered"
          ? oldBill.fulfilledBusinessDate ?? oldBill.businessDate
          : null
        : input.createDeliveryOrder
          ? null
          : !isSalesDoc
            ? oldBill.fulfilledBusinessDate ?? oldBill.businessDate
            : nextPaymentStatus === "paid"
              ? oldBill.fulfilledBusinessDate ?? oldBill.businessDate
              : null;

    await tx
      .update(bills)
      .set({
        clientIdempotencyKey: input.clientIdempotencyKey,
        staffId: input.staffId,
        customerId: input.customerId ?? null,
        docType: input.docType,
        updatedAt: new Date(),
        legacyXc: xc,
        legacyXt: xt,
        legacySd: sd,
        status: nextBillStatus,
        paymentStatus: nextPaymentStatus,
        grossAmount: totals.grossAmountHkd.toFixed(4),
        discountAmount: totals.discountAmountHkd.toFixed(4),
        netAmount: totals.netAmountHkd.toFixed(4),
        paidAmount: totalPaidHkd.toFixed(4),
        balanceDue: balanceDueHkd.toFixed(4),
        paidAt: !isHeld && nextPaymentStatus === "paid" ? oldBill.paidAt ?? now : null,
        isDepositOrder: nextIsDepositOrder,
        fulfilledBusinessDate: nextFulfilledDate,
        notes: input.notes ?? oldBill.notes ?? null,
      })
      .where(eq(bills.id, oldBill.id));

    if (!isHeld) {
      if (input.customerId) {
        const signedPointDelta = input.docType === "SALES_RETURN" ? -crm.earnedPoints : crm.netPointDelta;
        if (signedPointDelta !== 0) {
          await tx.insert(crmPointLedger).values({
            customerId: input.customerId,
            billId: oldBill.id,
            ruleRid: crm.redeemedPoints > 0 ? 3 : 1,
            deltaPoints: signedPointDelta,
            reason: `Bill ${oldBill.invoiceNo} amended (${signedPointDelta >= 0 ? `+${signedPointDelta}` : signedPointDelta})`,
          });
          await tx
            .update(customers)
            .set({ pointsBalance: sql`${customers.pointsBalance} + ${signedPointDelta}` })
            .where(eq(customers.id, input.customerId));
        }
      }

      if (!NO_STOCK_DOC_TYPES.includes(input.docType)) {
        for (const l of input.lines) {
          const prod = prodMap.get(l.sku);
          if (!prod) continue;
          let sign = -1;
          let moveType = "SALE";
          if (input.docType === "SALES_RETURN") { sign = 1; moveType = "RETURN"; }
          else if (input.docType === "GOODS_RECEIPT") { sign = 1; moveType = "PURCHASE_IN"; }
          else if (input.docType === "PURCHASE_RETURN") { sign = -1; moveType = "PURCHASE_RETURN"; }
          else if (input.docType === "STOCK_TRANSFER_OUT") { sign = -1; moveType = "TRANSFER_OUT"; }
          else if (input.docType === "STOCK_TRANSFER_IN") { sign = 1; moveType = "TRANSFER_IN"; }
          else if (input.docType === "WRITE_OFF") { sign = -1; moveType = "WRITE_OFF"; }
          else if (input.docType === "STOCK_ADJUSTMENT") { sign = 1; moveType = "ADJUST"; }
          else if (input.docType === "STOCKTAKE") { sign = 0; moveType = "STOCKTAKE"; }

          const stockQuantity = l.stockQuantity ?? l.quantity;
          const balRows = await tx
            .select()
            .from(stockBalances)
            .where(and(eq(stockBalances.shopId, oldBill.shopId), eq(stockBalances.productId, prod.id)))
            .for("update");
          const currentQty = Number(balRows[0]?.onHandQty ?? 0);
          const currentCost = Number(balRows[0]?.movingAvgCost ?? prod.avgCost ?? 0);
          const delta = input.docType === "STOCKTAKE" ? stockQuantity - currentQty : sign * stockQuantity;
          const nextQty = input.docType === "STOCKTAKE" ? stockQuantity : currentQty + delta;
          if (
            (input.docType === "RETAIL_SALE" || input.docType === "SALES_INVOICE") &&
            !runtimeCfg.allowNegStockSelling &&
            delta < 0 &&
            nextQty < -0.0001
          ) {
            throw new Error(`庫存不足（已禁止負庫存銷售）：${l.sku} 現存 ${currentQty}`);
          }
          let nextCost = currentCost;
          if (input.docType === "GOODS_RECEIPT" && nextQty > 0) {
            nextCost = roundToCents((Math.max(0, currentQty) * currentCost + stockQuantity * l.unitPriceHkd) / nextQty);
          }
          if (balRows.length === 0) {
            await tx.insert(stockBalances).values({
              shopId: oldBill.shopId,
              productId: prod.id,
              onHandQty: nextQty.toFixed(4),
              movingAvgCost: nextCost.toFixed(4),
            });
          } else {
            await tx
              .update(stockBalances)
              .set({ onHandQty: nextQty.toFixed(4), movingAvgCost: nextCost.toFixed(4), updatedAt: now })
              .where(eq(stockBalances.id, balRows[0]!.id));
          }
          await tx.insert(stockMovements).values({
            shopId: oldBill.shopId,
            productId: prod.id,
            billId: oldBill.id,
            movementType: moveType,
            legacyXc: xc,
            onHandDelta: delta.toFixed(4),
            unitCost: currentCost.toFixed(4),
            movingAvgCostAfter: nextCost.toFixed(4),
          });
        }
      }
    }

    // Always release any previously attached harp S/Ns on this invoice before binding amended S/Ns
    if (!wasHeld) {
      await tx
        .update(harpInventory)
        .set({
          inventoryStatus: "IN_STOCK",
          hInvoiceNo: "",
          customerId: null,
          customerName: "",
          customerTel: "",
          paymentRemark: "",
          updatedAt: now,
        })
        .where(eq(harpInventory.hInvoiceNo, oldBill.invoiceNo));
    }

    if (!isHeld && (input.docType === "RETAIL_SALE" || input.docType === "SALES_INVOICE")) {
      const serialLines = input.lines
        .map((l) => (l.serialNo ?? "").trim())
        .filter((s) => s.length > 0);
      if (serialLines.length > 0) {
        const { customerName: custName, customerTel: custTel } = await resolveHarpCustomerLabelInTx(
          tx,
          input.customerId,
        );
        const nextHarpStatus =
          hasDeliveryOrder || nextPaymentStatus !== "paid"
            ? "SOLD_PENDING_DELIVERY"
            : "COMPLETED";
        const nextPaymentRemark = nextPaymentStatus === "paid" ? "Full paid" : "Deposit";
        for (const sn of serialLines) {
          await tx
            .update(harpInventory)
            .set({
              hInvoiceNo: oldBill.invoiceNo,
              customerId: input.customerId ?? null,
              ...(custName ? { customerName: custName } : {}),
              ...(custTel ? { customerTel: custTel } : {}),
              paymentRemark: nextPaymentRemark,
              inventoryStatus: nextHarpStatus,
              updatedAt: now,
            })
            .where(eq(harpInventory.serialNo, sn));
        }
      }
    } else if (!isHeld && input.docType === "SALES_RETURN") {
      const returnSerials = input.lines.map((l) => (l.serialNo ?? "").trim()).filter((s) => s.length > 0);
      for (const sn of returnSerials) {
        await tx
          .update(harpInventory)
          .set({
            inventoryStatus: "IN_STOCK",
            hInvoiceNo: "",
            customerId: null,
            customerName: "",
            customerTel: "",
            paymentRemark: "",
            updatedAt: now,
          })
          .where(eq(harpInventory.serialNo, sn));
      }
    }

    await tx.insert(auditLogs).values({
      shopId: oldBill.shopId,
      staffId: input.actorStaffId ?? input.staffId,
      action: "AMEND_BILL_IN_PLACE",
      entityType: "bills",
      entityId: oldBill.invoiceNo,
      details: {
        status: nextBillStatus,
        paymentStatus: nextPaymentStatus,
        netAmountHkd: totals.netAmountHkd,
        existingPaidHkd,
        newlyPaidHkd,
        totalPaidHkd,
        balanceDueHkd,
      },
    });

    return {
      idempotentReplay: false,
      billId: oldBill.id,
      invoiceNo: oldBill.invoiceNo,
      docType: input.docType,
      status: nextBillStatus,
      paymentStatus: nextPaymentStatus,
      netAmountHkd: totals.netAmountHkd,
      paidAmountHkd: totalPaidHkd,
      balanceDueHkd,
      issuedAtIso: oldBill.issuedAt.toISOString(),
    };
  });
}

async function recalculateBillPaymentTotalsInTx(
  tx: DbTransaction,
  bill: typeof bills.$inferSelect,
  now: Date,
) {
  const activePmts = await tx
    .select({ amount: billPayments.amount, paidAt: billPayments.paidAt })
    .from(billPayments)
    .where(and(eq(billPayments.billId, bill.id), eq(billPayments.voided, false)));

  const paidAmountHkd = roundToCents(activePmts.reduce((sum, p) => sum + Number(p.amount), 0));
  const netHkd = Number(bill.netAmount);
  const balanceDueHkd = Math.max(0, roundToCents(netHkd - paidAmountHkd));
  const paymentStatus: "unpaid" | "partial" | "paid" =
    balanceDueHkd <= 0.005 ? "paid" : paidAmountHkd > 0 ? "partial" : "unpaid";

  const promotedFromHeld = bill.status === "held" && (paidAmountHkd > 0 || paymentStatus === "paid");
  if (promotedFromHeld) {
    await promoteHeldBillOnPaymentInTx(tx, bill, now);
  }

  const paidDateHkt = formatHktBusinessDate(now);
  const existingDeliveries = await tx
    .select({ deliveryStatus: deliveryOrders.deliveryStatus })
    .from(deliveryOrders)
    .where(eq(deliveryOrders.billId, bill.id))
    .limit(1);
  const hasPendingDelivery = Boolean(existingDeliveries[0] && existingDeliveries[0].deliveryStatus !== "delivered");
  const nextIsDepositOrder = bill.isDepositOrder || promotedFromHeld;
  const nextFulfilledDate =
    paymentStatus === "paid" && !hasPendingDelivery
      ? bill.fulfilledBusinessDate ?? paidDateHkt
      : bill.fulfilledBusinessDate;
  const nextPickupDate =
    paymentStatus === "paid" && !hasPendingDelivery && nextIsDepositOrder
      ? bill.pickupDate ?? paidDateHkt
      : bill.pickupDate;

  await tx
    .update(bills)
    .set({
      status: promotedFromHeld ? "completed" : bill.status,
      paymentStatus,
      paidAmount: paidAmountHkd.toFixed(4),
      balanceDue: balanceDueHkd.toFixed(4),
      updatedAt: new Date(),
      paidAt: paymentStatus === "paid" ? bill.paidAt ?? now : null,
      isDepositOrder: nextIsDepositOrder,
      fulfilledBusinessDate: nextFulfilledDate,
      pickupDate: nextPickupDate,
    })
    .where(eq(bills.id, bill.id));

  if (bill.docType === "RETAIL_SALE" || bill.docType === "SALES_INVOICE") {
    await tx
      .update(harpInventory)
      .set({
        paymentRemark: paymentStatus === "paid" ? "Full paid" : "Deposit",
        inventoryStatus: paymentStatus === "paid" && !hasPendingDelivery ? "COMPLETED" : "SOLD_PENDING_DELIVERY",
        updatedAt: now,
      })
      .where(eq(harpInventory.hInvoiceNo, bill.invoiceNo));
  }

  return { paymentStatus, paidAmountHkd, balanceDueHkd };
}

export async function updateInvoicePaymentTx(
  db: HarpDb,
  input: {
    invoiceNo: string;
    paymentId: number;
    staffId: number;
    tenderCode: TenderCode;
    amountHkd: number;
    remarks?: string;
    referenceNo?: string;
    approvalCode?: string;
    cardLast4?: string;
  },
) {
  const now = new Date();
  return db.transaction(async (tx) => {
    const lockedBills = await tx
      .select()
      .from(bills)
      .where(eq(bills.invoiceNo, input.invoiceNo))
      .for("update");
    if (lockedBills.length === 0) throw new Error(`Invoice ${input.invoiceNo} not found`);
    const bill = lockedBills[0]!;
    if (bill.status === "sealed") throw new Error(`Bill ${bill.invoiceNo} is sealed by day-end`);
    if (bill.status === "cancelled") throw new Error(`Bill ${bill.invoiceNo} is cancelled`);
    const closedBatch = await tx
      .select({ id: dayEndBatches.id })
      .from(dayEndBatches)
      .where(
        and(
          eq(dayEndBatches.shopId, bill.shopId),
          eq(dayEndBatches.businessDate, bill.businessDate),
          eq(dayEndBatches.closed, true),
        ),
      )
      .limit(1);
    if (closedBatch.length > 0) throw new Error(`Business date ${bill.businessDate} is sealed by day-end`);

    const pmtRows = await tx
      .select()
      .from(billPayments)
      .where(and(eq(billPayments.id, input.paymentId), eq(billPayments.billId, bill.id), eq(billPayments.voided, false)))
      .limit(1);
    if (pmtRows.length === 0) throw new Error(`Deposit payment #${input.paymentId} not found`);

    const allActive = await tx
      .select({ id: billPayments.id, amount: billPayments.amount })
      .from(billPayments)
      .where(and(eq(billPayments.billId, bill.id), eq(billPayments.voided, false)));
    const otherPaid = roundToCents(
      allActive.filter((p) => p.id !== input.paymentId).reduce((s, p) => s + Number(p.amount), 0),
    );
    const nextAmt = roundToCents(input.amountHkd);
    if (!Number.isFinite(nextAmt) || nextAmt <= 0) {
      throw new Error("Deposit amount must be positive");
    }
    if (otherPaid + nextAmt > Number(bill.netAmount) + 0.005) {
      throw new Error(`Total paid cannot exceed net amount HK$${Number(bill.netAmount).toFixed(2)}`);
    }

    const payMethodId = await resolveOrEnsurePayMethodId(tx, input.tenderCode);

    const nextLast4 = input.cardLast4 !== undefined ? input.cardLast4 || null : pmtRows[0]!.cardLast4;
    await tx
      .update(billPayments)
      .set({
        payMethodId,
        tenderCode: input.tenderCode,
        amount: nextAmt.toFixed(4),
        remarks: input.remarks !== undefined ? input.remarks || null : pmtRows[0]!.remarks,
        referenceNo: input.referenceNo !== undefined ? input.referenceNo || null : pmtRows[0]!.referenceNo,
        approvalCode: input.approvalCode !== undefined ? input.approvalCode || null : pmtRows[0]!.approvalCode,
        cardLast4: nextLast4,
        maskedPan: nextLast4 ? `************${nextLast4}` : null,
      })
      .where(eq(billPayments.id, input.paymentId));

    const totalsAfter = await recalculateBillPaymentTotalsInTx(tx, bill, now);
    await tx.insert(auditLogs).values({
      shopId: bill.shopId,
      staffId: input.staffId,
      action: "UPDATE_DEPOSIT_PAYMENT",
      entityType: "bills",
      entityId: bill.invoiceNo,
      details: {
        paymentId: input.paymentId,
        oldTenderCode: pmtRows[0]!.tenderCode,
        oldAmountHkd: Number(pmtRows[0]!.amount),
        newTenderCode: input.tenderCode,
        newAmountHkd: nextAmt,
        ...totalsAfter,
      },
    });

    return { ok: true, invoiceNo: bill.invoiceNo, ...totalsAfter };
  });
}

export async function cancelInvoicePaymentTx(
  db: HarpDb,
  input: {
    invoiceNo: string;
    paymentId: number;
    staffId: number;
    reason?: string;
  },
) {
  const now = new Date();
  return db.transaction(async (tx) => {
    const lockedBills = await tx
      .select()
      .from(bills)
      .where(eq(bills.invoiceNo, input.invoiceNo))
      .for("update");
    if (lockedBills.length === 0) throw new Error(`Invoice ${input.invoiceNo} not found`);
    const bill = lockedBills[0]!;
    if (bill.status === "sealed") throw new Error(`Bill ${bill.invoiceNo} is sealed by day-end`);
    if (bill.status === "cancelled") throw new Error(`Bill ${bill.invoiceNo} is cancelled`);
    const closedBatch = await tx
      .select({ id: dayEndBatches.id })
      .from(dayEndBatches)
      .where(
        and(
          eq(dayEndBatches.shopId, bill.shopId),
          eq(dayEndBatches.businessDate, bill.businessDate),
          eq(dayEndBatches.closed, true),
        ),
      )
      .limit(1);
    if (closedBatch.length > 0) throw new Error(`Business date ${bill.businessDate} is sealed by day-end`);

    const pmtRows = await tx
      .select()
      .from(billPayments)
      .where(and(eq(billPayments.id, input.paymentId), eq(billPayments.billId, bill.id), eq(billPayments.voided, false)))
      .limit(1);
    if (pmtRows.length === 0) throw new Error(`Deposit payment #${input.paymentId} not found`);

    await tx
      .update(billPayments)
      .set({ voided: true, remarks: input.reason ? `Voided: ${input.reason}`.slice(0, 255) : pmtRows[0]!.remarks })
      .where(eq(billPayments.id, input.paymentId));

    const totalsAfter = await recalculateBillPaymentTotalsInTx(tx, bill, now);
    await tx.insert(auditLogs).values({
      shopId: bill.shopId,
      staffId: input.staffId,
      action: "CANCEL_DEPOSIT_PAYMENT",
      entityType: "bills",
      entityId: bill.invoiceNo,
      details: {
        paymentId: input.paymentId,
        tenderCode: pmtRows[0]!.tenderCode,
        cancelledAmountHkd: Number(pmtRows[0]!.amount),
        reason: input.reason ?? null,
        ...totalsAfter,
      },
    });

    return { ok: true, invoiceNo: bill.invoiceNo, ...totalsAfter };
  });
}

type DbTransaction = Parameters<Parameters<HarpDb["transaction"]>[0]>[0];

async function voidLockedBillInsideTx(
  tx: DbTransaction,
  bill: typeof bills.$inferSelect,
  staffId: number,
  reason: string,
  authorizedByStaffId?: number,
) {
  if (bill.status === "sealed") {
    throw new Error(`Bill ${bill.invoiceNo} is sealed by day-end`);
  }
  if (bill.status === "cancelled") {
    throw new Error(`Bill ${bill.invoiceNo} is already voided`);
  }
  const closedBatch = await tx
    .select({ id: dayEndBatches.id })
    .from(dayEndBatches)
    .where(
      and(
        eq(dayEndBatches.shopId, bill.shopId),
        eq(dayEndBatches.businessDate, bill.businessDate),
        eq(dayEndBatches.closed, true),
      ),
    )
    .limit(1);
  if (closedBatch.length > 0) {
    throw new Error(`Business date ${bill.businessDate} is sealed by day-end`);
  }

  const wasHeld = bill.status === "held";
  await tx
    .update(bills)
    .set({ status: "cancelled", paymentStatus: "voided", balanceDue: "0.0000", updatedAt: new Date() })
    .where(eq(bills.id, bill.id));

  if (!wasHeld) {
    await tx.update(billPayments).set({ voided: true }).where(eq(billPayments.billId, bill.id));

    const lines = await tx.select().from(billLines).where(eq(billLines.billId, bill.id));
    if (!NO_STOCK_DOC_TYPES.includes(bill.docType as BillDocType)) {
      const originalMovements =
        bill.docType === "STOCK_ADJUSTMENT" || bill.docType === "STOCKTAKE"
          ? await tx.select().from(stockMovements).where(eq(stockMovements.billId, bill.id))
          : [];
      for (const l of lines) {
        if (!l.productId || l.cancelled) continue;
        const originalDelta = originalMovements.find((movement) => movement.productId === l.productId)?.onHandDelta;
        const delta = calculateVoidStockDelta(
          bill.docType,
          Number(l.quantity),
          originalDelta === undefined ? undefined : Number(originalDelta),
        ).toFixed(4);
        const balRows = await tx
          .select()
          .from(stockBalances)
          .where(and(eq(stockBalances.shopId, bill.shopId), eq(stockBalances.productId, l.productId)))
          .for("update");
        const currentCost = Number(balRows[0]?.movingAvgCost ?? 0);
        if (balRows.length === 0) {
          await tx.insert(stockBalances).values({
            shopId: bill.shopId,
            productId: l.productId,
            onHandQty: delta,
            movingAvgCost: currentCost.toFixed(4),
          });
        } else {
          await tx
            .update(stockBalances)
            .set({ onHandQty: sql`${stockBalances.onHandQty} + ${delta}`, updatedAt: new Date() })
            .where(eq(stockBalances.id, balRows[0]!.id));
        }

        await tx.insert(stockMovements).values({
          shopId: bill.shopId,
          productId: l.productId,
          billId: bill.id,
          movementType: "VOID_REVERSAL",
          onHandDelta: delta,
          unitCost: currentCost.toFixed(4),
          movingAvgCostAfter: currentCost.toFixed(4),
        });
      }
    }

    await tx
      .update(deliveryOrders)
      .set({ deliveryStatus: "cancelled" })
      .where(and(eq(deliveryOrders.billId, bill.id), sql`${deliveryOrders.deliveryStatus} <> 'delivered'`));

    if (bill.customerId) {
      const ledgerEntries = await tx
        .select()
        .from(crmPointLedger)
        .where(eq(crmPointLedger.billId, bill.id));
      const netDelta = ledgerEntries.reduce((acc, r) => acc + r.deltaPoints, 0);
      if (netDelta !== 0) {
        await tx.insert(crmPointLedger).values({
          customerId: bill.customerId,
          billId: bill.id,
          deltaPoints: -netDelta,
          reason: `Void reversal for ${bill.invoiceNo}`,
        });
        await tx
          .update(customers)
          .set({ pointsBalance: sql`${customers.pointsBalance} - ${netDelta}` })
          .where(eq(customers.id, bill.customerId));
      }
    }

    await tx
      .update(harpInventory)
      .set({
        inventoryStatus: "IN_STOCK",
        hInvoiceNo: "",
        customerId: null,
        customerName: "",
        customerTel: "",
        paymentRemark: "",
        updatedAt: new Date(),
      })
      .where(eq(harpInventory.hInvoiceNo, bill.invoiceNo));
  }

  await tx.insert(auditLogs).values({
    shopId: bill.shopId,
    staffId,
    action: "VOID_BILL",
    entityType: "bills",
    entityId: bill.invoiceNo,
    details: { reason, wasHeld, authorizedByStaffId: authorizedByStaffId ?? null },
  });

  if (!wasHeld) {
    await restoreCouponForVoidedInvoice(bill.invoiceNo, bill.notes, tx);
  }

  return { ok: true, invoiceNo: bill.invoiceNo, status: "cancelled" as const };
}

export async function voidBillTx(
  db: HarpDb,
  input: { invoiceNo: string; staffId: number; reason: string; authorizedByStaffId?: number },
) {
  return db.transaction(async (tx) => {
    const locked = await tx.select().from(bills).where(eq(bills.invoiceNo, input.invoiceNo)).for("update");
    if (locked.length === 0) throw new Error(`Bill ${input.invoiceNo} not found`);
    return voidLockedBillInsideTx(tx, locked[0]!, input.staffId, input.reason, input.authorizedByStaffId);
  });
}

export type StockOperationType = "PURCHASE_IN" | "ADJUST" | "WRITE_OFF" | "STOCKTAKE";

export async function recordStockOperationTx(
  db: HarpDb,
  input: {
    shopId: number;
    staffId: number;
    operationType: StockOperationType;
    lines: Array<{ productId: number; quantityOrCount: number; unitCostHkd?: number }>;
    remarks?: string;
  },
) {
  return db.transaction(async (tx) => {
    let stockTakeId: number | null = null;
    if (input.operationType === "STOCKTAKE") {
      const stRes = await tx.insert(stockTakes).values({
        shopId: input.shopId,
        staffId: input.staffId,
        status: "completed",
      });
      stockTakeId = Number(stRes[0].insertId);
    }

    const updatedProducts: Array<{ productId: number; newOnHand: number; newAvgCost: number }> = [];
    for (const line of input.lines) {
      const balRows = await tx
        .select()
        .from(stockBalances)
        .where(and(eq(stockBalances.shopId, input.shopId), eq(stockBalances.productId, line.productId)))
        .for("update");

      const currentQty = Number(balRows[0]?.onHandQty ?? 0);
      const currentCost = Number(balRows[0]?.movingAvgCost ?? 0);

      let deltaQty = line.quantityOrCount;
      let nextQty = currentQty;
      let nextCost = currentCost;
      const moveUnitCost = line.unitCostHkd ?? currentCost;
      let xc = 15;

      if (input.operationType === "PURCHASE_IN") {
        xc = 1;
        deltaQty = Math.abs(line.quantityOrCount);
        nextQty = currentQty + deltaQty;
        if (nextQty > 0 && line.unitCostHkd !== undefined) {
          const totalValue = Math.max(0, currentQty) * currentCost + deltaQty * line.unitCostHkd;
          nextCost = roundToCents(fromScaled4(toScaled4(totalValue / (Math.max(0, currentQty) + deltaQty))));
        }
      } else if (input.operationType === "WRITE_OFF") {
        xc = 10;
        deltaQty = -Math.abs(line.quantityOrCount);
        nextQty = currentQty + deltaQty;
      } else if (input.operationType === "ADJUST") {
        xc = 15;
        nextQty = currentQty + deltaQty;
      } else if (input.operationType === "STOCKTAKE") {
        xc = 93;
        deltaQty = line.quantityOrCount - currentQty;
        nextQty = line.quantityOrCount;
        await tx.insert(stockTakeLines).values({
          stockTakeId: stockTakeId!,
          productId: line.productId,
          expectedQty: currentQty.toFixed(4),
          countedQty: line.quantityOrCount.toFixed(4),
        });
      }

      if (balRows.length === 0) {
        await tx.insert(stockBalances).values({
          shopId: input.shopId,
          productId: line.productId,
          onHandQty: nextQty.toFixed(4),
          movingAvgCost: nextCost.toFixed(4),
        });
      } else {
        await tx
          .update(stockBalances)
          .set({ onHandQty: nextQty.toFixed(4), movingAvgCost: nextCost.toFixed(4), updatedAt: new Date() })
          .where(eq(stockBalances.id, balRows[0]!.id));
      }

      if (input.operationType === "PURCHASE_IN" && line.unitCostHkd !== undefined) {
        await tx
          .update(products)
          .set({ lastPurchaseCost: line.unitCostHkd.toFixed(4), avgCost: nextCost.toFixed(4) })
          .where(eq(products.id, line.productId));
      }

      await tx.insert(stockMovements).values({
        shopId: input.shopId,
        productId: line.productId,
        movementType: input.operationType,
        legacyXc: xc,
        onHandDelta: deltaQty.toFixed(4),
        unitCost: moveUnitCost.toFixed(4),
        movingAvgCostAfter: nextCost.toFixed(4),
      });

      updatedProducts.push({ productId: line.productId, newOnHand: nextQty, newAvgCost: nextCost });
    }

    await tx.insert(auditLogs).values({
      shopId: input.shopId,
      staffId: input.staffId,
      action: `STOCK_${input.operationType}`,
      entityType: "stock_balances",
      entityId: String(input.shopId),
      details: { remarks: input.remarks ?? null, updatedProducts },
    });

    return { ok: true, operationType: input.operationType, updatedProducts };
  });
}

export async function closeDayEndBatchTx(
  db: HarpDb,
  input: {
    shopId: number;
    terminalId: number;
    staffId: number;
    businessDate: string;
    countedByTender: Array<{ tenderCode: string; countedAmountHkd: number }>;
    authorizedByStaffId?: number;
  },
) {
  return db.transaction(async (tx) => {
    const [salesAgg] = await tx
      .select({
        totalNet: sql<string>`COALESCE(SUM(CASE WHEN ${bills.docType} = 'SALES_RETURN' THEN -${bills.netAmount} ELSE ${bills.netAmount} END), 0)`,
      })
      .from(bills)
      .where(
        and(
          eq(bills.shopId, input.shopId),
          eq(bills.businessDate, input.businessDate),
          sql`${bills.status} NOT IN ('cancelled', 'held')`,
          inArray(bills.docType, ["RETAIL_SALE", "SALES_INVOICE", "SALES_RETURN"]),
          sql`(${bills.sourceTable} = 'POS_V2' OR ${bills.legacyXc} NOT IN (22, 23))`,
        ),
      );

    const pmtGroups = await tx
      .select({
        tenderCode: billPayments.tenderCode,
        totalCollected: sql<string>`COALESCE(SUM(CASE WHEN ${bills.docType} IN ('SALES_RETURN', 'PETTY_PAYOUT') THEN -${billPayments.amount} ELSE ${billPayments.amount} END), 0)`,
      })
      .from(billPayments)
      .innerJoin(bills, eq(billPayments.billId, bills.id))
      .where(
        and(
          eq(bills.shopId, input.shopId),
          eq(billPayments.businessDate, input.businessDate),
          eq(billPayments.voided, false),
          sql`${bills.status} NOT IN ('cancelled', 'held')`,
        ),
      )
      .groupBy(billPayments.tenderCode);

    const expectedMap = new Map(pmtGroups.map((p) => [p.tenderCode, Number(p.totalCollected)]));
    const issuedSalesTotal = Number(salesAgg?.totalNet ?? 0);
    const collectedPaymentsTotal = Array.from(expectedMap.values()).reduce((s, v) => s + v, 0);

    const existingBatches = await tx
      .select()
      .from(dayEndBatches)
      .where(
        and(
          eq(dayEndBatches.shopId, input.shopId),
          eq(dayEndBatches.terminalId, input.terminalId),
          eq(dayEndBatches.businessDate, input.businessDate),
        ),
      );

    if (existingBatches.some((batch) => batch.closed)) {
      throw new Error(`Business date ${input.businessDate} is already sealed`);
    }
    const batchNo = existingBatches.length + 1;
    const legacyBk = `V2-${input.businessDate.replace(/-/g, "")}-${batchNo}-${crypto.randomInt(100, 999)}`;
    const res = await tx.insert(dayEndBatches).values({
      legacyBk,
      shopId: input.shopId,
      terminalId: input.terminalId,
      businessDate: input.businessDate,
      batchNo,
      status: "closed",
      issuedSalesTotal: issuedSalesTotal.toFixed(4),
      collectedPaymentsTotal: collectedPaymentsTotal.toFixed(4),
      closed: true,
      closedAt: new Date(),
    });
    const batchId = Number(res[0].insertId);

    const allTenders = new Set<string>([
      ...expectedMap.keys(),
      ...input.countedByTender.map((c) => c.tenderCode),
    ]);
    const countedMap = new Map(input.countedByTender.map((c) => [c.tenderCode, c.countedAmountHkd]));

    if (allTenders.size > 0) {
      await tx.insert(dayEndTenderCounts).values(
        Array.from(allTenders).map((code) => {
          const expected = expectedMap.get(code) ?? 0;
          const counted = countedMap.get(code) ?? expected;
          return {
            batchId,
            tenderCode: code,
            expectedCollectedAmount: expected.toFixed(4),
            countedAmount: counted.toFixed(4),
            varianceAmount: (counted - expected).toFixed(4),
          };
        }),
      );
    }

    const hourlyRows = await tx
      .select({
        hourOfDay: sql<number>`HOUR(${bills.issuedAt})`,
        cnt: sql<number>`COUNT(*)`,
        sumNet: sql<string>`COALESCE(SUM(CASE WHEN ${bills.docType} = 'SALES_RETURN' THEN -${bills.netAmount} ELSE ${bills.netAmount} END), 0)`,
      })
      .from(bills)
      .where(
        and(
          eq(bills.shopId, input.shopId),
          eq(bills.businessDate, input.businessDate),
          sql`${bills.status} NOT IN ('cancelled', 'held')`,
          inArray(bills.docType, ["RETAIL_SALE", "SALES_INVOICE", "SALES_RETURN"]),
          sql`(${bills.sourceTable} = 'POS_V2' OR ${bills.legacyXc} NOT IN (22, 23))`,
        ),
      )
      .groupBy(sql`HOUR(${bills.issuedAt})`);

    for (const h of hourlyRows) {
      await tx
        .insert(dailyHourlySales)
        .values({
          shopId: input.shopId,
          businessDate: input.businessDate,
          hourOfDay: Number(h.hourOfDay),
          billCount: Number(h.cnt),
          netSalesAmount: Number(h.sumNet).toFixed(4),
        })
        .onDuplicateKeyUpdate({
          set: {
            billCount: Number(h.cnt),
            netSalesAmount: Number(h.sumNet).toFixed(4),
          },
        });
    }

    await tx
      .update(bills)
      .set({ status: "sealed" })
      .where(
        and(
          eq(bills.shopId, input.shopId),
          eq(bills.businessDate, input.businessDate),
          eq(bills.status, "completed"),
        ),
      );

    await tx.insert(auditLogs).values({
      shopId: input.shopId,
      staffId: input.staffId,
      action: "CLOSE_DAY_END",
      entityType: "day_end_batches",
      entityId: String(batchId),
      details: {
        businessDate: input.businessDate,
        batchNo,
        issuedSalesTotal,
        collectedPaymentsTotal,
        authorizedByStaffId: input.authorizedByStaffId ?? null,
      },
    });

    return {
      ok: true,
      batchId,
      batchNo,
      businessDate: input.businessDate,
      issuedSalesTotal,
      collectedPaymentsTotal,
    };
  });
}
