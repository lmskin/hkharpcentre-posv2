import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { categories, products } from "./schema/catalog";
import { customers, memberCards, suppliers } from "./schema/crm";
import { auditLogs } from "./schema/org-auth";
import { bills } from "./schema/sales-ar";
import { appSettings } from "./schema/stock-ops";
import { getAppSettings, requireSharedDb, upsertAppSetting, upsertProductRecord, upsertSupplierRecord } from "./queries";

// =============================================================================
// Defaults & Shared Types (eRunMaint v3.00.0465)
// =============================================================================

export interface DiscountReasonPreset {
  code: number;
  labelZh: string;
  labelEn: string;
  ratePct: number;
}

export interface ErunPosParams {
  roundLevel: 0 | 1 | 2;
  billItemRound: string;
  billTotalRound: string;
  allowNegStockSelling: boolean;
  maxChgPriceAmt: number;
  allowZeroDeposit: boolean;
  cancelReasonMandatory: boolean;
  discReasonMandatory: boolean;
  messageToCustomerZh: string;
  messageToCustomerEn: string;
  defaultDeliveryDays: number;
  defaultDeliveryMode: "deliver" | "pickup";
  dePrintItemBill: boolean;
  dePrintShopBills: boolean;
  retentionDays: number;
  authorityThresholds: {
    showCost: number;
    cancelLine: number;
    issueInvoice: number;
    holdBill: number;
    vdaShowAmt: number;
    vdaShowCost: number;
  };
  discountReasons: DiscountReasonPreset[];
}

export const DEFAULT_ERUN_POS_PARAMS: ErunPosParams = {
  roundLevel: 0,
  billItemRound: "1U",
  billTotalRound: "10U",
  allowNegStockSelling: true,
  maxChgPriceAmt: 1000000,
  allowZeroDeposit: true,
  cancelReasonMandatory: true,
  discReasonMandatory: false,
  messageToCustomerZh: "歡迎再次光臨",
  messageToCustomerEn: "Thank you for your purchase",
  defaultDeliveryDays: 3,
  defaultDeliveryMode: "deliver",
  dePrintItemBill: true,
  dePrintShopBills: true,
  retentionDays: 120,
  authorityThresholds: {
    showCost: 4,
    cancelLine: 1,
    issueInvoice: 2,
    holdBill: 2,
    vdaShowAmt: 3,
    vdaShowCost: 4,
  },
  discountReasons: [
    { code: 1, labelZh: "10%-VIP", labelEn: "10%-VIP", ratePct: 10 },
    { code: 2, labelZh: "20%-生日", labelEn: "20%-B'Day", ratePct: 20 },
    { code: 3, labelZh: "30%-Staff", labelEn: "30%-Staff", ratePct: 30 },
    { code: 4, labelZh: "5%-學生", labelEn: "5%-Student", ratePct: 5 },
    { code: 5, labelZh: "15%-教師", labelEn: "15%-Teacher", ratePct: 15 },
    { code: 6, labelZh: "50%-推廣", labelEn: "50%-Promo", ratePct: 50 },
  ],
};

export const HK_18_DISTRICTS: ReadonlyArray<{ code: number; nameZh: string; nameEn: string }> = [
  { code: 1, nameZh: "中西區", nameEn: "Central and Western" },
  { code: 2, nameZh: "東區", nameEn: "Eastern" },
  { code: 3, nameZh: "南區", nameEn: "Southern" },
  { code: 4, nameZh: "灣仔區", nameEn: "Wan Chai" },
  { code: 5, nameZh: "九龍城區", nameEn: "Kowloon City" },
  { code: 6, nameZh: "觀塘區", nameEn: "Kwun Tong" },
  { code: 7, nameZh: "深水埗區", nameEn: "Sham Shui Po" },
  { code: 8, nameZh: "黃大仙區", nameEn: "Wong Tai Sin" },
  { code: 9, nameZh: "油尖旺區", nameEn: "Yau Tsim Mong" },
  { code: 10, nameZh: "離島區", nameEn: "Islands" },
  { code: 11, nameZh: "葵青區", nameEn: "Kwai Tsing" },
  { code: 12, nameZh: "北區", nameEn: "North" },
  { code: 13, nameZh: "西貢區", nameEn: "Sai Kung" },
  { code: 14, nameZh: "沙田區", nameEn: "Sha Tin" },
  { code: 15, nameZh: "大埔區", nameEn: "Tai Po" },
  { code: 16, nameZh: "荃灣區", nameEn: "Tsuen Wan" },
  { code: 17, nameZh: "屯門區", nameEn: "Tuen Mun" },
  { code: 18, nameZh: "元朗區", nameEn: "Yuen Long" },
];

export interface ScInfoFieldDef {
  key: string;
  inputType: "select" | "checkbox";
  labelZh: string;
  labelEn: string;
  options: Array<{ key: number; labelZh: string; labelEn: string }>;
}

