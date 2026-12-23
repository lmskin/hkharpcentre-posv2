import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import type mysql from "mysql2/promise";
import { products } from "./schema/catalog";
import { customers, customerSpecialPrices } from "./schema/crm";
import { harpInventory, harpRentals } from "./schema/harps";
import { bills } from "./schema/sales-ar";
import { getAppSettings, requireSharedDb, upsertAppSetting } from "./queries";

export type HarpRentalLocationStatus =
  | "ON_RENTAL"
  | "CENTRE"
  | "WAREHOUSE"
  | "SOLD_SELLING"
  | "WAITING_LIST";

export type HarpInventoryStatus =
  | "IN_STOCK"
  | "IN_TRANSIT_UNRESERVED"
  | "PREORDER_IN_TRANSIT"
  | "SOLD_PENDING_DELIVERY"
  | "COMPLETED";

export interface HarpRentalRecord {
  id: number;
  locationStatus: HarpRentalLocationStatus;
  productId: number | null;
  sku: string;
  model: string;
  harpType: string;
  serialNo: string;
  color: string;
  customerId: number | null;
  customerName: string;
  contact: string;
  dueDateText: string;
  dueDate: string | null;
  highlightFlag: string;
  followUpRemark: string;
  monthlyRentHkd: number | null;
  buyoutPriceHkd: number | null;
  updatedAtIso: string;
}

export interface HarpInventoryRecord {
  id: number;
  productId: number | null;
  sku: string;
  ubc: string;
  brand: string;
  model: string;
  serialNo: string;
  color: string;
  harpCategory: string;
  isSecondhand: boolean;
  inventoryStatus: HarpInventoryStatus;
  location: string;
  customerId: number | null;
  customerName: string;
  customerTel: string;
  ovNo: string;
  poNo: string;
  hInvoiceNo: string;
  dInvoiceNo: string;
  arrivalTime: string;
  teacherName: string;
  studioTeacherType: string;
  moverName: string;
  recipientName: string;
  deliveryAddress: string;
  shippingStatus: string;
  paymentRemark: string;
  sellingPriceHkd: number | null;
  remarks: string;
  updatedAtIso: string;
}

export interface AvailableHarpSnItem {
  id: number;
  productId: number | null;
  sku: string;
  ubc: string;
  brand: string;
  model: string;
  serialNo: string;
  color: string;
  inventoryStatus: HarpInventoryStatus;
  location: string;
  isSecondhand: boolean;
  poNo: string;
  remarks: string;
}

export interface CustomerSpecialPriceRecord {
  id: number;
  customerId: number;
  productId: number;
  sku: string;
  ubc: string;
  productNameZh: string;
  productNameEn: string;
  regularPriceHkd: number;
  pricingMode: "PRICE" | "DISCOUNT";
  specialPriceHkd: number | null;
  discountRate: number | null;
  remarks: string;
  updatedAtIso: string;
}

export interface DiscountPresetItem {
  id: string;
  label: string;
  rate: number;
}

export const DEFAULT_DISCOUNT_PRESETS: DiscountPresetItem[] = [
  { id: "vip_10", label: "VIP 9折 (10%)", rate: 0.1 },
  { id: "teacher_15", label: "師生 85折 (15%)", rate: 0.15 },
  { id: "birthday_20", label: "生日 8折 (20%)", rate: 0.2 },
  { id: "staff_30", label: "員工 7折 (30%)", rate: 0.3 },
];

export function inferHarpBrand(sku: string, model: string): string {
  const s = sku.toUpperCase();
  if (s.startsWith("HCSV")) return "Salvi";
  if (s.startsWith("HCLH")) return "Lyon & Healy";
  const m = model.toLowerCase();
  if (
    m.includes("salvi") ||
    m.includes("mia") ||
    m.includes("gaia") ||
    m.includes("hermes") ||
    m.includes("juno") ||
    m.includes("titan") ||
    m.includes("ana") ||
    m.includes("daphne") ||
    m.includes("arion") ||
    m.includes("aurora") ||
    m.includes("apollo") ||
    m.includes("iris") ||
    m.includes("minerva") ||
    m.includes("diana") ||
    m.includes("arianna") ||
    m.includes("m2") ||
    m.includes("donegal") ||
    m.includes("una") ||
    m.includes("delta")
  ) {
    return "Salvi";
  }
  if (
    m.includes("lyon") ||
    m.includes("ogden") ||
    m.includes("prelude") ||
    m.includes("troubadour") ||
    m.includes("drake") ||
    m.includes("chicago") ||
    m.includes("style ")
  ) {
    return "Lyon & Healy";
  }
  return "";
}

