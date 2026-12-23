import { NextResponse } from "next/server";
import { z } from "zod";
import {
  auditLogs,
  batchReceiveHarpsIntoInventory,
  deleteHarpInventoryRecord,
  deleteHarpRentalRecord,
  hasRolePermission,
  listAvailableHarpsForPos,
  listHarpInventory,
  listHarpRentals,
  requireSharedDb,
  upsertHarpInventoryRecord,
  upsertHarpRentalRecord,
  type HarpInventoryStatus,
  type HarpRentalLocationStatus,
} from "@hkharp/db";
import { requireAuthenticatedSession } from "@/lib/session";

const InventoryUpsertSchema = z.object({
  kind: z.literal("inventory_upsert"),
  id: z.number().int().positive().optional(),
  sku: z.string().trim().max(40).optional(),
  ubc: z.string().trim().max(40).optional(),
  brand: z.string().trim().max(80).optional(),
  model: z.string().trim().min(1).max(160),
  serialNo: z.string().trim().max(80).optional(),
  color: z.string().trim().max(80).optional(),
  harpCategory: z.string().trim().max(40).optional(),
  isSecondhand: z.boolean().optional(),
  inventoryStatus: z
    .enum(["IN_STOCK", "IN_TRANSIT_UNRESERVED", "PREORDER_IN_TRANSIT", "SOLD_PENDING_DELIVERY", "COMPLETED"])
    .optional(),
  location: z.string().trim().max(80).optional(),
  customerId: z.number().int().positive().nullable().optional(),
  customerName: z.string().trim().max(200).optional(),
  customerTel: z.string().trim().max(80).optional(),
  ovNo: z.string().trim().max(80).optional(),
  poNo: z.string().trim().max(80).optional(),
  hInvoiceNo: z.string().trim().max(64).optional(),
  dInvoiceNo: z.string().trim().max(64).optional(),
  arrivalTime: z.string().trim().max(80).optional(),
  teacherName: z.string().trim().max(160).optional(),
  studioTeacherType: z.string().trim().max(80).optional(),
  moverName: z.string().trim().max(80).optional(),
  recipientName: z.string().trim().max(120).optional(),
  deliveryAddress: z.string().trim().max(400).optional(),
  shippingStatus: z.string().trim().max(80).optional(),
  paymentRemark: z.string().trim().max(120).optional(),
  sellingPriceHkd: z.number().nonnegative().nullable().optional(),
  remarks: z.string().trim().max(500).optional(),
});

const InventoryBatchArrivalSchema = z.object({
  kind: z.literal("inventory_batch_arrival"),
  sku: z.string().trim().min(1).max(40),
  serialNumbers: z.array(z.string().trim().min(1).max(80)).min(1).max(50),
  inventoryStatus: z
    .enum(["IN_STOCK", "IN_TRANSIT_UNRESERVED", "PREORDER_IN_TRANSIT", "SOLD_PENDING_DELIVERY", "COMPLETED"])
    .optional(),
  poNo: z.string().trim().max(80).optional(),
  location: z.string().trim().max(80).optional(),
  remarks: z.string().trim().max(500).optional(),
});

const RentalUpsertSchema = z.object({
  kind: z.literal("rental_upsert"),
  id: z.number().int().positive().optional(),
  locationStatus: z.enum(["ON_RENTAL", "CENTRE", "WAREHOUSE", "SOLD_SELLING", "WAITING_LIST"]),
  sku: z.string().trim().max(40).optional(),
  model: z.string().trim().min(1).max(160),
  harpType: z.string().trim().max(40).optional(),
  serialNo: z.string().trim().max(80).optional(),
  color: z.string().trim().max(80).optional(),
  customerId: z.number().int().positive().nullable().optional(),
  customerName: z.string().trim().max(200).optional(),
  contact: z.string().trim().max(120).optional(),
  dueDateText: z.string().trim().max(120).optional(),
  dueDate: z.string().trim().max(10).nullable().optional(),
  highlightFlag: z.string().trim().max(16).optional(),
  followUpRemark: z.string().trim().max(500).optional(),
  monthlyRentHkd: z.number().nonnegative().nullable().optional(),
  buyoutPriceHkd: z.number().nonnegative().nullable().optional(),
});

const HarpPostSchema = z.discriminatedUnion("kind", [
  InventoryUpsertSchema,
  InventoryBatchArrivalSchema,
  RentalUpsertSchema,
]);