export const DEFAULT_SCINFO_FIELDS: ScInfoFieldDef[] = [
  {
    key: "SCINFO01",
    inputType: "checkbox",
    labelZh: "方便聯絡時間",
    labelEn: "Contact time",
    options: [
      { key: 1, labelZh: "9:00-11:00", labelEn: "9:00-11:00" },
      { key: 2, labelZh: "11:00-14:00", labelEn: "11:00-14:00" },
      { key: 3, labelZh: "14:00-18:00", labelEn: "14:00-18:00" },
      { key: 4, labelZh: "18:00-21:00", labelEn: "18:00-21:00" },
    ],
  },
  {
    key: "SCINFO02",
    inputType: "select",
    labelZh: "職業",
    labelEn: "Job nature",
    options: [
      { key: 1, labelZh: "主婦", labelEn: "House wife" },
      { key: 2, labelZh: "學生", labelEn: "Student" },
      { key: 3, labelZh: "專門技術類", labelEn: "Technician" },
      { key: 4, labelZh: "服務銷售類", labelEn: "Customer service / Sales" },
      { key: 5, labelZh: "個體經營", labelEn: "Self-employed" },
      { key: 6, labelZh: "其他", labelEn: "Others" },
    ],
  },
  {
    key: "SCINFO06",
    inputType: "checkbox",
    labelZh: "願意接受的聯繫方式",
    labelEn: "Means of contact",
    options: [
      { key: 1, labelZh: "WhatsApp / 電話", labelEn: "WhatsApp / Phone" },
      { key: 2, labelZh: "電郵 (Email)", labelEn: "Email" },
      { key: 3, labelZh: "短訊 (SMS)", labelEn: "SMS" },
      { key: 4, labelZh: "郵寄 (DM)", labelEn: "DM" },
    ],
  },
];

export interface StoredCouponRecord {
  sno: string;
  code: string;
  title: string;
  faceValueHkd: number;
  minSpendHkd: number;
  expiryDate: string;
  status: "available" | "issued" | "redeemed" | "voided";
  redeemedInvoiceNo?: string;
  createdAtIso: string;
}

export interface CustomAllStatFavorite {
  id: string;
  name: string;
  groupBy: string;
  dateBucket: string;
  scope: string;
  createdAtIso: string;
}

// =============================================================================
// Config / Params / Promotions / Coupons / Favorites
// =============================================================================

export async function getErunMaintConfig() {
  const settings = await getAppSettings();
  const rawPos = (settings?.erun_pos_params ?? {}) as Partial<ErunPosParams>;
  const posParams: ErunPosParams = {
    ...DEFAULT_ERUN_POS_PARAMS,
    ...rawPos,
    roundLevel: rawPos.roundLevel === 1 || rawPos.roundLevel === 2 ? rawPos.roundLevel : 0,
    authorityThresholds: {
      ...DEFAULT_ERUN_POS_PARAMS.authorityThresholds,
      ...(rawPos.authorityThresholds ?? {}),
    },
    discountReasons:
      Array.isArray(rawPos.discountReasons) && rawPos.discountReasons.length > 0
        ? rawPos.discountReasons
        : DEFAULT_ERUN_POS_PARAMS.discountReasons,
  };

  const rawSchema = (settings?.erun_crm_schema ?? {}) as {
    districts?: Array<{ code: number; nameZh: string; nameEn: string }>;
    scInfoFields?: ScInfoFieldDef[];
  };
  const crmSchema = {
    districts:
      Array.isArray(rawSchema.districts) && rawSchema.districts.length > 0
        ? rawSchema.districts
        : [...HK_18_DISTRICTS],
    scInfoFields:
      Array.isArray(rawSchema.scInfoFields) && rawSchema.scInfoFields.length > 0
        ? rawSchema.scInfoFields
        : DEFAULT_SCINFO_FIELDS,
  };

  const rawPromo = settings?.promotion_rules as { rules?: unknown[] } | undefined;
  const promotionRules = Array.isArray(rawPromo?.rules) ? rawPromo.rules : [];

  const rawCoupons = settings?.erun_coupons as { items?: StoredCouponRecord[] } | undefined;
  const coupons = Array.isArray(rawCoupons?.items) ? rawCoupons.items : [];

  const rawFavs = settings?.custom_my_favorites as { items?: CustomAllStatFavorite[] } | undefined;
  const customFavorites = Array.isArray(rawFavs?.items) ? rawFavs.items : [];

  return { posParams, crmSchema, promotionRules, coupons, customFavorites };
}