function mapRentalRow(r: typeof harpRentals.$inferSelect): HarpRentalRecord {
  return {
    id: r.id,
    locationStatus: (r.locationStatus as HarpRentalLocationStatus) || "ON_RENTAL",
    productId: r.productId ?? null,
    sku: r.sku,
    model: r.model,
    harpType: r.harpType,
    serialNo: r.serialNo,
    color: r.color,
    customerId: r.customerId ?? null,
    customerName: r.customerName,
    contact: r.contact,
    dueDateText: r.dueDateText,
    dueDate: r.dueDate ?? null,
    highlightFlag: r.highlightFlag,
    followUpRemark: r.followUpRemark,
    monthlyRentHkd: r.monthlyRentHkd !== null ? Number(r.monthlyRentHkd) : null,
    buyoutPriceHkd: r.buyoutPriceHkd !== null ? Number(r.buyoutPriceHkd) : null,
    updatedAtIso: r.updatedAt instanceof Date ? r.updatedAt.toISOString() : String(r.updatedAt),
  };
}

function formatHarpCustomerName(c: {
  nameEn?: string | null;
  nameZh?: string | null;
  legacyId?: string | null;
}): string {
  const base = (c.nameEn || c.nameZh || "").trim();
  const lid = (c.legacyId || "").trim();
  if (base && lid) return `${base} (${lid})`;
  if (base) return base;
  return lid ? `(${lid})` : "";
}

function mapInventoryRow(r: typeof harpInventory.$inferSelect): HarpInventoryRecord {
  return {
    id: r.id,
    productId: r.productId ?? null,
    sku: r.sku,
    ubc: r.ubc,
    brand: r.brand,
    model: r.model,
    serialNo: r.serialNo,
    color: r.color,
    harpCategory: r.harpCategory,
    isSecondhand: Boolean(r.isSecondhand),
    inventoryStatus: (r.inventoryStatus as HarpInventoryStatus) || "IN_STOCK",
    location: r.location,
    customerId: r.customerId ?? null,
    customerName: r.customerName,
    customerTel: r.customerTel,
    ovNo: r.ovNo,
    poNo: r.poNo,
    hInvoiceNo: r.hInvoiceNo,
    dInvoiceNo: r.dInvoiceNo,
    arrivalTime: r.arrivalTime,
    teacherName: r.teacherName,
    studioTeacherType: r.studioTeacherType,
    moverName: r.moverName,
    recipientName: r.recipientName,
    deliveryAddress: r.deliveryAddress,
    shippingStatus: r.shippingStatus,
    paymentRemark: r.paymentRemark,
    sellingPriceHkd: r.sellingPriceHkd !== null ? Number(r.sellingPriceHkd) : null,
    remarks: r.remarks,
    updatedAtIso: r.updatedAt instanceof Date ? r.updatedAt.toISOString() : String(r.updatedAt),
  };
}

