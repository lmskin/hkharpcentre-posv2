import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { IssueBillOrInvoiceInputSchema, type BillDocType } from "@hkharp/contracts";
import {
  authorizeManagerOverride,
  bills,
  createBillOrInvoiceTx,
  getErunMaintConfig,
  hasRolePermission,
  redeemCouponAtomically,
  requireSharedDb,
  resolveActiveStoreContext,
  validateCouponForCart,
} from "@hkharp/db";
import { requireAuthenticatedSession } from "@/lib/session";

const DOC_PERM_MAP: Record<BillDocType, string> = {
  RETAIL_SALE: "TXN_RETAIL_SALE",
  SALES_INVOICE: "TXN_SALES_INVOICE",
  SALES_RETURN: "TXN_SALES_RETURN",
  GOODS_RECEIPT: "TXN_GOODS_RECEIPT",
  PURCHASE_RETURN: "TXN_PURCHASE_RETURN",
  STOCK_TRANSFER_OUT: "TXN_STOCK_TRANSFER",
  STOCK_TRANSFER_IN: "TXN_STOCK_TRANSFER",
  WRITE_OFF: "TXN_WRITE_OFF",
  STOCK_ADJUSTMENT: "TXN_STOCK_ADJUSTMENT",
  STOCKTAKE: "TXN_STOCKTAKE",
  PETTY_PAYOUT: "TXN_PETTY_PAYOUT",
  CRM_POINT_TXN: "MANAGE_CUSTOMERS",
};

export async function POST(request: Request) {
  const auth = await requireAuthenticatedSession(1);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const raw = await request.json().catch(() => null);
  const parsed = IssueBillOrInvoiceInputSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: "Validation failed", issues: parsed.error.issues }, { status: 400 });
  }

  try {
    const { db } = requireSharedDb();
    const isHeld = parsed.data.status === "held";
    const docType = parsed.data.docType;
    let actorStaffId = auth.session.staffId;
    const permKey = DOC_PERM_MAP[docType] ?? "TXN_RETAIL_SALE";
    let requiredPermLabel = permKey;

    const [permOk, erunCfg] = await Promise.all([
      hasRolePermission(auth.session.roleLevel, permKey),
      getErunMaintConfig(),
    ]);

    let needsOverride = !permOk;
    if (isHeld && auth.session.roleLevel < erunCfg.posParams.authorityThresholds.holdBill) {
      needsOverride = true;
      requiredPermLabel = `擱置單據 (L${erunCfg.posParams.authorityThresholds.holdBill}+)`;
    }
    if (!isHeld && docType === "SALES_INVOICE") {
      const invPermOk = await hasRolePermission(auth.session.roleLevel, "ISSUE_INVOICE");
      if (!invPermOk || auth.session.roleLevel < erunCfg.posParams.authorityThresholds.issueInvoice) {
        needsOverride = true;
        requiredPermLabel = "ISSUE_INVOICE";
      }
    }

    // Superseding an already-completed/paid bill voids it — require VOID_BILL unless it is merely a held draft
    if (parsed.data.supersedeInvoiceNo) {
      const [origBill] = await db
        .select({ status: bills.status, shopId: bills.shopId })
        .from(bills)
        .where(eq(bills.invoiceNo, parsed.data.supersedeInvoiceNo))
        .limit(1);
      if (origBill && origBill.shopId !== (auth.session.shopId || origBill.shopId)) {
        return NextResponse.json({ error: "不能跨分店作廢重開單據" }, { status: 403 });
      }
      if (origBill && origBill.status !== "held") {
        const canVoid = await hasRolePermission(auth.session.roleLevel, "VOID_BILL");
        if (!canVoid) {
          needsOverride = true;
          requiredPermLabel = "VOID_BILL";
        }
      }
    }

    if (parsed.data.amendInvoiceNo) {
      const [origBill] = await db
        .select({ status: bills.status, shopId: bills.shopId })
        .from(bills)
        .where(eq(bills.invoiceNo, parsed.data.amendInvoiceNo))
        .limit(1);
      if (origBill && origBill.shopId !== (auth.session.shopId || origBill.shopId)) {
        return NextResponse.json({ error: "不能跨分店修改單據" }, { status: 403 });
      }
      if (origBill && origBill.status !== "held") {
        const canOverridePrice = await hasRolePermission(auth.session.roleLevel, "PRICE_OVERRIDE");
        if (!canOverridePrice) {
          needsOverride = true;
          requiredPermLabel = "PRICE_OVERRIDE";
        }
      }
    }

    if (needsOverride) {
      const supervisor = parsed.data.managerPin
        ? await authorizeManagerOverride(parsed.data.managerPin, 4)
        : null;
      if (!supervisor) {
        return NextResponse.json(
          { error: `權限不足（需要 ${requiredPermLabel} 權限或經理 PIN 覆核）` },
          { status: 403 },
        );
      }
      actorStaffId = supervisor.staffId;
    }

    const subtotalForCoupon = Math.max(
      0,
      parsed.data.lines.reduce(
        (s, l) => s + l.quantity * l.unitPriceHkd * (1 - (l.discountRate ?? 0)),
        0,
      ) - (parsed.data.billDiscountHkd ?? 0),
    );

    if (!isHeld && parsed.data.couponCode) {
      await validateCouponForCart(parsed.data.couponCode, subtotalForCoupon);
    }

    const storeCtx = await resolveActiveStoreContext();
    const result = await createBillOrInvoiceTx(db, {
      clientIdempotencyKey: parsed.data.clientIdempotencyKey,
      shopId: auth.session.shopId || storeCtx.shopId,
      terminalId: parsed.data.terminalId ?? storeCtx.terminalId,
      staffId: parsed.data.salespersonId ?? auth.session.staffId,
      actorStaffId,
      docType: parsed.data.docType,
      status: parsed.data.status,
      amendInvoiceNo: parsed.data.amendInvoiceNo,
      supersedeInvoiceNo: parsed.data.supersedeInvoiceNo,
      createDeliveryOrder: parsed.data.createDeliveryOrder,
      deliveryInfo: parsed.data.deliveryInfo,
      businessDateOverride: parsed.data.businessDateOverride,
      customerId: parsed.data.customerId,
      lines: parsed.data.lines,
      initialPayments: parsed.data.initialPayments,
      billDiscountHkd: parsed.data.billDiscountHkd,
      notes: parsed.data.notes,
    });

    if (!isHeld && parsed.data.couponCode && !result.idempotentReplay) {
      await redeemCouponAtomically({
        code: parsed.data.couponCode,
        subtotalHkd: subtotalForCoupon,
        invoiceNo: result.invoiceNo,
      });
    }

    return NextResponse.json(result, { status: result.idempotentReplay ? 200 : 201 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to save transaction" },
      { status: 422 },
    );
  }
}