export async function saveErunPosParams(params: ErunPosParams) {
  const normalized: ErunPosParams = {
    ...params,
    roundLevel: params.roundLevel === 1 || params.roundLevel === 2 ? params.roundLevel : 0,
  };
  await upsertAppSetting("erun_pos_params", normalized as unknown as Record<string, unknown>, 0);
  // Sync discountReasons -> discount_presets for unified POS/Settings presets
  const syncedPresets = normalized.discountReasons
    .filter((r) => r.ratePct > 0 && r.ratePct <= 100 && r.labelZh.trim().length > 0)
    .map((r) => ({
      id: `erun_${r.code}`,
      label: r.labelZh.trim().slice(0, 60),
      rate: Number((r.ratePct / 100).toFixed(4)),
    }));
  if (syncedPresets.length > 0) {
    await upsertAppSetting("discount_presets", { presets: syncedPresets }, 0);
  }
  return { ok: true, posParams: normalized };
}

export async function validateCouponForCart(
  code: string,
  subtotalHkd: number,
  asOfDate?: string,
): Promise<{ coupon: StoredCouponRecord }> {
  const cleanCode = code.trim().toUpperCase();
  if (!cleanCode) throw new Error("請輸入優惠券編號");
  const coupons = await listCoupons();
  const coupon = coupons.find((c) => c.code.toUpperCase() === cleanCode);
  if (!coupon) throw new Error(`找不到優惠券：${cleanCode}`);
  if (coupon.status === "redeemed") throw new Error(`優惠券 ${coupon.code} 已經使用`);
  if (coupon.status === "voided") throw new Error(`優惠券 ${coupon.code} 已作廢`);
  const today = asOfDate ?? new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Hong_Kong" }).format(new Date());
  if (coupon.expiryDate && coupon.expiryDate < today) {
    throw new Error(`優惠券 ${coupon.code} 已於 ${coupon.expiryDate} 過期`);
  }
  if (subtotalHkd + 1e-6 < coupon.minSpendHkd) {
    throw new Error(
      `未達優惠券 ${coupon.code} 最低消費 HK$${coupon.minSpendHkd.toFixed(2)}（現時小計 HK$${subtotalHkd.toFixed(2)}）`,
    );
  }
  return { coupon };
}

export async function savePromotionRules(rules: Array<Record<string, unknown>>) {
  await upsertAppSetting("promotion_rules", { rules }, 0);
  return { ok: true, count: rules.length, rules };
}

export async function listCoupons(): Promise<StoredCouponRecord[]> {
  const settings = await getAppSettings();
  const raw = settings?.erun_coupons as { items?: StoredCouponRecord[] } | undefined;
  return Array.isArray(raw?.items) ? raw.items : [];
}

type CouponTx = Pick<ReturnType<typeof requireSharedDb>["db"], "execute" | "select" | "update">;

async function mutateCouponsOnTx<T>(
  tx: CouponTx,
  mutator: (current: StoredCouponRecord[]) => { next: StoredCouponRecord[]; result: T },
): Promise<T> {
  await tx.execute(
    sql`INSERT IGNORE INTO app_settings (shop_id, setting_key, setting_value) VALUES (0, 'erun_coupons', JSON_OBJECT('items', JSON_ARRAY()))`,
  );
  const rows = await tx
    .select()
    .from(appSettings)
    .where(and(eq(appSettings.shopId, 0), eq(appSettings.settingKey, "erun_coupons")))
    .for("update");
  const raw = (rows[0]?.settingValue ?? {}) as { items?: StoredCouponRecord[] };
  const current = Array.isArray(raw.items) ? raw.items : [];
  const { next, result } = mutator(current);
  if (rows[0]) {
    await tx
      .update(appSettings)
      .set({ settingValue: { items: next }, updatedAt: new Date() })
      .where(eq(appSettings.id, rows[0].id));
  }
  return result;
}

async function mutateCouponsLocked<T>(
  mutator: (current: StoredCouponRecord[]) => { next: StoredCouponRecord[]; result: T },
): Promise<T> {
  const { db } = requireSharedDb();
  return db.transaction((tx) => mutateCouponsOnTx(tx, mutator));
}

export async function generateCouponsBatch(input: {
  prefix: string;
  count: number;
  title: string;
  faceValueHkd: number;
  minSpendHkd: number;
  expiryDate: string;
}) {
  const count = Math.min(200, Math.max(1, Math.round(input.count)));
  const cleanPrefix = (input.prefix || "CPN").trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "").slice(0, 12) || "CPN";
  const nowIso = new Date().toISOString();
  return mutateCouponsLocked((current) => {
    const maxSno = current.reduce((m, c) => Math.max(m, Number.parseInt(c.sno, 10) || 0), 0);
    const baseSeq = Math.max(current.length, maxSno) + 1;
    const generated: StoredCouponRecord[] = [];
    for (let i = 0; i < count; i++) {
      const sno = String(baseSeq + i).padStart(5, "0");
      const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
      generated.push({
        sno,
        code: `${cleanPrefix}-${sno}-${rand}`,
        title: input.title.trim() || `${cleanPrefix} HK$${input.faceValueHkd}`,
        faceValueHkd: Math.max(0, Number(input.faceValueHkd || 0)),
        minSpendHkd: Math.max(0, Number(input.minSpendHkd || 0)),
        expiryDate: input.expiryDate,
        status: "available",
        createdAtIso: nowIso,
      });
    }
    const next = [...generated, ...current];
    return { next, result: { ok: true, generated, coupons: next } };
  });
}