export async function listHarpInventory(filters?: {
  status?: string;
  q?: string;
  sku?: string;
  onlySecondhand?: boolean;
  limit?: number;
  offset?: number;
}): Promise<{
  items: HarpInventoryRecord[];
  total: number;
  statusCounts: Record<string, number>;
}> {
  const { pool } = requireSharedDb();
  const limit = Math.min(500, Math.max(1, filters?.limit ?? 200));
  const offset = Math.max(0, filters?.offset ?? 0);

  const whereParts: string[] = [];
  const params: Array<string | number> = [];

  if (filters?.status && filters.status !== "ALL") {
    whereParts.push("hi.inventory_status = ?");
    params.push(filters.status);
  }
  if (filters?.sku?.trim()) {
    whereParts.push("hi.sku = ?");
    params.push(filters.sku.trim());
  }
  if (filters?.onlySecondhand) {
    whereParts.push("hi.is_secondhand = 1");
  }
  const q = (filters?.q ?? "").trim();
  if (q) {
    const like = `%${q}%`;
    whereParts.push(
      `(hi.model LIKE ? OR hi.brand LIKE ? OR hi.serial_no LIKE ? OR hi.color LIKE ? OR hi.sku LIKE ? OR hi.ubc LIKE ? OR hi.customer_name LIKE ? OR hi.customer_tel LIKE ? OR hi.h_invoice_no LIKE ? OR hi.po_no LIKE ? OR hi.ov_no LIKE ? OR c.name_en LIKE ? OR c.name_zh LIKE ? OR c.legacy_id LIKE ? OR c.phone LIKE ? OR c.phone2 LIKE ?)`,
    );
    for (let i = 0; i < 16; i++) params.push(like);
  }

  const fromJoin = `
    FROM harp_inventory hi
    LEFT JOIN bills b ON hi.h_invoice_no <> '' AND b.invoice_no = hi.h_invoice_no
    LEFT JOIN customers c ON c.id = COALESCE(hi.customer_id, b.customer_id)
  `;
  const whereSql = whereParts.length > 0 ? `WHERE ${whereParts.join(" AND ")}` : "";

  const [[rows], [countRows], [statusRows]] = await Promise.all([
    pool.query<mysql.RowDataPacket[]>(
      `SELECT
         hi.*,
         COALESCE(hi.customer_id, b.customer_id) AS resolved_customer_id,
         c.name_en AS cust_name_en,
         c.name_zh AS cust_name_zh,
         c.legacy_id AS cust_legacy_id,
         c.phone AS cust_phone,
         c.phone2 AS cust_phone2
       ${fromJoin}
       ${whereSql}
       ORDER BY
         FIELD(hi.inventory_status, 'IN_STOCK', 'PREORDER_IN_TRANSIT', 'IN_TRANSIT_UNRESERVED', 'SOLD_PENDING_DELIVERY', 'COMPLETED'),
         hi.id DESC
       LIMIT ? OFFSET ?`,
      [...params, limit, offset],
    ),
    pool.query<mysql.RowDataPacket[]>(
      `SELECT COUNT(*) AS total ${fromJoin} ${whereSql}`,
      params,
    ),
    pool.query<mysql.RowDataPacket[]>(
      "SELECT inventory_status AS status, COUNT(*) AS cnt FROM harp_inventory GROUP BY inventory_status",
    ),
  ]);

  const statusCounts: Record<string, number> = {
    ALL: 0,
    IN_STOCK: 0,
    IN_TRANSIT_UNRESERVED: 0,
    PREORDER_IN_TRANSIT: 0,
    SOLD_PENDING_DELIVERY: 0,
    COMPLETED: 0,
  };
  for (const sr of statusRows ?? []) {
    const cnt = Number(sr.cnt ?? 0);
    statusCounts[String(sr.status)] = cnt;
    statusCounts.ALL = (statusCounts.ALL ?? 0) + cnt;
  }

  const items: HarpInventoryRecord[] = (rows ?? []).map((r) => {
    const rawName = String(r.customer_name ?? "").trim();
    const rawTel = String(r.customer_tel ?? "").trim();
    const fallbackName = formatHarpCustomerName({
      nameEn: r.cust_name_en as string | null,
      nameZh: r.cust_name_zh as string | null,
      legacyId: r.cust_legacy_id as string | null,
    });
    const fallbackTel = String(r.cust_phone || r.cust_phone2 || "").trim();
    return {
      id: Number(r.id),
      productId: r.product_id !== null && r.product_id !== undefined ? Number(r.product_id) : null,
      sku: String(r.sku ?? ""),
      ubc: String(r.ubc ?? ""),
      brand: String(r.brand ?? ""),
      model: String(r.model ?? ""),
      serialNo: String(r.serial_no ?? ""),
      color: String(r.color ?? ""),
      harpCategory: String(r.harp_category ?? ""),
      isSecondhand: Boolean(r.is_secondhand),
      inventoryStatus: (String(r.inventory_status ?? "IN_STOCK") as HarpInventoryStatus) || "IN_STOCK",
      location: String(r.location ?? ""),
      customerId:
        r.resolved_customer_id !== null && r.resolved_customer_id !== undefined
          ? Number(r.resolved_customer_id)
          : null,
      customerName: rawName || fallbackName,
      customerTel: rawTel || fallbackTel,
      ovNo: String(r.ov_no ?? ""),
      poNo: String(r.po_no ?? ""),
      hInvoiceNo: String(r.h_invoice_no ?? ""),
      dInvoiceNo: String(r.d_invoice_no ?? ""),
      arrivalTime: String(r.arrival_time ?? ""),
      teacherName: String(r.teacher_name ?? ""),
      studioTeacherType: String(r.studio_teacher_type ?? ""),
      moverName: String(r.mover_name ?? ""),
      recipientName: String(r.recipient_name ?? ""),
      deliveryAddress: String(r.delivery_address ?? ""),
      shippingStatus: String(r.shipping_status ?? ""),
      paymentRemark: String(r.payment_remark ?? ""),
      sellingPriceHkd:
        r.selling_price_hkd !== null && r.selling_price_hkd !== undefined ? Number(r.selling_price_hkd) : null,
      remarks: String(r.remarks ?? ""),
      updatedAtIso:
        r.updated_at instanceof Date ? r.updated_at.toISOString() : String(r.updated_at ?? ""),
    };
  });

  return {
    items,
    total: Number(countRows[0]?.total ?? 0),
    statusCounts,
  };
}

export async function listAvailableHarpsForPos(): Promise<AvailableHarpSnItem[]> {
  const { db } = requireSharedDb();
  const rows = await db
    .select({
      id: harpInventory.id,
      productId: harpInventory.productId,
      sku: harpInventory.sku,
      ubc: harpInventory.ubc,
      brand: harpInventory.brand,
      model: harpInventory.model,
      serialNo: harpInventory.serialNo,
      color: harpInventory.color,
      inventoryStatus: harpInventory.inventoryStatus,
      location: harpInventory.location,
      isSecondhand: harpInventory.isSecondhand,
      poNo: harpInventory.poNo,
      remarks: harpInventory.remarks,
    })
    .from(harpInventory)
    .where(
      and(
        inArray(harpInventory.inventoryStatus, ["IN_STOCK", "PREORDER_IN_TRANSIT"]),
        sql`TRIM(${harpInventory.serialNo}) <> ''`,
        sql`TRIM(${harpInventory.sku}) <> ''`,
      ),
    )
    .orderBy(
      sql`FIELD(${harpInventory.inventoryStatus}, 'IN_STOCK', 'PREORDER_IN_TRANSIT')`,
      desc(harpInventory.id),
    );

  return rows.map((r) => ({
    ...r,
    inventoryStatus: r.inventoryStatus as HarpInventoryStatus,
    isSecondhand: Boolean(r.isSecondhand),
  }));
}

