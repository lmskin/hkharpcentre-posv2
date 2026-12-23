import { NextResponse } from "next/server";
import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { auditLogs, bills, deliveryOrders, formatHktBusinessDate, harpInventory, requireSharedDb } from "@hkharp/db";
import { requireAuthenticatedSession } from "@/lib/session";

export async function POST(request: Request) {
  const auth = await requireAuthenticatedSession(1);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const body = (await request.json().catch(() => ({}))) as { invoiceNos?: string[] };
  const invoiceNos = Array.isArray(body?.invoiceNos)
    ? body.invoiceNos.filter((v): v is string => typeof v === "string" && v.trim().length > 0)
    : [];

  try {
    const { db } = requireSharedDb();
    const todayHkt = formatHktBusinessDate();
    const updatedCount = await db.transaction(async (tx) => {
      const filters = [
        eq(bills.shopId, auth.session.shopId),
        ne(bills.status, "cancelled"),
        eq(deliveryOrders.deliveryStatus, "pending"),
      ];
      if (invoiceNos.length > 0) {
        filters.push(inArray(bills.invoiceNo, invoiceNos));
      }
      const pendingRows = await tx
        .select({
          id: deliveryOrders.id,
          billId: deliveryOrders.billId,
          invoiceNo: bills.invoiceNo,
          paymentStatus: bills.paymentStatus,
        })
        .from(deliveryOrders)
        .innerJoin(bills, eq(bills.id, deliveryOrders.billId))
        .where(and(...filters));

      if (pendingRows.length === 0) return 0;

      await tx
        .update(deliveryOrders)
        .set({ deliveryStatus: "delivered", deliveredDate: todayHkt })
        .where(
          inArray(
            deliveryOrders.id,
            pendingRows.map((r) => r.id),
          ),
        );

      await tx
        .update(bills)
        .set({
          isDepositOrder: true,
          fulfilledBusinessDate: sql`COALESCE(${bills.fulfilledBusinessDate}, ${todayHkt})`,
          pickupDate: todayHkt,
        })
        .where(
          inArray(
            bills.id,
            pendingRows.map((r) => r.billId),
          ),
        );

      const paidDeliveredNos = pendingRows.filter((r) => r.paymentStatus === "paid").map((r) => r.invoiceNo);
      if (paidDeliveredNos.length > 0) {
        await tx
          .update(harpInventory)
          .set({ inventoryStatus: "COMPLETED", paymentRemark: "Full paid", updatedAt: new Date() })
          .where(inArray(harpInventory.hInvoiceNo, paidDeliveredNos));
      }

      await tx.insert(auditLogs).values({
        shopId: auth.session.shopId,
        staffId: auth.session.staffId,
        action: "RECEIVE_ALL_DELIVERIES",
        entityType: "delivery_orders",
        entityId: String(pendingRows.length),
        details: { invoiceNos: pendingRows.map((r) => r.invoiceNo) },
      });

      return pendingRows.length;
    });

    return NextResponse.json({ ok: true, updatedCount });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "批量確認送貨失敗" },
      { status: 422 },
    );
  }
}