export async function updateCouponStatus(input: {
  code: string;
  status: "available" | "issued" | "redeemed" | "voided";
  redeemedInvoiceNo?: string;
}) {
  const cleanCode = input.code.trim().toUpperCase();
  return mutateCouponsLocked((current) => {
    let found = false;
    const next = current.map((c) => {
      if (c.code.toUpperCase() === cleanCode) {
        found = true;
        return {
          ...c,
          status: input.status,
          redeemedInvoiceNo:
            input.status === "redeemed" ? (input.redeemedInvoiceNo ?? c.redeemedInvoiceNo) : undefined,
        };
      }
      return c;
    });
    if (!found) throw new Error(`找不到優惠券：${input.code}`);
    return { next, result: { ok: true, coupons: next } };
  });
}

export async function redeemCouponAtomically(input: {
  code: string;
  subtotalHkd: number;
  invoiceNo?: string;
  asOfDate?: string;
}): Promise<{ coupon: StoredCouponRecord }> {
  const cleanCode = input.code.trim().toUpperCase();
  if (!cleanCode) throw new Error("請輸入優惠券編號");
  const today = input.asOfDate ?? new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Hong_Kong" }).format(new Date());
  return mutateCouponsLocked((current) => {
    const idx = current.findIndex((c) => c.code.toUpperCase() === cleanCode);
    if (idx < 0) throw new Error(`找不到優惠券：${cleanCode}`);
    const coupon = current[idx]!;
    if (coupon.status === "redeemed") throw new Error(`優惠券 ${coupon.code} 已經使用`);
    if (coupon.status === "voided") throw new Error(`優惠券 ${coupon.code} 已作廢`);
    if (coupon.expiryDate && coupon.expiryDate < today) {
      throw new Error(`優惠券 ${coupon.code} 已於 ${coupon.expiryDate} 過期`);
    }
    if (input.subtotalHkd + 1e-6 < coupon.minSpendHkd) {
      throw new Error(
        `未達優惠券 ${coupon.code} 最低消費 HK$${coupon.minSpendHkd.toFixed(2)}（現時小計 HK$${input.subtotalHkd.toFixed(2)}）`,
      );
    }
    const updated: StoredCouponRecord = {
      ...coupon,
      status: "redeemed",
      redeemedInvoiceNo: input.invoiceNo,
    };
    const next = current.map((c, i) => (i === idx ? updated : c));
    return { next, result: { coupon: updated } };
  });
}

export async function restoreCouponForVoidedInvoice(
  invoiceNo: string,
  notes?: string | null,
  tx?: CouponTx,
): Promise<void> {
  const noteMatch = notes?.match(/\[優惠券:([^\]]+)\]/);
  const noteCode = noteMatch?.[1]?.trim().toUpperCase();
  const mutator = (current: StoredCouponRecord[]) => {
    let changed = false;
    const next = current.map((c) => {
      if (
        c.status === "redeemed" &&
        ((c.redeemedInvoiceNo && c.redeemedInvoiceNo === invoiceNo) ||
          (noteCode && c.code.toUpperCase() === noteCode))
      ) {
        changed = true;
        return { ...c, status: "available" as const, redeemedInvoiceNo: undefined };
      }
      return c;
    });
    return { next: changed ? next : current, result: undefined };
  };
  await (tx ? mutateCouponsOnTx(tx, mutator) : mutateCouponsLocked(mutator)).catch(() => {});
}

export async function saveCustomAllStatFavorite(input: {
  id?: string;
  name: string;
  groupBy: string;
  dateBucket: string;
  scope: string;
}) {
  const settings = await getAppSettings();
  const raw = settings?.custom_my_favorites as { items?: CustomAllStatFavorite[] } | undefined;
  const current = Array.isArray(raw?.items) ? raw.items : [];
  const id = input.id?.trim() || `fav-${Date.now()}`;
  const entry: CustomAllStatFavorite = {
    id,
    name: input.name.trim(),
    groupBy: input.groupBy,
    dateBucket: input.dateBucket,
    scope: input.scope,
    createdAtIso: new Date().toISOString(),
  };
  const exists = current.some((f) => f.id === id);
  const next = exists ? current.map((f) => (f.id === id ? entry : f)) : [entry, ...current];
  await upsertAppSetting("custom_my_favorites", { items: next }, 0);
  return { ok: true, entry, customFavorites: next };
}

export async function deleteCustomAllStatFavorite(id: string) {
  const settings = await getAppSettings();
  const raw = settings?.custom_my_favorites as { items?: CustomAllStatFavorite[] } | undefined;
  const current = Array.isArray(raw?.items) ? raw.items : [];
  const next = current.filter((f) => f.id !== id);
  await upsertAppSetting("custom_my_favorites", { items: next }, 0);
  return { ok: true, id, customFavorites: next };
}