export async function upsertHarpInventoryRecord(input: {
  id?: number;
  sku?: string;
  ubc?: string;
  brand?: string;
  model: string;
  serialNo?: string;
  color?: string;
  harpCategory?: string;
  isSecondhand?: boolean;
  inventoryStatus?: HarpInventoryStatus;
  location?: string;
  customerId?: number | null;
  customerName?: string;
  customerTel?: string;
  ovNo?: string;
  poNo?: string;
  hInvoiceNo?: string;
  dInvoiceNo?: string;
  arrivalTime?: string;
  teacherName?: string;
  studioTeacherType?: string;
  moverName?: string;
  recipientName?: string;
  deliveryAddress?: string;
  shippingStatus?: string;
  paymentRemark?: string;
  sellingPriceHkd?: number | null;
  remarks?: string;
}): Promise<HarpInventoryRecord> {
  const { db } = requireSharedDb();
  const existingRow = input.id
    ? (await db.select().from(harpInventory).where(eq(harpInventory.id, input.id)).limit(1))[0]
    : undefined;

  let productId: number | null = existingRow?.productId ?? null;
  let resolvedSku = input.sku !== undefined ? input.sku.trim() : (existingRow?.sku ?? "");
  let resolvedUbc = input.ubc !== undefined ? input.ubc.trim() : (existingRow?.ubc ?? "");
  if (resolvedSku) {
    const prod = await db
      .select({ id: products.id, barcode: products.barcode, ubc: products.ubc })
      .from(products)
      .where(eq(products.barcode, resolvedSku))
      .limit(1);
    if (prod[0]) {
      productId = prod[0].id;
      resolvedSku = prod[0].barcode;
      if (!resolvedUbc) resolvedUbc = prod[0].ubc;
    }
  }

  let resolvedCustomerId: number | null =
    input.customerId !== undefined ? input.customerId : (existingRow?.customerId ?? null);
  let resolvedCustomerName = (
    input.customerName !== undefined ? input.customerName.trim() : (existingRow?.customerName ?? "")
  ).slice(0, 200);
  let resolvedCustomerTel = (
    input.customerTel !== undefined ? input.customerTel.trim() : (existingRow?.customerTel ?? "")
  ).slice(0, 80);
  const resolvedHInvoiceNo = (
    input.hInvoiceNo !== undefined ? input.hInvoiceNo.trim() : (existingRow?.hInvoiceNo ?? "")
  ).slice(0, 64);

  if (!resolvedCustomerId && resolvedHInvoiceNo) {
    const [bRow] = await db
      .select({ customerId: bills.customerId })
      .from(bills)
      .where(eq(bills.invoiceNo, resolvedHInvoiceNo))
      .limit(1);
    if (bRow?.customerId) resolvedCustomerId = bRow.customerId;
  }
  if (resolvedCustomerId && (!resolvedCustomerName || !resolvedCustomerTel)) {
    const [cRow] = await db
      .select({
        nameEn: customers.nameEn,
        nameZh: customers.nameZh,
        legacyId: customers.legacyId,
        phone: customers.phone,
        phone2: customers.phone2,
      })
      .from(customers)
      .where(eq(customers.id, resolvedCustomerId))
      .limit(1);
    if (cRow) {
      if (!resolvedCustomerName) resolvedCustomerName = formatHarpCustomerName(cRow).slice(0, 200);
      if (!resolvedCustomerTel) resolvedCustomerTel = (cRow.phone || cRow.phone2 || "").trim().slice(0, 80);
    }
  }

  const values = {
    productId,
    sku: resolvedSku.slice(0, 40),
    ubc: resolvedUbc.slice(0, 40),
    brand: ((input.brand !== undefined ? input.brand.trim() : existingRow?.brand) || inferHarpBrand(resolvedSku, input.model)).slice(0, 80),
    model: input.model.trim().slice(0, 160),
    serialNo: (input.serialNo !== undefined ? input.serialNo.trim() : (existingRow?.serialNo ?? "")).slice(0, 80),
    color: (input.color !== undefined ? input.color.trim() : (existingRow?.color ?? "")).slice(0, 80),
    harpCategory: (input.harpCategory !== undefined ? input.harpCategory.trim() : (existingRow?.harpCategory ?? "")).slice(0, 40),
    isSecondhand: input.isSecondhand !== undefined ? Boolean(input.isSecondhand) : Boolean(existingRow?.isSecondhand),
    inventoryStatus: input.inventoryStatus ?? (existingRow?.inventoryStatus as HarpInventoryStatus | undefined) ?? "IN_STOCK",
    location: ((input.location !== undefined ? input.location.trim() : existingRow?.location) || "Centre").slice(0, 80),
    customerId: resolvedCustomerId,
    customerName: resolvedCustomerName,
    customerTel: resolvedCustomerTel,
    ovNo: (input.ovNo !== undefined ? input.ovNo.trim() : (existingRow?.ovNo ?? "")).slice(0, 80),
    poNo: (input.poNo !== undefined ? input.poNo.trim() : (existingRow?.poNo ?? "")).slice(0, 80),
    hInvoiceNo: resolvedHInvoiceNo,
    dInvoiceNo: (input.dInvoiceNo !== undefined ? input.dInvoiceNo.trim() : (existingRow?.dInvoiceNo ?? "")).slice(0, 64),
    arrivalTime: (input.arrivalTime !== undefined ? input.arrivalTime.trim() : (existingRow?.arrivalTime ?? "")).slice(0, 80),
    teacherName: (input.teacherName !== undefined ? input.teacherName.trim() : (existingRow?.teacherName ?? "")).slice(0, 160),
    studioTeacherType: (input.studioTeacherType !== undefined ? input.studioTeacherType.trim() : (existingRow?.studioTeacherType ?? "")).slice(0, 80),
    moverName: (input.moverName !== undefined ? input.moverName.trim() : (existingRow?.moverName ?? "")).slice(0, 80),
    recipientName: (input.recipientName !== undefined ? input.recipientName.trim() : (existingRow?.recipientName ?? "")).slice(0, 120),
    deliveryAddress: (input.deliveryAddress !== undefined ? input.deliveryAddress.trim() : (existingRow?.deliveryAddress ?? "")).slice(0, 400),
    shippingStatus: (input.shippingStatus !== undefined ? input.shippingStatus.trim() : (existingRow?.shippingStatus ?? "")).slice(0, 80),
    paymentRemark: (input.paymentRemark !== undefined ? input.paymentRemark.trim() : (existingRow?.paymentRemark ?? "")).slice(0, 120),
    sellingPriceHkd:
      input.sellingPriceHkd !== undefined
        ? input.sellingPriceHkd !== null
          ? Number(input.sellingPriceHkd).toFixed(4)
          : null
        : (existingRow?.sellingPriceHkd ?? null),
    remarks: (input.remarks !== undefined ? input.remarks.trim() : (existingRow?.remarks ?? "")).slice(0, 500),
    updatedAt: new Date(),
  };

  let targetId = input.id;
  if (targetId) {
    await db.update(harpInventory).set(values).where(eq(harpInventory.id, targetId));
  } else {
    const res = await db.insert(harpInventory).values(values);
    targetId = Number(res[0].insertId);
  }
  const [saved] = await db.select().from(harpInventory).where(eq(harpInventory.id, targetId!)).limit(1);
  return mapInventoryRow(saved!);
}

