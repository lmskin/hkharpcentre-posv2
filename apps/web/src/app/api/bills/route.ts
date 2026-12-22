import { NextResponse } from "next/server";
import { IssueBillOrInvoiceInputSchema } from "@hkharp/contracts";
import {
  authorizeManagerOverride,
  createBillOrInvoiceTx,
  getErunMaintConfig,
  hasRolePermission,
  requireSharedDb,
  resolveActiveStoreContext,
  updateCouponStatus,
  validateCouponForCart,
} from "@hkharp/db";
import { requireAuthenticatedSession } from "@/lib/session";

export async function POST(request: Request) {
  const auth = await requireAuthenticatedSession(1);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const raw = await request.json().catch(() => null);
  const parsed = IssueBillOrInvoiceInputSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: "Validation failed", issues: parsed.error.issues }, { status: 400 });
  }

  try {
    const isHeld = parsed.data.status === "held";
    const docType = parsed.data.docType;
    let actorStaffId = auth.session.staffId;
    const permKey =
      docType === "SALES_INVOICE"
        ? "TXN_SALES_INVOICE"
        : docType === "SALES_RETURN"
          ? "TXN_SALES_RETURN"
          : "TXN_RETAIL_SALE";

    const [permOk, erunCfg] = await Promise.all([
      hasRolePermission(auth.session.roleLevel, permKey),
      getErunMaintConfig(),
    ]);

    let needsOverride = !permOk;
    if (!isHeld && docType === "SALES_INVOICE") {
      const invPermOk = await hasRolePermission(auth.session.roleLevel, "ISSUE_INVOICE");
      if (!invPermOk) needsOverride = true;
      if (
        erunCfg.posParams.authorityThresholds.issueInvoice > 2 &&
        auth.session.roleLevel < erunCfg.posParams.authorityThresholds.issueInvoice
      ) {
        needsOverride = true;
      }
    }
    if (needsOverride) {
      const supervisor = parsed.data.managerPin
        ? await authorizeManagerOverride(parsed.data.managerPin, 4)
        : null;
      if (!supervisor) {
        return NextResponse.json(
          { error: `權限不足（需要 ${permKey} 權限或經理 PIN 覆核）` },
          { status: 403 },
        );
      }
      actorStaffId = supervisor.staffId;
    }

    if (!isHeld && parsed.data.couponCode) {
      const grossBeforeCoupon = parsed.data.lines.reduce(
        (s, l) => s + l.quantity * l.unitPriceHkd * (1 - (l.discountRate ?? 0)),
        0,
      );
      await validateCouponForCart(parsed.data.couponCode, grossBeforeCoupon);
    }

    const { db } = requireSharedDb();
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
      notes: parsed.data.notes,
    });

    if (!isHeld && parsed.data.couponCode && !result.idempotentReplay) {
      await updateCouponStatus({ code: parsed.data.couponCode, status: "redeemed" }).catch(() => {});
    }

    return NextResponse.json(result, { status: result.idempotentReplay ? 200 : 201 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to save transaction" },
      { status: 422 },
    );
  }
}