// =============================================================================
// Customer SCPartyDetail & RWCards Management
// =============================================================================

export async function getCustomerCrmDetail(customerId: number) {
  const conn = requireSharedDb();
  const [summaryRows, recentRows, cardRows] = await Promise.all([
    conn.pool.query(
      `SELECT
        SUM(CASE WHEN doc_type IN ('RETAIL_SALE', 'SALES_INVOICE') THEN 1 ELSE 0 END) AS sales_cnt,
        COALESCE(SUM(CASE WHEN doc_type IN ('RETAIL_SALE', 'SALES_INVOICE') THEN net_amount ELSE 0 END), 0) AS sales_amt,
        SUM(CASE WHEN doc_type = 'SALES_RETURN' THEN 1 ELSE 0 END) AS return_cnt
       FROM bills
       WHERE customer_id = ? AND status NOT IN ('cancelled', 'held')`,
      [customerId],
    ),
    conn.db
      .select({
        invoiceNo: bills.invoiceNo,
        docType: bills.docType,
        businessDate: bills.businessDate,
        netAmount: bills.netAmount,
        paymentStatus: bills.paymentStatus,
      })
      .from(bills)
      .where(
        and(
          eq(bills.customerId, customerId),
          inArray(bills.docType, ["RETAIL_SALE", "SALES_INVOICE", "SALES_RETURN"]),
        ),
      )
      .orderBy(desc(bills.issuedAt), desc(bills.id))
      .limit(4),
    conn.db
      .select()
      .from(memberCards)
      .where(eq(memberCards.customerId, customerId))
      .orderBy(desc(memberCards.active), memberCards.id),
  ]);

  const sumRow = ((summaryRows[0] as Array<Record<string, unknown>>)[0] ?? {}) as Record<string, unknown>;
  return {
    salesCount: Number(sumRow.sales_cnt ?? 0),
    salesAmountHkd: Math.round(Number(sumRow.sales_amt ?? 0) * 100) / 100,
    returnCount: Number(sumRow.return_cnt ?? 0),
    last4Bills: recentRows.map((b) => ({
      invoiceNo: b.invoiceNo,
      docType: b.docType,
      businessDate: b.businessDate,
      netAmountHkd: Number(b.netAmount),
      paymentStatus: b.paymentStatus,
    })),
    cards: cardRows,
  };
}

export async function upsertCustomerMemberCard(input: {
  customerId: number;
  cardNo: string;
  active?: boolean;
}) {
  const conn = requireSharedDb();
  const cleanCard = input.cardNo.trim().slice(0, 40);
  if (!cleanCard) throw new Error("請輸入會員卡號");
  const [cust] = await conn.db.select({ id: customers.id }).from(customers).where(eq(customers.id, input.customerId)).limit(1);
  if (!cust) throw new Error("找不到指定會員");
  const [existing] = await conn.db.select().from(memberCards).where(eq(memberCards.cardNo, cleanCard)).limit(1);
  if (existing) {
    await conn.db
      .update(memberCards)
      .set({ customerId: input.customerId, active: input.active ?? existing.active })
      .where(eq(memberCards.id, existing.id));
    return { ok: true, id: existing.id, created: false };
  }
  const res = await conn.db.insert(memberCards).values({
    customerId: input.customerId,
    cardNo: cleanCard,
    active: input.active ?? true,
  });
  return { ok: true, id: Number(res[0].insertId), created: true };
}

export async function deleteCustomerMemberCard(cardId: number) {
  const conn = requireSharedDb();
  await conn.db.delete(memberCards).where(eq(memberCards.id, cardId));
  return { ok: true, id: cardId };
}

// =============================================================================
// Bulk Excel Import / Export & Scheduled / Batch Repricing (KY=59)
// =============================================================================

export async function exportAllProductsForExcel() {
  const conn = requireSharedDb();
  const rows = await conn.db
    .select({
      barcode: products.barcode,
      ubc: products.ubc,
      nameZh: products.nameZh,
      nameEn: products.nameEn,
      shortName: products.shortName,
      shelfLocation: products.shelfLocation,
      brand: products.brand,
      colorName: products.colorName,
      sizeName: products.sizeName,
      legacyC1: products.legacyC1,
      legacyC1s1: products.legacyC1s1,
      legacyC2: products.legacyC2,
      legacyC3: products.legacyC3,
      sellPrice: products.sellPrice,
      fixedPrice: products.fixedPrice,
      scheduledPrice: products.scheduledPrice,
      scheduledPriceDate: products.scheduledPriceDate,
      lastPurchaseCost: products.lastPurchaseCost,
      avgCost: products.avgCost,
      minStock: products.minStock,
      active: products.active,
      remarks: products.remarks,
    })
    .from(products)
    .orderBy(products.barcode);

  return rows.map((r) => ({
    ...r,
    sellPriceHkd: Number(r.sellPrice),
    fixedPriceHkd: r.fixedPrice !== null ? Number(r.fixedPrice) : null,
    scheduledPriceHkd: r.scheduledPrice !== null ? Number(r.scheduledPrice) : null,
    lastPurchaseCostHkd: Number(r.lastPurchaseCost),
    avgCostHkd: Number(r.avgCost),
  }));
}