export async function deleteHarpInventoryRecord(id: number): Promise<{ ok: boolean }> {
  const { db } = requireSharedDb();
  await db.delete(harpInventory).where(eq(harpInventory.id, id));
  return { ok: true };
}

export async function batchReceiveHarpsIntoInventory(input: {
  sku: string;
  serialNumbers: string[];
  inventoryStatus?: HarpInventoryStatus;
  poNo?: string;
  location?: string;
  remarks?: string;
}): Promise<HarpInventoryRecord[]> {
  const { db } = requireSharedDb();
  const cleanSns = Array.from(
    new Set(input.serialNumbers.map((s) => s.trim()).filter((s) => s.length > 0)),
  );
  if (cleanSns.length === 0) return [];

  const [prod] = await db
    .select()
    .from(products)
    .where(eq(products.barcode, input.sku.trim()))
    .limit(1);

  const modelName = prod ? prod.nameEn || prod.nameZh : input.sku.trim();
  const brand = inferHarpBrand(input.sku, modelName);
  const status = input.inventoryStatus ?? "IN_STOCK";
  const results: HarpInventoryRecord[] = [];

  for (const sn of cleanSns) {
    const existing = await db
      .select()
      .from(harpInventory)
      .where(and(eq(harpInventory.serialNo, sn), eq(harpInventory.sku, input.sku.trim())))
      .limit(1);

    if (existing[0]) {
      const updated = await upsertHarpInventoryRecord({
        id: existing[0].id,
        sku: prod?.barcode ?? input.sku.trim(),
        ubc: prod?.ubc ?? existing[0].ubc,
        brand: existing[0].brand || brand,
        model: existing[0].model || modelName,
        serialNo: sn,
        color: existing[0].color || prod?.colorName || "",
        isSecondhand: existing[0].isSecondhand,
        inventoryStatus:
          existing[0].inventoryStatus === "IN_TRANSIT_UNRESERVED" ||
          existing[0].inventoryStatus === "PREORDER_IN_TRANSIT"
            ? status
            : (existing[0].inventoryStatus as HarpInventoryStatus),
        location: input.location ?? (existing[0].location || "Centre"),
        poNo: input.poNo ?? existing[0].poNo,
        sellingPriceHkd:
          existing[0].sellingPriceHkd !== null
            ? Number(existing[0].sellingPriceHkd)
            : prod
              ? Number(prod.sellPrice)
              : null,
        remarks: input.remarks ?? existing[0].remarks,
      });
      results.push(updated);
    } else {
      const created = await upsertHarpInventoryRecord({
        sku: prod?.barcode ?? input.sku.trim(),
        ubc: prod?.ubc ?? "",
        brand,
        model: modelName,
        serialNo: sn,
        color: prod?.colorName ?? "",
        harpCategory: modelName.toLowerCase().includes("pedal") ? "Pedal" : "Lever",
        isSecondhand: /second\s*hand|二手/i.test(modelName),
        inventoryStatus: status,
        location: input.location?.trim() || "Centre",
        poNo: input.poNo ?? "",
        sellingPriceHkd: prod ? Number(prod.sellPrice) : null,
        remarks: input.remarks ?? "",
      });
      results.push(created);
    }
  }
  return results;
}

