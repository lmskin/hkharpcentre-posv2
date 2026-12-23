import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import {
  auditLogs,
  bills,
  deliveryOrders,
  formatHktBusinessDate,
  harpInventory,
  requireSharedDb,
  splitDeliveryAddressLines,
} from "@hkharp/db";
import { requireAuthenticatedSession } from "@/lib/session";

const DeliveryActionBodySchema = z.object({
  action: z.enum(["receive", "reject", "problem", "update_info", "reset_pending"]).default("receive"),
  scheduledDate: z.string().optional(),
  recipientPhone: z.string().optional(),
  deliveryAddress: z.string().optional(),
  remarks: z.string().optional(),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ invoiceNo: string }> },
) {
  const auth = await requireAuthenticatedSession(1);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const rawBody = await request.json().catch(() => ({}));
  const parsedBody = DeliveryActionBodySchema.safeParse(rawBody && typeof rawBody === "object" ? rawBody : {});
  if (!parsedBody.success) {
    return NextResponse.json({ error: "無效的送貨操作參數" }, { status: 400 });
  }
  const body = parsedBody.data;
  const action = body.action;
  const nextStatus =
    action === "reject"
      ? "rejected"
      : action === "problem"
        ? "problem"
        : action === "reset_pending"
          ? "pending"
          : action === "update_info"
            ? undefined
            : "delivered";
  const auditAction =
    action === "reject"
      ? "REJECT_DELIVERY"
      : action === "problem"
        ? "PROBLEM_DELIVERY"
        : action === "reset_pending"
          ? "RESET_DELIVERY_PENDING"
          : action === "update_info"
            ? "UPDATE_DELIVERY_INFO"
            : "COMPLETE_DELIVERY";
  const cleanRemarks = body.remarks !== undefined ? body.remarks.trim() : undefined;
  const parsedDate =
    body.scheduledDate && /^\d{4}-\d{2}-\d{2}$/.test(body.scheduledDate)
      ? new Date(`${body.scheduledDate}T00:00:00+08:00`)
      : body.scheduledDate === ""
        ? null
        : undefined;
  const cleanPhone = body.recipientPhone !== undefined ? body.recipientPhone.trim().slice(0, 60) : undefined;
  const cleanAddr = body.deliveryAddress !== undefined ? body.deliveryAddress.trim().slice(0, 500) : undefined;

  const { invoiceNo: rawInvoiceNo } = await context.params;
  const invoiceNo = decodeURIComponent(rawInvoiceNo);
  const { db } = requireSharedDb();
  const [bill] = await db.select().from(bills).where(eq(bills.invoiceNo, invoiceNo)).limit(1);
  if (!bill) return NextResponse.json({ error: "單據不存在" }, { status: 404 });
  if (auth.session.shopId && bill.shopId !== auth.session.shopId) {
    return NextResponse.json({ error: "不能跨分店處理送貨狀態" }, { status: 403 });
  }
  if (bill.status === "cancelled") {
    return NextResponse.json({ error: "已取消單據不能處理送貨狀態" }, { status: 422 });
  }

  try {
    await db.transaction(async (tx) => {
      const todayHkt = formatHktBusinessDate();
      const existing = await tx.select().from(deliveryOrders).where(eq(deliveryOrders.billId, bill.id)).limit(1);
      const resolvedStatus = nextStatus ?? existing[0]?.deliveryStatus ?? "pending";
      const splitLines = cleanAddr !== undefined ? splitDeliveryAddressLines(cleanAddr) : null;
      if (existing[0]) {
        await tx
          .update(deliveryOrders)
          .set({
            deliveryNo: existing[0].deliveryNo ?? `DLY-${bill.invoiceNo}`,
            deliveryStatus: resolvedStatus,
            ...(resolvedStatus === "delivered"
              ? { deliveredDate: todayHkt }
              : action === "reset_pending"
                ? { deliveredDate: null }
                : {}),
            ...(parsedDate !== undefined ? { scheduledDate: parsedDate } : {}),
            ...(cleanPhone !== undefined ? { recipientPhone: cleanPhone } : {}),
            ...(cleanAddr !== undefined
              ? {
                  deliveryAddress: cleanAddr,
                  addressLine1: splitLines![0],
                  addressLine2: splitLines![1],
                  addressLine3: splitLines![2],
                }
              : {}),
            ...(cleanRemarks !== undefined ? { remarks: cleanRemarks || null } : {}),
          })
          .where(eq(deliveryOrders.id, existing[0].id));
      } else {
        const [line1, line2, line3] = splitLines ?? ["", "", ""];
        await tx.insert(deliveryOrders).values({
          billId: bill.id,
          deliveryNo: `DLY-${bill.invoiceNo}`,
          scheduledDate: parsedDate ?? null,
          deliveredDate: resolvedStatus === "delivered" ? todayHkt : null,
          recipientPhone: cleanPhone ?? "",
          deliveryAddress: cleanAddr ?? "",
          addressLine1: line1,
          addressLine2: line2,
          addressLine3: line3,
          deliveryStatus: resolvedStatus,
          remarks: cleanRemarks || null,
        });
      }

      if (resolvedStatus === "delivered") {
        await tx
          .update(bills)
          .set({
            isDepositOrder: true,
            fulfilledBusinessDate: bill.fulfilledBusinessDate ?? todayHkt,
            pickupDate: todayHkt,
          })
          .where(eq(bills.id, bill.id));
        if (bill.paymentStatus === "paid") {
          await tx
            .update(harpInventory)
            .set({ inventoryStatus: "COMPLETED", paymentRemark: "Full paid", updatedAt: new Date() })
            .where(eq(harpInventory.hInvoiceNo, bill.invoiceNo));
        }
      } else if (action === "reset_pending" || action === "reject") {
        await tx
          .update(bills)
          .set({
            isDepositOrder: true,
            fulfilledBusinessDate: null,
            pickupDate: null,
          })
          .where(eq(bills.id, bill.id));
        await tx
          .update(harpInventory)
          .set({ inventoryStatus: "SOLD_PENDING_DELIVERY", updatedAt: new Date() })
          .where(eq(harpInventory.hInvoiceNo, bill.invoiceNo));
      }
      await tx
        .update(bills)
        .set({ updatedAt: new Date() })
        .where(eq(bills.id, bill.id));
      await tx.insert(auditLogs).values({
        shopId: bill.shopId,
        staffId: auth.session.staffId,
        action: auditAction,
        entityType: "bills",
        entityId: invoiceNo,
        details: {
          invoiceNo,
          deliveryStatus: resolvedStatus,
          scheduledDate: body.scheduledDate ?? null,
          recipientPhone: cleanPhone ?? null,
          deliveryAddress: cleanAddr ?? null,
          remarks: cleanRemarks ?? null,
        },
      });
    });

    const [delivery] = await db
      .select()
      .from(deliveryOrders)
      .where(and(eq(deliveryOrders.billId, bill.id)))
      .limit(1);
    return NextResponse.json({
      ok: true,
      invoiceNo,
      deliveryStatus: delivery?.deliveryStatus ?? nextStatus ?? "pending",
      scheduledDate: delivery?.scheduledDate ? formatHktBusinessDate(delivery.scheduledDate) : (body.scheduledDate ?? null),
      recipientPhone: delivery?.recipientPhone ?? "",
      deliveryAddress: delivery?.deliveryAddress ?? "",
      remarks: delivery?.remarks ?? "",
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "更新送貨狀態失敗" },
      { status: 422 },
    );
  }
}