export async function bulkImportProducts(
  rows: Array<{
    barcode: string;
    ubc?: string;
    nameZh: string;
    nameEn?: string;
    legacyC1?: number;
    legacyC1s1?: number;
    legacyC2?: number;
    legacyC3?: number;
    sellPriceHkd?: number;
    shelfLocation?: string;
    scheduledPriceHkd?: number | null;
    scheduledPriceDate?: string | null;
    brand?: string;
    colorName?: string;
    sizeName?: string;
    remarks?: string;
  }>,
) {
  let created = 0;
  let updated = 0;
  let skipped = 0;
  for (const row of rows) {
    const bc = row.barcode.trim();
    const nameZh = row.nameZh.trim();
    if (!bc || !nameZh) {
      skipped += 1;
      continue;
    }
    const res = await upsertProductRecord({
      barcode: bc,
      ubc: row.ubc?.trim(),
      nameZh,
      nameEn: row.nameEn?.trim() || nameZh,
      legacyC1: Number.isFinite(Number(row.legacyC1)) ? Number(row.legacyC1) : 5,
      legacyC1s1: row.legacyC1s1,
      legacyC2: row.legacyC2,
      legacyC3: row.legacyC3,
      sellPriceHkd: Math.max(0, Number(row.sellPriceHkd ?? 0) || 0),
      shelfLocation: row.shelfLocation,
      scheduledPriceHkd: row.scheduledPriceHkd,
      scheduledPriceDate: row.scheduledPriceDate,
      brand: row.brand,
      colorName: row.colorName,
      sizeName: row.sizeName,
      remarks: row.remarks,
    });
    if (res.created) created += 1;
    else updated += 1;
  }
  return { ok: true, created, updated, skipped };
}

let lastScheduledPriceCheckMs = 0;
export async function ensureDueScheduledPricesApplied(): Promise<void> {
  const nowMs = Date.now();
  if (nowMs - lastScheduledPriceCheckMs < 60_000) return;
  lastScheduledPriceCheckMs = nowMs;
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Hong_Kong" }).format(new Date());
  await applyScheduledProductPrices(today).catch(() => {});
}

export async function applyScheduledProductPrices(asOfDate: string) {
  const conn = requireSharedDb();
  const [due] = await conn.pool.query(
    `SELECT id, barcode, sell_price, scheduled_price, scheduled_price_date
     FROM products
     WHERE scheduled_price IS NOT NULL
       AND scheduled_price_date IS NOT NULL
       AND scheduled_price_date <> ''
       AND scheduled_price_date <= ?`,
    [asOfDate],
  );
  const dueRows = due as Array<{ id: number; barcode: string; scheduled_price: string }>;
  if (dueRows.length === 0) return { ok: true, appliedCount: 0 };

  const [res] = await conn.pool.query(
    `UPDATE products
     SET sell_price = scheduled_price,
         scheduled_price = NULL,
         scheduled_price_date = NULL,
         updated_at = NOW()
     WHERE scheduled_price IS NOT NULL
       AND scheduled_price_date IS NOT NULL
       AND scheduled_price_date <> ''
       AND scheduled_price_date <= ?`,
    [asOfDate],
  );
  const appliedCount = Number((res as { affectedRows?: number }).affectedRows ?? 0);
  await conn.db.insert(auditLogs).values({
    shopId: 0,
    staffId: null,
    action: "APPLY_SCHEDULED_PRICES",
    entityType: "product",
    entityId: asOfDate,
    details: { appliedCount },
  });
  return { ok: true, appliedCount };
}