export async function listHarpRentals(filters?: {
  locationStatus?: string;
  q?: string;
}): Promise<{
  items: HarpRentalRecord[];
  statusCounts: Record<string, number>;
}> {
  const { db, pool } = requireSharedDb();
  const conditions = [];
  if (filters?.locationStatus && filters.locationStatus !== "ALL") {
    conditions.push(eq(harpRentals.locationStatus, filters.locationStatus));
  }
  const q = (filters?.q ?? "").trim();
  if (q) {
    const like = `%${q}%`;
    conditions.push(
      or(
        sql`${harpRentals.model} LIKE ${like}`,
        sql`${harpRentals.serialNo} LIKE ${like}`,
        sql`${harpRentals.color} LIKE ${like}`,
        sql`${harpRentals.customerName} LIKE ${like}`,
        sql`${harpRentals.contact} LIKE ${like}`,
        sql`${harpRentals.followUpRemark} LIKE ${like}`,
        sql`${harpRentals.sku} LIKE ${like}`,
      )!,
    );
  }
  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

  const [rows, statusRows] = await Promise.all([
    db
      .select()
      .from(harpRentals)
      .where(whereClause)
      .orderBy(
        sql`FIELD(${harpRentals.locationStatus}, 'ON_RENTAL', 'CENTRE', 'WAREHOUSE', 'WAITING_LIST', 'SOLD_SELLING')`,
        harpRentals.id,
      ),
    pool.query(
      "SELECT location_status AS status, COUNT(*) AS cnt FROM harp_rentals GROUP BY location_status",
    ),
  ]);

  const statusCounts: Record<string, number> = {
    ALL: 0,
    ON_RENTAL: 0,
    CENTRE: 0,
    WAREHOUSE: 0,
    SOLD_SELLING: 0,
    WAITING_LIST: 0,
  };
  for (const sr of (statusRows[0] as Array<{ status: string; cnt: number }>) ?? []) {
    const cnt = Number(sr.cnt ?? 0);
    statusCounts[sr.status] = cnt;
    statusCounts.ALL = (statusCounts.ALL ?? 0) + cnt;
  }

  return {
    items: rows.map(mapRentalRow),
    statusCounts,
  };
}