export async function GET(request: Request) {
  const auth = await requireAuthenticatedSession(1);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const url = new URL(request.url);
  const tab = url.searchParams.get("tab") ?? "list";

  if (tab === "available_sns") {
    const items = await listAvailableHarpsForPos();
    return NextResponse.json({ items });
  }

  if (tab === "rental") {
    const locationStatus = url.searchParams.get("status") ?? "ALL";
    const q = url.searchParams.get("q") ?? "";
    const res = await listHarpRentals({ locationStatus, q });
    return NextResponse.json(res);
  }

  const status = url.searchParams.get("status") ?? "ALL";
  const q = url.searchParams.get("q") ?? "";
  const sku = url.searchParams.get("sku") ?? undefined;
  const onlySecondhand = url.searchParams.get("onlySecondhand") === "1";
  const limit = Math.min(500, Math.max(1, Number(url.searchParams.get("limit") ?? "200") || 200));
  const offset = Math.max(0, Number(url.searchParams.get("offset") ?? "0") || 0);
  const res = await listHarpInventory({ status, q, sku, onlySecondhand, limit, offset });
  return NextResponse.json(res);
}

export async function POST(request: Request) {
  const auth = await requireAuthenticatedSession(1);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  if (
    auth.session.roleLevel < 2 &&
    !(await hasRolePermission(auth.session.roleLevel, "MANAGE_CATALOG"))
  ) {
    return NextResponse.json({ error: "權限不足（新增或修改豎琴紀錄需要 L2+ 或 MANAGE_CATALOG 權限）" }, { status: 403 });
  }

  const raw = await request.json().catch(() => null);
  const parsed = HarpPostSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: "豎琴資料格式不正確", issues: parsed.error.issues }, { status: 400 });
  }

  try {
    const { db } = requireSharedDb();
    if (parsed.data.kind === "inventory_upsert") {
      const record = await upsertHarpInventoryRecord({
        ...parsed.data,
        inventoryStatus: parsed.data.inventoryStatus as HarpInventoryStatus | undefined,
      });
      await db.insert(auditLogs).values({
        shopId: auth.session.shopId,
        staffId: auth.session.staffId,
        action: parsed.data.id ? "UPDATE_HARP_INVENTORY" : "CREATE_HARP_INVENTORY",
        entityType: "harp_inventory",
        entityId: String(record.id),
        details: { model: record.model, serialNo: record.serialNo, status: record.inventoryStatus },
      });
      return NextResponse.json({ ok: true, item: record }, { status: parsed.data.id ? 200 : 201 });
    }
    if (parsed.data.kind === "inventory_batch_arrival") {
      const items = await batchReceiveHarpsIntoInventory({
        sku: parsed.data.sku,
        serialNumbers: parsed.data.serialNumbers,
        inventoryStatus: parsed.data.inventoryStatus as HarpInventoryStatus | undefined,
        poNo: parsed.data.poNo,
        location: parsed.data.location,
        remarks: parsed.data.remarks,
      });
      await db.insert(auditLogs).values({
        shopId: auth.session.shopId,
        staffId: auth.session.staffId,
        action: "BATCH_RECEIVE_HARPS",
        entityType: "harp_inventory",
        entityId: parsed.data.sku,
        details: { count: items.length, serialNumbers: parsed.data.serialNumbers },
      });
      return NextResponse.json({ ok: true, items }, { status: 201 });
    }
    const record = await upsertHarpRentalRecord({
      ...parsed.data,
      locationStatus: parsed.data.locationStatus as HarpRentalLocationStatus,
    });
    await db.insert(auditLogs).values({
      shopId: auth.session.shopId,
      staffId: auth.session.staffId,
      action: parsed.data.id ? "UPDATE_HARP_RENTAL" : "CREATE_HARP_RENTAL",
      entityType: "harp_rentals",
      entityId: String(record.id),
      details: { model: record.model, serialNo: record.serialNo, locationStatus: record.locationStatus },
    });
    return NextResponse.json({ ok: true, item: record }, { status: parsed.data.id ? 200 : 201 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "儲存豎琴紀錄失敗" },
      { status: 422 },
    );
  }
}

export async function DELETE(request: Request) {
  const auth = await requireAuthenticatedSession(1);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  if (
    auth.session.roleLevel < 4 &&
    !(await hasRolePermission(auth.session.roleLevel, "MANAGE_CATALOG"))
  ) {
    return NextResponse.json({ error: "權限不足（刪除豎琴紀錄需要 MANAGE_CATALOG / L4+ 權限）" }, { status: 403 });
  }

  const url = new URL(request.url);
  const kind = url.searchParams.get("kind") ?? "inventory";
  const id = Number(url.searchParams.get("id") ?? "0");
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ error: "無效紀錄編號" }, { status: 400 });
  }

  const { db } = requireSharedDb();
  if (kind === "rental") {
    const res = await deleteHarpRentalRecord(id);
    await db.insert(auditLogs).values({
      shopId: auth.session.shopId,
      staffId: auth.session.staffId,
      action: "DELETE_HARP_RENTAL",
      entityType: "harp_rentals",
      entityId: String(id),
      details: { id },
    });
    return NextResponse.json(res);
  }
  const res = await deleteHarpInventoryRecord(id);
  await db.insert(auditLogs).values({
    shopId: auth.session.shopId,
    staffId: auth.session.staffId,
    action: "DELETE_HARP_INVENTORY",
    entityType: "harp_inventory",
    entityId: String(id),
    details: { id },
  });
  return NextResponse.json(res);
}