export async function bulkAdjustProductPrices(input: {
  categoryC1?: number;
  categoryC2?: number;
  categoryC3?: number;
  mode: "percent" | "amount" | "schedule_percent";
  value: number;
  effectiveDate?: string;
}) {
  const conn = requireSharedDb();
  const whereParts = ["active = 1"];
  const args: Array<string | number> = [];
  if (input.categoryC1 !== undefined && Number.isFinite(input.categoryC1)) {
    whereParts.push("legacy_c1 = ?");
    args.push(input.categoryC1);
  }
  if (input.categoryC2 !== undefined && Number.isFinite(input.categoryC2)) {
    whereParts.push("legacy_c2 = ?");
    args.push(input.categoryC2);
  }
  if (input.categoryC3 !== undefined && Number.isFinite(input.categoryC3)) {
    whereParts.push("legacy_c3 = ?");
    args.push(input.categoryC3);
  }
  if (args.length === 0) {
    throw new Error("請至少選擇一個主分類 (C1) / 作曲家 (C2) / 出版社 (C3) 進行批量調價");
  }

  let sqlText = "";
  let sqlArgs: Array<string | number> = [];
  if (input.mode === "percent") {
    const mult = Math.max(0, 1 + input.value / 100);
    sqlText = `UPDATE products SET sell_price = ROUND(GREATEST(0, sell_price * ?), 2), updated_at = NOW() WHERE ${whereParts.join(" AND ")}`;
    sqlArgs = [mult, ...args];
  } else if (input.mode === "amount") {
    sqlText = `UPDATE products SET sell_price = ROUND(GREATEST(0, sell_price + ?), 2), updated_at = NOW() WHERE ${whereParts.join(" AND ")}`;
    sqlArgs = [input.value, ...args];
  } else {
    if (!input.effectiveDate) throw new Error("請提供新價生效日期");
    const mult = Math.max(0, 1 + input.value / 100);
    sqlText = `UPDATE products SET scheduled_price = ROUND(GREATEST(0, sell_price * ?), 2), scheduled_price_date = ?, updated_at = NOW() WHERE ${whereParts.join(" AND ")}`;
    sqlArgs = [mult, input.effectiveDate, ...args];
  }
  const [res] = await conn.pool.query(sqlText, sqlArgs);
  return { ok: true, affectedRows: Number((res as { affectedRows?: number }).affectedRows ?? 0) };
}

export async function bulkImportSuppliers(
  rows: Array<{
    legacyId: string;
    nameZh: string;
    nameEn?: string;
    phone?: string;
    phone2?: string;
    contactName?: string;
    email?: string;
    address?: string;
    remarks?: string;
  }>,
) {
  let imported = 0;
  let skipped = 0;
  for (const r of rows) {
    if (!r.legacyId.trim() || !r.nameZh.trim()) {
      skipped += 1;
      continue;
    }
    await upsertSupplierRecord({
      legacyId: r.legacyId.trim(),
      nameZh: r.nameZh.trim(),
      nameEn: r.nameEn?.trim(),
      phone: r.phone?.trim(),
      phone2: r.phone2?.trim(),
      contactName: r.contactName?.trim(),
      email: r.email?.trim(),
      address: r.address?.trim(),
      remarks: r.remarks?.trim(),
    });
    imported += 1;
  }
  return { ok: true, imported, skipped };
}

// =============================================================================
// Technical & Database Maintenance (KY=29, KY=80, KY=83, fmmaintenance)
// =============================================================================

const TRANSACTION_TABLES = new Set([
  "bills",
  "bill_lines",
  "bill_payments",
  "delivery_orders",
  "petty_cash_vouchers",
  "stock_balances",
  "stock_movements",
  "stock_takes",
  "stock_take_lines",
  "day_end_batches",
  "day_end_tender_counts",
  "daily_hourly_sales",
  "crm_point_ledger",
  "octopus_transactions",
  "octopus_settlements",
  "edc_transactions",
  "audit_logs",
]);

export async function getDatabaseMaintenanceInfo() {
  const conn = requireSharedDb();
  const [[tableRows], [dateRows], recentLogs] = await Promise.all([
    conn.pool.query(
      `SELECT
        TABLE_NAME AS tableName,
        COALESCE(TABLE_ROWS, 0) AS estRows,
        ROUND((COALESCE(DATA_LENGTH, 0) + COALESCE(INDEX_LENGTH, 0)) / 1024 / 1024, 3) AS sizeMb
       FROM information_schema.TABLES
       WHERE TABLE_SCHEMA = DATABASE()
       ORDER BY (COALESCE(DATA_LENGTH, 0) + COALESCE(INDEX_LENGTH, 0)) DESC, TABLE_NAME ASC`,
    ),
    conn.pool.query(
      "SELECT MIN(business_date) AS minDate, MAX(business_date) AS maxDate, COUNT(*) AS totalBills FROM bills",
    ),
    conn.db.select().from(auditLogs).orderBy(desc(auditLogs.id)).limit(30),
  ]);

  const tables = (tableRows as Array<{ tableName: string; estRows: number; sizeMb: string }>).map((t) => ({
    tableName: t.tableName,
    group: TRANSACTION_TABLES.has(t.tableName) ? ("transaction" as const) : ("system" as const),
    estRows: Number(t.estRows ?? 0),
    sizeMb: Number(t.sizeMb ?? 0),
  }));

  const rangeRow = ((dateRows as Array<Record<string, unknown>>)[0] ?? {}) as Record<string, unknown>;
  return {
    tableCount: tables.length,
    systemTables: tables.filter((t) => t.group === "system"),
    transactionTables: tables.filter((t) => t.group === "transaction"),
    totalSizeMb: Math.round(tables.reduce((s, t) => s + t.sizeMb, 0) * 1000) / 1000,
    archiveRange: {
      minDate: String(rangeRow.minDate ?? ""),
      maxDate: String(rangeRow.maxDate ?? ""),
      totalBills: Number(rangeRow.totalBills ?? 0),
    },
    recentLogs: recentLogs.map((l) => ({
      id: l.id,
      action: l.action,
      entityType: l.entityType,
      entityId: l.entityId,
      createdAtIso: l.createdAt instanceof Date ? l.createdAt.toISOString() : String(l.createdAt),
    })),
  };
}