export async function upsertHarpRentalRecord(input: {
  id?: number;
  locationStatus: HarpRentalLocationStatus;
  sku?: string;
  model: string;
  harpType?: string;
  serialNo?: string;
  color?: string;
  customerId?: number | null;
  customerName?: string;
  contact?: string;
  dueDateText?: string;
  dueDate?: string | null;
  highlightFlag?: string;
  followUpRemark?: string;
  monthlyRentHkd?: number | null;
  buyoutPriceHkd?: number | null;
}): Promise<HarpRentalRecord> {
  const { db } = requireSharedDb();
  const existingRow = input.id
    ? (await db.select().from(harpRentals).where(eq(harpRentals.id, input.id)).limit(1))[0]
    : undefined;

  let productId: number | null = existingRow?.productId ?? null;
  const resolvedSku = input.sku !== undefined ? input.sku.trim() : (existingRow?.sku ?? "");
  if (resolvedSku) {
    const prod = await db
      .select({ id: products.id })
      .from(products)
      .where(eq(products.barcode, resolvedSku))
      .limit(1);
    if (prod[0]) productId = prod[0].id;
  }

  const cleanDueText = (input.dueDateText !== undefined ? input.dueDateText.trim() : (existingRow?.dueDateText ?? "")).slice(0, 120);
  const inferredIsoDue = (() => {
    if (input.dueDate && /^\d{4}-\d{2}-\d{2}$/.test(input.dueDate)) return input.dueDate;
    if (cleanDueText) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(cleanDueText)) return cleanDueText;
      const dmy = cleanDueText.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})$/);
      if (dmy) {
        return `${dmy[3]}-${dmy[2]!.padStart(2, "0")}-${dmy[1]!.padStart(2, "0")}`;
      }
      const ymd = cleanDueText.match(/^(\d{4})[\/.-](\d{1,2})[\/.-](\d{1,2})$/);
      if (ymd) {
        return `${ymd[1]}-${ymd[2]!.padStart(2, "0")}-${ymd[3]!.padStart(2, "0")}`;
      }
    }
    return input.dueDate === undefined ? (existingRow?.dueDate ?? null) : null;
  })();

  const values = {
    locationStatus: input.locationStatus,
    productId,
    sku: resolvedSku.slice(0, 40),
    model: input.model.trim().slice(0, 160),
    harpType: ((input.harpType !== undefined ? input.harpType.trim() : existingRow?.harpType) || "Lever").slice(0, 40),
    serialNo: (input.serialNo !== undefined ? input.serialNo.trim() : (existingRow?.serialNo ?? "")).slice(0, 80),
    color: (input.color !== undefined ? input.color.trim() : (existingRow?.color ?? "")).slice(0, 80),
    customerId: input.customerId !== undefined ? input.customerId : (existingRow?.customerId ?? null),
    customerName: (input.customerName !== undefined ? input.customerName.trim() : (existingRow?.customerName ?? "")).slice(0, 200),
    contact: (input.contact !== undefined ? input.contact.trim() : (existingRow?.contact ?? "")).slice(0, 120),
    dueDateText: cleanDueText,
    dueDate: inferredIsoDue,
    highlightFlag: (input.highlightFlag !== undefined ? input.highlightFlag.trim() : (existingRow?.highlightFlag ?? "")).slice(0, 16),
    followUpRemark: (input.followUpRemark !== undefined ? input.followUpRemark.trim() : (existingRow?.followUpRemark ?? "")).slice(0, 500),
    monthlyRentHkd:
      input.monthlyRentHkd !== undefined
        ? input.monthlyRentHkd !== null
          ? Number(input.monthlyRentHkd).toFixed(4)
          : null
        : (existingRow?.monthlyRentHkd ?? null),
    buyoutPriceHkd:
      input.buyoutPriceHkd !== undefined
        ? input.buyoutPriceHkd !== null
          ? Number(input.buyoutPriceHkd).toFixed(4)
          : null
        : (existingRow?.buyoutPriceHkd ?? null),
    updatedAt: new Date(),
  };

  let targetId = input.id;
  if (targetId) {
    await db.update(harpRentals).set(values).where(eq(harpRentals.id, targetId));
  } else {
    const res = await db.insert(harpRentals).values(values);
    targetId = Number(res[0].insertId);
  }
  const [saved] = await db.select().from(harpRentals).where(eq(harpRentals.id, targetId!)).limit(1);
  return mapRentalRow(saved!);
}

export async function deleteHarpRentalRecord(id: number): Promise<{ ok: boolean }> {
  const { db } = requireSharedDb();
  await db.delete(harpRentals).where(eq(harpRentals.id, id));
  return { ok: true };
}

export async function listCustomerSpecialPrices(customerId: number): Promise<CustomerSpecialPriceRecord[]> {
  const { db } = requireSharedDb();
  const rows = await db
    .select({
      id: customerSpecialPrices.id,
      customerId: customerSpecialPrices.customerId,
      productId: customerSpecialPrices.productId,
      sku: customerSpecialPrices.sku,
      pricingMode: customerSpecialPrices.pricingMode,
      specialPrice: customerSpecialPrices.specialPrice,
      discountRate: customerSpecialPrices.discountRate,
      remarks: customerSpecialPrices.remarks,
      updatedAt: customerSpecialPrices.updatedAt,
      ubc: products.ubc,
      productNameZh: products.nameZh,
      productNameEn: products.nameEn,
      sellPrice: products.sellPrice,
    })
    .from(customerSpecialPrices)
    .innerJoin(products, eq(products.id, customerSpecialPrices.productId))
    .where(eq(customerSpecialPrices.customerId, customerId))
    .orderBy(desc(customerSpecialPrices.updatedAt), desc(customerSpecialPrices.id));

  return rows.map((r) => ({
    id: r.id,
    customerId: r.customerId,
    productId: r.productId,
    sku: r.sku,
    ubc: r.ubc,
    productNameZh: r.productNameZh,
    productNameEn: r.productNameEn,
    regularPriceHkd: Number(r.sellPrice),
    pricingMode: r.pricingMode === "DISCOUNT" ? "DISCOUNT" : "PRICE",
    specialPriceHkd: r.specialPrice !== null ? Number(r.specialPrice) : null,
    discountRate: r.discountRate !== null ? Number(r.discountRate) : null,
    remarks: r.remarks,
    updatedAtIso: r.updatedAt instanceof Date ? r.updatedAt.toISOString() : String(r.updatedAt),
  }));
}