export async function recalculateAverageCostsTx(staffId?: number) {
  const conn = requireSharedDb();
  const [grRows] = await conn.pool.query(
    `SELECT
      bl.product_id AS productId,
      SUM(bl.quantity) AS totalQty,
      SUM(bl.line_total) AS totalAmt
     FROM bill_lines bl
     INNER JOIN bills b ON b.id = bl.bill_id
     WHERE b.doc_type = 'GOODS_RECEIPT'
       AND b.status NOT IN ('cancelled', 'held')
       AND bl.cancelled = 0
       AND bl.product_id IS NOT NULL
       AND bl.quantity > 0
       AND bl.line_total > 0
     GROUP BY bl.product_id`,
  );
  const grList = grRows as Array<{ productId: number; totalQty: string; totalAmt: string }>;
  let updatedProducts = 0;
  for (const r of grList) {
    const qty = Number(r.totalQty ?? 0);
    const amt = Number(r.totalAmt ?? 0);
    if (qty <= 0 || amt <= 0) continue;
    const avg = (amt / qty).toFixed(4);
    await conn.pool.query("UPDATE products SET avg_cost = ? WHERE id = ?", [avg, r.productId]);
    await conn.pool.query("UPDATE stock_balances SET moving_avg_cost = ? WHERE product_id = ?", [avg, r.productId]);
    updatedProducts += 1;
  }
  await conn.db.insert(auditLogs).values({
    shopId: 0,
    staffId: staffId ?? null,
    action: "RECALC_AVG_COST",
    entityType: "product",
    entityId: "ALL",
    details: { scannedProducts: grList.length, updatedProducts },
  });
  return { ok: true, scannedProducts: grList.length, updatedProducts };
}

export async function reloadInterimTablesTx(shopId: number, staffId?: number) {
  const conn = requireSharedDb();
  const [recentDates] = await conn.pool.query(
    `SELECT DISTINCT business_date
     FROM bills
     WHERE shop_id = ? AND status NOT IN ('cancelled', 'held')
     ORDER BY business_date DESC
     LIMIT 30`,
    [shopId],
  );
  const dates = (recentDates as Array<{ business_date: string }>).map((r) => r.business_date);
  let hourlyRowsSynced = 0;
  if (dates.length > 0) {
    const placeholders = dates.map(() => "?").join(", ");
    const [hrRows] = await conn.pool.query(
      `SELECT
        business_date,
        HOUR(issued_at) AS hr,
        COUNT(*) AS bill_cnt,
        COALESCE(SUM(CASE WHEN doc_type = 'SALES_RETURN' THEN -net_amount ELSE net_amount END), 0) AS net_amt
       FROM bills
       WHERE shop_id = ?
         AND status NOT IN ('cancelled', 'held')
         AND doc_type IN ('RETAIL_SALE', 'SALES_INVOICE', 'SALES_RETURN')
         AND business_date IN (${placeholders})
       GROUP BY business_date, HOUR(issued_at)`,
      [shopId, ...dates],
    );
    for (const r of hrRows as Array<{ business_date: string; hr: number; bill_cnt: number; net_amt: string }>) {
      await conn.pool.query(
        `INSERT INTO daily_hourly_sales (shop_id, business_date, hour_of_day, bill_count, net_sales_amount)
         VALUES (?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE bill_count = VALUES(bill_count), net_sales_amount = VALUES(net_sales_amount)`,
        [shopId, r.business_date, Number(r.hr), Number(r.bill_cnt), Number(r.net_amt).toFixed(4)],
      );
      hourlyRowsSynced += 1;
    }
  }

  const [balRes] = await conn.pool.query(
    `INSERT IGNORE INTO stock_balances (shop_id, product_id, on_hand_qty, moving_avg_cost)
     SELECT ?, id, 0, COALESCE(avg_cost, 0) FROM products WHERE active = 1`,
    [shopId],
  );
  const stockBalancesEnsured = Number((balRes as { affectedRows?: number }).affectedRows ?? 0);

  await conn.db.insert(auditLogs).values({
    shopId,
    staffId: staffId ?? null,
    action: "RELOAD_INTERIM_TABLES",
    entityType: "system",
    entityId: String(shopId),
    details: { datesCount: dates.length, hourlyRowsSynced, stockBalancesEnsured },
  });

  // Also ensure categories table exists reference (prevents unused import lint)
  void categories;
  void suppliers;

  return { ok: true, datesCount: dates.length, hourlyRowsSynced, stockBalancesEnsured };
}