export async function upsertCustomerSpecialPrice(input: {
  customerId: number;
  sku: string;
  pricingMode: "PRICE" | "DISCOUNT";
  specialPriceHkd?: number | null;
  discountPct?: number | null;
  remarks?: string;
}): Promise<CustomerSpecialPriceRecord> {
  const { db, pool } = requireSharedDb();
  const [cust] = await db
    .select({ id: customers.id })
    .from(customers)
    .where(eq(customers.id, input.customerId))
    .limit(1);
  if (!cust) throw new Error(`找不到客戶 #${input.customerId}`);

  const trimmedCode = input.sku.trim();
  const [prod] = await db
    .select()
    .from(products)
    .where(or(eq(products.barcode, trimmedCode), eq(products.ubc, trimmedCode)))
    .limit(1);
  if (!prod) throw new Error(`找不到貨品條碼 / 貨碼：${trimmedCode}`);

  const specialPriceVal =
    input.pricingMode === "PRICE" && input.specialPriceHkd !== null && input.specialPriceHkd !== undefined
      ? Math.max(0, Number(input.specialPriceHkd)).toFixed(4)
      : null;
  const discountRateVal =
    input.pricingMode === "DISCOUNT" && input.discountPct !== null && input.discountPct !== undefined
      ? Math.max(0, Math.min(1, Number(input.discountPct) / 100)).toFixed(4)
      : null;

  if (input.pricingMode === "PRICE" && specialPriceVal === null) {
    throw new Error("請輸入客戶特別單價 (HK$)");
  }
  if (input.pricingMode === "DISCOUNT" && discountRateVal === null) {
    throw new Error("請輸入客戶特別折扣 (%)");
  }

  await pool.query(
    `INSERT INTO customer_special_prices
      (customer_id, product_id, sku, pricing_mode, special_price, discount_rate, remarks)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       sku = VALUES(sku),
       pricing_mode = VALUES(pricing_mode),
       special_price = VALUES(special_price),
       discount_rate = VALUES(discount_rate),
       remarks = VALUES(remarks),
       updated_at = CURRENT_TIMESTAMP`,
    [
      cust.id,
      prod.id,
      prod.barcode,
      input.pricingMode,
      specialPriceVal,
      discountRateVal,
      (input.remarks ?? "").trim().slice(0, 200),
    ],
  );

  const items = await listCustomerSpecialPrices(cust.id);
  const matched = items.find((i) => i.productId === prod.id);
  if (!matched) throw new Error("儲存客戶特別價錢失敗");
  return matched;
}

export async function deleteCustomerSpecialPrice(id: number): Promise<{ ok: boolean }> {
  const { db } = requireSharedDb();
  await db.delete(customerSpecialPrices).where(eq(customerSpecialPrices.id, id));
  return { ok: true };
}

export async function getDiscountPresets(): Promise<DiscountPresetItem[]> {
  const settings = await getAppSettings();
  const raw = settings.discount_presets as { presets?: unknown } | undefined;
  if (raw && Array.isArray(raw.presets) && raw.presets.length > 0) {
    const clean = raw.presets
      .map((item, idx) => {
        const rec = item as { id?: unknown; label?: unknown; rate?: unknown };
        const label = typeof rec.label === "string" ? rec.label.trim() : "";
        const rate = typeof rec.rate === "number" ? rec.rate : Number(rec.rate);
        if (!label || !Number.isFinite(rate) || rate < 0 || rate > 1) return null;
        return {
          id: typeof rec.id === "string" && rec.id.trim() ? rec.id.trim() : `preset_${idx + 1}`,
          label: label.slice(0, 60),
          rate: Number(rate.toFixed(4)),
        };
      })
      .filter((x): x is DiscountPresetItem => x !== null);
    if (clean.length > 0) return clean;
  }
  return DEFAULT_DISCOUNT_PRESETS;
}

export async function saveDiscountPresets(presets: DiscountPresetItem[]): Promise<DiscountPresetItem[]> {
  const clean = presets
    .map((p, idx) => ({
      id: p.id.trim() || `preset_${idx + 1}`,
      label: p.label.trim().slice(0, 60),
      rate: Math.max(0, Math.min(1, Number(Number(p.rate).toFixed(4)))),
    }))
    .filter((p) => p.label.length > 0);
  if (clean.length === 0) throw new Error("最少須保留一項快速折扣預設");
  await upsertAppSetting("discount_presets", { presets: clean }, 0);
  // Bidirectional sync -> erun_pos_params.discountReasons if present
  try {
    const settings = await getAppSettings();
    const rawParams = settings.erun_pos_params;
    if (rawParams && typeof rawParams === "object") {
      const syncedReasons = clean.map((p, idx) => ({
        code: idx + 1,
        labelZh: p.label,
        labelEn: p.label,
        ratePct: Number((p.rate * 100).toFixed(2)),
      }));
      await upsertAppSetting("erun_pos_params", { ...rawParams, discountReasons: syncedReasons }, 0);
    }
  } catch {
    // non-fatal sync
  }
  return clean;
}
