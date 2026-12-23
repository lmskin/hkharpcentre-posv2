import { and, desc, eq, inArray, like, ne, or, sql } from "drizzle-orm";
import { hashSecret } from "./auth";
import { products, secondaryCategories, units } from "./schema/catalog";
import { crmPointLedger, crmRules, customerGrades, customers } from "./schema/crm";
import { auditLogs, rolePermissions, shops, staff, staffRoles, terminals } from "./schema/org-auth";
import { payMethods } from "./schema/payments";
import { bills, deliveryOrders } from "./schema/sales-ar";
import { stockBalances } from "./schema/stock-ops";
import { getAppSettings, requireSharedDb, upsertAppSetting } from "./queries";

// =============================================================================
// 1. Permission Catalog (BOSMaint 12001 權限 & 12005 交易權限)
// =============================================================================

export interface PermissionDef {
  key: string;
  group: "feature" | "transaction";
  labelZh: string;
  labelEn: string;
  defaultMinLevel: number;
}

export const BOS_PERMISSION_CATALOG: PermissionDef[] = [
  { key: "POS_SELL", group: "feature", labelZh: "收銀銷售", labelEn: "POS Sell", defaultMinLevel: 1 },
  { key: "ISSUE_INVOICE", group: "feature", labelZh: "開立發票", labelEn: "Issue Invoice", defaultMinLevel: 1 },
  { key: "SETTLE_AR", group: "feature", labelZh: "應收結算", labelEn: "Settle AR", defaultMinLevel: 1 },
  { key: "PRICE_OVERRIDE", group: "feature", labelZh: "改價 / 折扣", labelEn: "Price Override", defaultMinLevel: 1 },
  { key: "VOID_BILL", group: "feature", labelZh: "取消 / 作廢單據", labelEn: "Void Bill", defaultMinLevel: 4 },
  { key: "STOCK_ADJUST", group: "feature", labelZh: "存貨調整 / 盤點", labelEn: "Stock Adjust", defaultMinLevel: 4 },
  { key: "VIEW_COST", group: "feature", labelZh: "查看成本與毛利", labelEn: "View Cost", defaultMinLevel: 4 },
  { key: "RUN_DAY_END", group: "feature", labelZh: "日結 / 交更", labelEn: "Run Day-End", defaultMinLevel: 4 },
  { key: "MANAGE_CATALOG", group: "feature", labelZh: "貨品 / 分類維護", labelEn: "Manage Catalog", defaultMinLevel: 4 },
  { key: "MANAGE_STAFF", group: "feature", labelZh: "職員管理", labelEn: "Manage Staff", defaultMinLevel: 5 },
  { key: "MANAGE_SETTINGS", group: "feature", labelZh: "系統設定", labelEn: "Manage Settings", defaultMinLevel: 5 },
  { key: "TXN_RETAIL_SALE", group: "transaction", labelZh: "零售銷售 (XC=99)", labelEn: "Retail Sale", defaultMinLevel: 1 },
  { key: "TXN_SALES_INVOICE", group: "transaction", labelZh: "銷售發票 (XC=22)", labelEn: "Sales Invoice", defaultMinLevel: 1 },
  { key: "TXN_SALES_RETURN", group: "transaction", labelZh: "退貨 (XC=9)", labelEn: "Sales Return", defaultMinLevel: 1 },
  { key: "TXN_GOODS_RECEIPT", group: "transaction", labelZh: "到貨 (XC=1)", labelEn: "Goods Receipt", defaultMinLevel: 1 },
  { key: "TXN_PURCHASE_RETURN", group: "transaction", labelZh: "採購退貨 (XC=4)", labelEn: "Purchase Return", defaultMinLevel: 1 },
  { key: "TXN_STOCK_TRANSFER", group: "transaction", labelZh: "調貨 / 轉出 (XC=13/14)", labelEn: "Stock Transfer", defaultMinLevel: 1 },
  { key: "TXN_WRITE_OFF", group: "transaction", labelZh: "報銷 (XC=10)", labelEn: "Write Off", defaultMinLevel: 1 },
  { key: "TXN_STOCK_ADJUSTMENT", group: "transaction", labelZh: "調整 (XC=15)", labelEn: "Stock Adjustment", defaultMinLevel: 1 },
  { key: "TXN_STOCKTAKE", group: "transaction", labelZh: "盤點 (XC=93)", labelEn: "Stocktake", defaultMinLevel: 4 },
  { key: "TXN_PETTY_PAYOUT", group: "transaction", labelZh: "門市支出 (XC=12)", labelEn: "Petty Payout", defaultMinLevel: 1 },
];

export interface BosLookupPresets {
  deliveryDistricts: string[];
  cancelReasons: string[];
  returnReasons: string[];
  disposalReasons: string[];
  adjustmentReasons: string[];
}

export const DEFAULT_BOS_LOOKUP_PRESETS: BosLookupPresets = {
  deliveryDistricts: ["香港島 (HK Island)", "九龍 (Kowloon)", "新界 (NT)", "離島 (Outlying)"],
  cancelReasons: ["客人取消", "輸入錯誤", "缺貨取消", "更改貨品"],
  returnReasons: ["貨品損壞", "更換型號", "客人退貨", "保養維修"],
  disposalReasons: ["陳列損耗", "斷弦報銷", "過期/破損", "其他原因"],
  adjustmentReasons: ["盤點差異", "內部轉用", "收貨更正", "系統調整"],
};

export interface BosWorkTemplate {
  id: string;
  name: string;
  docType: string;
  supplierLegacyId?: string;
  reference?: string;
  lines: Array<{ sku: string; nameZh: string; quantity: number; unitPriceHkd: number }>;
  updatedAtIso: string;
}

// =============================================================================
// 2. Staff Maintenance (10801 職員)
// =============================================================================

export async function listBosStaff(params?: { q?: string; includeInactive?: boolean }) {
  const conn = requireSharedDb();
  const cleanQ = params?.q?.trim();
  const filters = [];
  if (cleanQ) {
    const p = `%${cleanQ}%`;
    filters.push(or(like(staff.legacyId, p), like(staff.displayName, p), like(staff.phone, p), like(staff.cardNo, p)));
  }
  if (!params?.includeInactive) {
    filters.push(eq(staff.active, true));
  }

  const [rows, rolesList, shopsList] = await Promise.all([
    conn.db
      .select({
        id: staff.id,
        legacyId: staff.legacyId,
        displayName: staff.displayName,
        phone: staff.phone,
        cardNo: staff.cardNo,
        roleId: staff.roleId,
        roleCode: staffRoles.code,
        roleName: staffRoles.name,
        roleLevel: staffRoles.legacyAuthorityLevel,
        shopId: staff.shopId,
        shopCode: shops.code,
        shopNameZh: shops.nameZh,
        shopNameEn: shops.nameEn,
        pinHash: staff.pinHash,
        active: staff.active,
        createdAt: staff.createdAt,
      })
      .from(staff)
      .innerJoin(staffRoles, eq(staff.roleId, staffRoles.id))
      .innerJoin(shops, eq(staff.shopId, shops.id))
      .where(filters.length > 0 ? and(...filters) : undefined)
      .orderBy(staff.legacyId, staff.id),
    conn.db.select().from(staffRoles).orderBy(staffRoles.legacyAuthorityLevel),
    conn.db.select().from(shops).orderBy(shops.legacySn, shops.id),
  ]);

  return {
    items: rows.map((r) => ({
      id: r.id,
      legacyId: r.legacyId ?? String(r.id),
      displayName: r.displayName,
      phone: r.phone ?? "",
      cardNo: r.cardNo ?? "",
      roleId: r.roleId,
      roleCode: r.roleCode,
      roleName: r.roleName,
      roleLevel: r.roleLevel,
      shopId: r.shopId,
      shopCode: r.shopCode,
      shopNameZh: r.shopNameZh,
      shopNameEn: r.shopNameEn,
      hasPin: Boolean(r.pinHash),
      active: r.active,
      createdAtIso: r.createdAt instanceof Date ? r.createdAt.toISOString() : String(r.createdAt),
    })),
    roles: rolesList,
    shops: shopsList,
  };
}

export async function upsertBosStaff(input: {
  id?: number;
  legacyId: string;
  displayName: string;
  roleLevel: number;
  shopId: number;
  phone?: string;
  cardNo?: string;
  active?: boolean;
  newPassword?: string;
  newPin?: string;
}) {
  const conn = requireSharedDb();
  const cleanLegacyId = input.legacyId.trim();
  const cleanName = input.displayName.trim();
  if (!cleanLegacyId || !cleanName) {
    throw new Error("請填寫員工編號及顯示名稱");
  }

  const [role] = await conn.db
    .select()
    .from(staffRoles)
    .where(eq(staffRoles.legacyAuthorityLevel, input.roleLevel))
    .limit(1);
  if (!role) {
    throw new Error(`無效的權限級別 L${input.roleLevel}`);
  }

  const [shop] = await conn.db.select().from(shops).where(eq(shops.id, input.shopId)).limit(1);
  if (!shop) {
    throw new Error("找不到指定分店");
  }

  if (input.newPin && input.newPin.trim() !== "" && !/^\d{6}$/.test(input.newPin.trim())) {
    throw new Error("收銀 PIN 必須為 6 位數字");
  }

  const existing = input.id
    ? await conn.db.select().from(staff).where(eq(staff.id, input.id)).limit(1)
    : await conn.db.select().from(staff).where(eq(staff.legacyId, cleanLegacyId)).limit(1);

  if (existing.length > 0) {
    const cur = existing[0]!;
    if (cleanLegacyId !== cur.legacyId) {
      const [dup] = await conn.db
        .select({ id: staff.id })
        .from(staff)
        .where(and(eq(staff.legacyId, cleanLegacyId), ne(staff.id, cur.id)))
        .limit(1);
      if (dup) throw new Error(`員工編號 ${cleanLegacyId} 已被使用`);
    }

    const patch: Partial<typeof staff.$inferInsert> = {
      legacyId: cleanLegacyId,
      legacyUs: /^\d+$/.test(cleanLegacyId) ? Number(cleanLegacyId) : cur.legacyUs,
      displayName: cleanName,
      roleId: role.id,
      shopId: shop.id,
      phone: input.phone !== undefined ? input.phone.trim() : cur.phone,
      cardNo: input.cardNo !== undefined ? input.cardNo.trim() : cur.cardNo,
      active: input.active ?? cur.active,
    };
    if (input.newPassword && input.newPassword.trim() !== "") {
      patch.passwordHash = hashSecret(input.newPassword.trim());
    }
    if (input.newPin !== undefined) {
      if (input.newPin.trim() === "") {
        // leave unchanged when omitted, clear only if explicitly passed? Keep safe: update only on 6 digits
      } else {
        patch.pinHash = hashSecret(input.newPin.trim());
      }
    }

    await conn.db.update(staff).set(patch).where(eq(staff.id, cur.id));
    return { ok: true, id: cur.id, legacyId: cleanLegacyId, created: false };
  }

  const pwPlain = input.newPassword && input.newPassword.trim() !== "" ? input.newPassword.trim() : `ChangeMe!${cleanLegacyId}`;
  const pinHash = input.newPin && input.newPin.trim() !== "" ? hashSecret(input.newPin.trim()) : null;
  const res = await conn.db.insert(staff).values({
    legacyUs: /^\d+$/.test(cleanLegacyId) ? Number(cleanLegacyId) : null,
    legacyId: cleanLegacyId,
    displayName: cleanName,
    roleId: role.id,
    shopId: shop.id,
    phone: (input.phone ?? "").trim(),
    cardNo: (input.cardNo ?? "").trim(),
    passwordHash: hashSecret(pwPlain),
    pinHash,
    active: input.active ?? true,
  });

  return { ok: true, id: Number(res[0].insertId), legacyId: cleanLegacyId, created: true };
}

export async function deactivateBosStaff(id: number) {
  const conn = requireSharedDb();
  const [target] = await conn.db
    .select({
      id: staff.id,
      legacyId: staff.legacyId,
      roleLevel: staffRoles.legacyAuthorityLevel,
      active: staff.active,
    })
    .from(staff)
    .innerJoin(staffRoles, eq(staff.roleId, staffRoles.id))
    .where(eq(staff.id, id))
    .limit(1);

  if (!target) throw new Error("找不到指定職員");

  if (target.roleLevel >= 5 && target.active) {
    const [l5CntRow] = await conn.db
      .select({ cnt: sql<number>`COUNT(*)` })
      .from(staff)
      .innerJoin(staffRoles, eq(staff.roleId, staffRoles.id))
      .where(and(eq(staff.active, true), eq(staffRoles.legacyAuthorityLevel, 5)));
    if (Number(l5CntRow?.cnt ?? 0) <= 1) {
      throw new Error("不能停用最後一位啟用中的 L5 系統管理員");
    }
  }

  await conn.db.update(staff).set({ active: false }).where(eq(staff.id, id));
  return { ok: true, id, legacyId: target.legacyId };
}

// =============================================================================
// 3. Shops & Terminals (10802 店鋪)
// =============================================================================

export async function listShopsAndTerminals() {
  const conn = requireSharedDb();
  const [shopRows, terminalRows] = await Promise.all([
    conn.db.select().from(shops).orderBy(shops.legacySn, shops.id),
    conn.db.select().from(terminals).orderBy(terminals.shopId, terminals.legacyMn, terminals.id),
  ]);
  return { shops: shopRows, terminals: terminalRows };
}

export async function upsertShopRecord(input: {
  id?: number;
  legacySn: number;
  code: string;
  nameZh: string;
  nameEn: string;
  active?: boolean;
}) {
  const conn = requireSharedDb();
  const cleanCode = input.code.trim().toUpperCase().slice(0, 16);
  const cleanZh = input.nameZh.trim();
  const cleanEn = input.nameEn.trim() || cleanZh;

  if (input.id) {
    const [existing] = await conn.db.select().from(shops).where(eq(shops.id, input.id)).limit(1);
    if (!existing) throw new Error("找不到指定分店");
    await conn.db
      .update(shops)
      .set({
        legacySn: input.legacySn,
        code: cleanCode,
        nameZh: cleanZh,
        nameEn: cleanEn,
        active: input.active ?? existing.active,
      })
      .where(eq(shops.id, existing.id));
    return { ok: true, id: existing.id, created: false };
  }

  const [existingSn] = await conn.db.select().from(shops).where(eq(shops.legacySn, input.legacySn)).limit(1);
  if (existingSn) {
    await conn.db
      .update(shops)
      .set({
        code: cleanCode,
        nameZh: cleanZh,
        nameEn: cleanEn,
        active: input.active ?? existingSn.active,
      })
      .where(eq(shops.id, existingSn.id));
    return { ok: true, id: existingSn.id, created: false };
  }

  const res = await conn.db.insert(shops).values({
    legacySn: input.legacySn,
    code: cleanCode,
    nameZh: cleanZh,
    nameEn: cleanEn,
    active: input.active ?? true,
  });
  return { ok: true, id: Number(res[0].insertId), created: true };
}

export async function upsertTerminalRecord(input: {
  id?: number;
  shopId: number;
  legacyMn: number;
  name: string;
  octopusEnabled?: boolean;
  integratedPaxEdcEnabled?: boolean;
  active?: boolean;
}) {
  const conn = requireSharedDb();
  const cleanName = input.name.trim();
  if (input.id) {
    const [existing] = await conn.db.select().from(terminals).where(eq(terminals.id, input.id)).limit(1);
    if (!existing) throw new Error("找不到指定收銀機終端");
    await conn.db
      .update(terminals)
      .set({
        shopId: input.shopId,
        legacyMn: input.legacyMn,
        name: cleanName,
        octopusEnabled: input.octopusEnabled ?? existing.octopusEnabled,
        integratedPaxEdcEnabled: input.integratedPaxEdcEnabled ?? existing.integratedPaxEdcEnabled,
        active: input.active ?? existing.active,
      })
      .where(eq(terminals.id, existing.id));
    return { ok: true, id: existing.id, created: false };
  }

  const [existingScope] = await conn.db
    .select()
    .from(terminals)
    .where(and(eq(terminals.shopId, input.shopId), eq(terminals.legacyMn, input.legacyMn)))
    .limit(1);
  if (existingScope) {
    await conn.db
      .update(terminals)
      .set({
        name: cleanName,
        octopusEnabled: input.octopusEnabled ?? existingScope.octopusEnabled,
        integratedPaxEdcEnabled: input.integratedPaxEdcEnabled ?? existingScope.integratedPaxEdcEnabled,
        active: input.active ?? existingScope.active,
      })
      .where(eq(terminals.id, existingScope.id));
    return { ok: true, id: existingScope.id, created: false };
  }

  const res = await conn.db.insert(terminals).values({
    shopId: input.shopId,
    legacyMn: input.legacyMn,
    name: cleanName,
    octopusEnabled: input.octopusEnabled ?? true,
    integratedPaxEdcEnabled: input.integratedPaxEdcEnabled ?? false,
    active: input.active ?? true,
  });
  return { ok: true, id: Number(res[0].insertId), created: true };
}

// =============================================================================
// 4. Role & Transaction Permissions (12001 權限 & 12005 交易權限)
// =============================================================================

export async function listRolePermissionsMatrix() {
  const conn = requireSharedDb();
  const [rolesList, permRows] = await Promise.all([
    conn.db.select().from(staffRoles).orderBy(staffRoles.legacyAuthorityLevel),
    conn.db.select().from(rolePermissions),
  ]);

  const matrix: Record<number, Record<string, boolean>> = {};
  for (const r of rolesList) {
    matrix[r.id] = {};
    for (const def of BOS_PERMISSION_CATALOG) {
      matrix[r.id]![def.key] = r.legacyAuthorityLevel >= def.defaultMinLevel;
    }
  }
  for (const p of permRows) {
    if (!matrix[p.roleId]) matrix[p.roleId] = {};
    matrix[p.roleId]![p.permissionKey] = Boolean(p.allowed);
  }

  return {
    roles: rolesList,
    catalog: BOS_PERMISSION_CATALOG,
    matrix,
  };
}

export async function getEffectivePermissionsForLevel(roleLevel: number): Promise<Record<string, boolean>> {
  const conn = requireSharedDb();
  const effective: Record<string, boolean> = {};
  for (const def of BOS_PERMISSION_CATALOG) {
    effective[def.key] = roleLevel >= def.defaultMinLevel;
  }
  const [role] = await conn.db
    .select()
    .from(staffRoles)
    .where(eq(staffRoles.legacyAuthorityLevel, roleLevel))
    .limit(1);
  if (role) {
    const rows = await conn.db.select().from(rolePermissions).where(eq(rolePermissions.roleId, role.id));
    for (const row of rows) {
      effective[row.permissionKey] = Boolean(row.allowed);
    }
  }
  if (roleLevel >= 5) {
    effective.MANAGE_SETTINGS = true;
  }
  return effective;
}

export async function hasRolePermission(roleLevel: number, permissionKey: string): Promise<boolean> {
  if (roleLevel >= 5 && permissionKey === "MANAGE_SETTINGS") return true;
  const perms = await getEffectivePermissionsForLevel(roleLevel);
  if (permissionKey in perms) return Boolean(perms[permissionKey]);
  const def = BOS_PERMISSION_CATALOG.find((d) => d.key === permissionKey);
  return def ? roleLevel >= def.defaultMinLevel : roleLevel >= 4;
}

export async function updateRolePermissions(input: { roleId: number; permissions: Record<string, boolean> }) {
  const conn = requireSharedDb();
  const [role] = await conn.db.select().from(staffRoles).where(eq(staffRoles.id, input.roleId)).limit(1);
  if (!role) throw new Error("找不到指定角色");

  for (const [key, allowed] of Object.entries(input.permissions)) {
    const cleanKey = key.trim().slice(0, 64);
    if (!cleanKey) continue;
    const effectiveAllowed =
      role.legacyAuthorityLevel >= 5 && cleanKey === "MANAGE_SETTINGS" ? true : Boolean(allowed);
    await conn.pool.query(
      "INSERT INTO role_permissions (role_id, permission_key, allowed) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE allowed = VALUES(allowed)",
      [role.id, cleanKey, effectiveAllowed ? 1 : 0],
    );
  }
  return { ok: true, roleId: role.id };
}

// =============================================================================
// 5. Secondary Categories (Category2 作曲家 / Category3 出版社)
// =============================================================================

export async function listSecondaryCategories(kind?: "C2" | "C3") {
  const conn = requireSharedDb();
  const [rows, c2Counts, c3Counts] = await Promise.all([
    conn.db
      .select()
      .from(secondaryCategories)
      .where(kind ? eq(secondaryCategories.kind, kind) : undefined)
      .orderBy(secondaryCategories.kind, secondaryCategories.sortOrder, secondaryCategories.legacyKey),
    conn.db
      .select({ legacyKey: products.legacyC2, cnt: sql<number>`COUNT(*)` })
      .from(products)
      .groupBy(products.legacyC2),
    conn.db
      .select({ legacyKey: products.legacyC3, cnt: sql<number>`COUNT(*)` })
      .from(products)
      .groupBy(products.legacyC3),
  ]);

  const c2Map = new Map<number, number>(c2Counts.map((r) => [r.legacyKey, Number(r.cnt)]));
  const c3Map = new Map<number, number>(c3Counts.map((r) => [r.legacyKey, Number(r.cnt)]));

  return rows.map((r) => ({
    ...r,
    productCount: r.kind === "C2" ? (c2Map.get(r.legacyKey) ?? 0) : (c3Map.get(r.legacyKey) ?? 0),
  }));
}

export async function upsertSecondaryCategory(input: {
  id?: number;
  kind: "C2" | "C3";
  legacyKey?: number;
  nameZh: string;
  nameEn?: string;
  sortOrder?: number;
  active?: boolean;
}) {
  const conn = requireSharedDb();
  const cleanZh = input.nameZh.trim();
  const cleanEn = (input.nameEn ?? cleanZh).trim() || cleanZh;

  if (input.id) {
    const [existing] = await conn.db
      .select()
      .from(secondaryCategories)
      .where(eq(secondaryCategories.id, input.id))
      .limit(1);
    if (!existing) throw new Error("找不到指定另分類");
    await conn.db
      .update(secondaryCategories)
      .set({
        nameZh: cleanZh,
        nameEn: cleanEn,
        sortOrder: input.sortOrder ?? existing.sortOrder,
        active: input.active ?? existing.active,
      })
      .where(eq(secondaryCategories.id, existing.id));
    return { ok: true, id: existing.id, kind: existing.kind, legacyKey: existing.legacyKey, created: false };
  }

  let legacyKey = input.legacyKey;
  if (legacyKey === undefined) {
    const [maxRow] = await conn.db
      .select({ maxKey: sql<number>`COALESCE(MAX(${secondaryCategories.legacyKey}), 0)` })
      .from(secondaryCategories)
      .where(eq(secondaryCategories.kind, input.kind));
    legacyKey = Number(maxRow?.maxKey ?? 0) + 1;
  }

  const [existingKey] = await conn.db
    .select()
    .from(secondaryCategories)
    .where(and(eq(secondaryCategories.kind, input.kind), eq(secondaryCategories.legacyKey, legacyKey)))
    .limit(1);
  if (existingKey) {
    await conn.db
      .update(secondaryCategories)
      .set({
        nameZh: cleanZh,
        nameEn: cleanEn,
        sortOrder: input.sortOrder ?? existingKey.sortOrder,
        active: input.active ?? existingKey.active,
      })
      .where(eq(secondaryCategories.id, existingKey.id));
    return { ok: true, id: existingKey.id, kind: input.kind, legacyKey, created: false };
  }

  const res = await conn.db.insert(secondaryCategories).values({
    kind: input.kind,
    legacyKey,
    nameZh: cleanZh,
    nameEn: cleanEn,
    sortOrder: input.sortOrder ?? legacyKey,
    active: input.active ?? true,
  });
  return { ok: true, id: Number(res[0].insertId), kind: input.kind, legacyKey, created: true };
}

export async function deleteSecondaryCategory(id: number) {
  const conn = requireSharedDb();
  const [target] = await conn.db
    .select()
    .from(secondaryCategories)
    .where(eq(secondaryCategories.id, id))
    .limit(1);
  if (!target) throw new Error("找不到指定另分類");
  if (target.legacyKey === 0) throw new Error("不能刪除保留項目 NA (0)");

  if (target.kind === "C2") {
    await conn.db.update(products).set({ legacyC2: 0 }).where(eq(products.legacyC2, target.legacyKey));
  } else {
    await conn.db.update(products).set({ legacyC3: 0 }).where(eq(products.legacyC3, target.legacyKey));
  }
  await conn.db.delete(secondaryCategories).where(eq(secondaryCategories.id, target.id));
  return { ok: true, id: target.id, kind: target.kind, legacyKey: target.legacyKey };
}

// =============================================================================
// 6. Master Lookups & CRM Rules (12006 顧客設定)
// =============================================================================

export async function listBosMasterLookups() {
  const conn = requireSharedDb();
  const [unitRows, gradeRows, payMethodRows, crmRuleRows, settings] = await Promise.all([
    conn.db.select().from(units).orderBy(units.legacyUn),
    conn.db.select().from(customerGrades).orderBy(customerGrades.legacyCode),
    conn.db.select().from(payMethods).orderBy(payMethods.legacyPm, payMethods.id),
    conn.db.select().from(crmRules).orderBy(crmRules.priority, crmRules.legacyRid),
    getAppSettings(),
  ]);

  const rawPresets = (settings?.bos_lookup_presets ?? {}) as Partial<BosLookupPresets>;
  const presets: BosLookupPresets = {
    deliveryDistricts:
      Array.isArray(rawPresets.deliveryDistricts) && rawPresets.deliveryDistricts.length > 0
        ? rawPresets.deliveryDistricts.map(String)
        : DEFAULT_BOS_LOOKUP_PRESETS.deliveryDistricts,
    cancelReasons:
      Array.isArray(rawPresets.cancelReasons) && rawPresets.cancelReasons.length > 0
        ? rawPresets.cancelReasons.map(String)
        : DEFAULT_BOS_LOOKUP_PRESETS.cancelReasons,
    returnReasons:
      Array.isArray(rawPresets.returnReasons) && rawPresets.returnReasons.length > 0
        ? rawPresets.returnReasons.map(String)
        : DEFAULT_BOS_LOOKUP_PRESETS.returnReasons,
    disposalReasons:
      Array.isArray(rawPresets.disposalReasons) && rawPresets.disposalReasons.length > 0
        ? rawPresets.disposalReasons.map(String)
        : DEFAULT_BOS_LOOKUP_PRESETS.disposalReasons,
    adjustmentReasons:
      Array.isArray(rawPresets.adjustmentReasons) && rawPresets.adjustmentReasons.length > 0
        ? rawPresets.adjustmentReasons.map(String)
        : DEFAULT_BOS_LOOKUP_PRESETS.adjustmentReasons,
  };

  return {
    units: unitRows,
    customerGrades: gradeRows.map((g) => ({
      ...g,
      defaultDiscountRate: Number(g.defaultDiscountRate),
    })),
    payMethods: payMethodRows,
    crmRules: crmRuleRows,
    presets,
  };
}

export async function upsertUnitRecord(input: {
  id?: number;
  legacyUn?: number;
  nameZh: string;
  nameEn?: string;
}) {
  const conn = requireSharedDb();
  const cleanZh = input.nameZh.trim();
  const cleanEn = (input.nameEn ?? cleanZh).trim() || cleanZh;

  if (input.id) {
    const [existing] = await conn.db.select().from(units).where(eq(units.id, input.id)).limit(1);
    if (!existing) throw new Error("找不到指定單位");
    await conn.db.update(units).set({ nameZh: cleanZh, nameEn: cleanEn }).where(eq(units.id, existing.id));
    return { ok: true, id: existing.id, legacyUn: existing.legacyUn, created: false };
  }

  let legacyUn = input.legacyUn;
  if (legacyUn === undefined) {
    const [maxRow] = await conn.db.select({ maxUn: sql<number>`COALESCE(MAX(${units.legacyUn}), 0)` }).from(units);
    legacyUn = Number(maxRow?.maxUn ?? 0) + 1;
  }
  const [existingUn] = await conn.db.select().from(units).where(eq(units.legacyUn, legacyUn)).limit(1);
  if (existingUn) {
    await conn.db.update(units).set({ nameZh: cleanZh, nameEn: cleanEn }).where(eq(units.id, existingUn.id));
    return { ok: true, id: existingUn.id, legacyUn, created: false };
  }
  const res = await conn.db.insert(units).values({ legacyUn, nameZh: cleanZh, nameEn: cleanEn });
  return { ok: true, id: Number(res[0].insertId), legacyUn, created: true };
}

export async function deleteUnitRecord(id: number) {
  const conn = requireSharedDb();
  const [target] = await conn.db.select().from(units).where(eq(units.id, id)).limit(1);
  if (!target) throw new Error("找不到指定單位");
  if (target.legacyUn === 0) throw new Error("不能刪除保留單位 (0)");
  const [cntRow] = await conn.db
    .select({ cnt: sql<number>`COUNT(*)` })
    .from(products)
    .where(eq(products.unitId, target.id));
  if (Number(cntRow?.cnt ?? 0) > 0) {
    throw new Error(`仍有 ${cntRow!.cnt} 件貨品使用此單位，請先更改貨品單位`);
  }
  await conn.db.delete(units).where(eq(units.id, target.id));
  return { ok: true, id: target.id };
}

export async function upsertCustomerGradeRecord(input: {
  id?: number;
  legacyCode?: number;
  nameZh: string;
  nameEn?: string;
  defaultDiscountRate?: number;
}) {
  const conn = requireSharedDb();
  const cleanZh = input.nameZh.trim();
  const cleanEn = (input.nameEn ?? cleanZh).trim() || cleanZh;
  const discStr = Math.max(0, Math.min(1, Number(input.defaultDiscountRate ?? 0))).toFixed(4);

  if (input.id) {
    const [existing] = await conn.db.select().from(customerGrades).where(eq(customerGrades.id, input.id)).limit(1);
    if (!existing) throw new Error("找不到指定會員等級");
    await conn.db
      .update(customerGrades)
      .set({ nameZh: cleanZh, nameEn: cleanEn, defaultDiscountRate: discStr })
      .where(eq(customerGrades.id, existing.id));
    return { ok: true, id: existing.id, legacyCode: existing.legacyCode, created: false };
  }

  let legacyCode = input.legacyCode;
  if (legacyCode === undefined) {
    const [maxRow] = await conn.db
      .select({ maxCode: sql<number>`COALESCE(MAX(${customerGrades.legacyCode}), 0)` })
      .from(customerGrades);
    legacyCode = Number(maxRow?.maxCode ?? 0) + 1;
  }
  const [existingCode] = await conn.db
    .select()
    .from(customerGrades)
    .where(eq(customerGrades.legacyCode, legacyCode))
    .limit(1);
  if (existingCode) {
    await conn.db
      .update(customerGrades)
      .set({ nameZh: cleanZh, nameEn: cleanEn, defaultDiscountRate: discStr })
      .where(eq(customerGrades.id, existingCode.id));
    return { ok: true, id: existingCode.id, legacyCode, created: false };
  }
  const res = await conn.db.insert(customerGrades).values({
    legacyCode,
    nameZh: cleanZh,
    nameEn: cleanEn,
    defaultDiscountRate: discStr,
  });
  return { ok: true, id: Number(res[0].insertId), legacyCode, created: true };
}

export async function deleteCustomerGradeRecord(id: number) {
  const conn = requireSharedDb();
  const [target] = await conn.db.select().from(customerGrades).where(eq(customerGrades.id, id)).limit(1);
  if (!target) throw new Error("找不到指定會員等級");
  const [cntRow] = await conn.db
    .select({ cnt: sql<number>`COUNT(*)` })
    .from(customers)
    .where(eq(customers.gradeId, target.id));
  if (Number(cntRow?.cnt ?? 0) > 0) {
    throw new Error(`仍有 ${cntRow!.cnt} 位會員屬於此等級，請先轉移`);
  }
  await conn.db.delete(customerGrades).where(eq(customerGrades.id, target.id));
  return { ok: true, id: target.id };
}

export async function upsertPayMethodRecord(input: {
  id?: number;
  code: string;
  mode: string;
  nameZh: string;
  nameEn: string;
  active?: boolean;
}) {
  const conn = requireSharedDb();
  const cleanCode = input.code.trim().toUpperCase().slice(0, 24);
  const cleanZh = input.nameZh.trim();
  const cleanEn = input.nameEn.trim() || cleanZh;

  if (input.id) {
    const [existing] = await conn.db.select().from(payMethods).where(eq(payMethods.id, input.id)).limit(1);
    if (!existing) throw new Error("找不到指定付款方式");
    const isCore = existing.legacyPm !== null && existing.legacyPm >= 0 && existing.legacyPm <= 7;
    await conn.db
      .update(payMethods)
      .set({
        code: isCore ? existing.code : cleanCode,
        mode: isCore ? existing.mode : input.mode.trim() || existing.mode,
        nameZh: cleanZh,
        nameEn: cleanEn,
        active: input.active ?? existing.active,
      })
      .where(eq(payMethods.id, existing.id));
    return { ok: true, id: existing.id, created: false };
  }

  const [existingCode] = await conn.db.select().from(payMethods).where(eq(payMethods.code, cleanCode)).limit(1);
  if (existingCode) {
    await conn.db
      .update(payMethods)
      .set({
        nameZh: cleanZh,
        nameEn: cleanEn,
        active: input.active ?? existingCode.active,
      })
      .where(eq(payMethods.id, existingCode.id));
    return { ok: true, id: existingCode.id, created: false };
  }

  const res = await conn.db.insert(payMethods).values({
    legacyPm: null,
    code: cleanCode,
    mode: input.mode.trim() || "bank_transfer",
    nameZh: cleanZh,
    nameEn: cleanEn,
    active: input.active ?? true,
  });
  return { ok: true, id: Number(res[0].insertId), created: true };
}

export async function upsertCrmRuleRecord(input: {
  id?: number;
  legacyRid?: number;
  ruleName: string;
  descriptionEn: string;
  actionType: number;
  enabled: boolean;
  priority: number;
}) {
  const conn = requireSharedDb();
  if (input.id) {
    const [existing] = await conn.db.select().from(crmRules).where(eq(crmRules.id, input.id)).limit(1);
    if (!existing) throw new Error("找不到指定 CRM 規則");
    await conn.db
      .update(crmRules)
      .set({
        ruleName: input.ruleName.trim(),
        descriptionEn: input.descriptionEn.trim() || input.ruleName.trim(),
        actionType: input.actionType,
        enabled: input.enabled,
        priority: input.priority,
      })
      .where(eq(crmRules.id, existing.id));
    return { ok: true, id: existing.id, created: false };
  }

  let legacyRid = input.legacyRid;
  if (legacyRid === undefined) {
    const [maxRow] = await conn.db.select({ maxRid: sql<number>`COALESCE(MAX(${crmRules.legacyRid}), 0)` }).from(crmRules);
    legacyRid = Number(maxRow?.maxRid ?? 0) + 1;
  }
  const res = await conn.db.insert(crmRules).values({
    legacyRid,
    ruleName: input.ruleName.trim(),
    descriptionEn: input.descriptionEn.trim() || input.ruleName.trim(),
    actionType: input.actionType,
    enabled: input.enabled,
    priority: input.priority,
  });
  return { ok: true, id: Number(res[0].insertId), created: true };
}

export async function saveBosLookupPresets(presets: BosLookupPresets) {
  await upsertAppSetting(
    "bos_lookup_presets",
    {
      deliveryDistricts: presets.deliveryDistricts.map((s) => s.trim()).filter(Boolean),
      cancelReasons: presets.cancelReasons.map((s) => s.trim()).filter(Boolean),
      returnReasons: presets.returnReasons.map((s) => s.trim()).filter(Boolean),
      disposalReasons: presets.disposalReasons.map((s) => s.trim()).filter(Boolean),
      adjustmentReasons: presets.adjustmentReasons.map((s) => s.trim()).filter(Boolean),
    },
    0,
  );
  return { ok: true };
}

// =============================================================================
// 7. Manual Customer Point Adjustment (XC=54 CRM_POINT_TXN)
// =============================================================================

export async function adjustCustomerPointsTx(input: {
  customerId: number;
  deltaPoints: number;
  reason: string;
  staffId?: number;
  shopId?: number;
}) {
  const conn = requireSharedDb();
  const delta = Math.round(input.deltaPoints);
  if (!Number.isFinite(delta) || delta === 0) {
    throw new Error("積分變動數必須為非零整數");
  }
  const cleanReason = input.reason.trim() || "後台手動積分調整 (XC=54)";

  return conn.db.transaction(async (tx) => {
    const [cust] = await tx
      .select()
      .from(customers)
      .where(eq(customers.id, input.customerId))
      .limit(1);
    if (!cust) {
      throw new Error("找不到指定會員");
    }
    const newPointsBalance = Number(cust.pointsBalance) + delta;
    await tx
      .update(customers)
      .set({ pointsBalance: newPointsBalance })
      .where(eq(customers.id, cust.id));

    await tx.insert(crmPointLedger).values({
      customerId: cust.id,
      billId: null,
      ruleRid: null,
      deltaPoints: delta,
      reason: cleanReason.slice(0, 120),
    });

    await tx.insert(auditLogs).values({
      shopId: input.shopId ?? 0,
      staffId: input.staffId ?? null,
      action: "CRM_POINT_ADJUST",
      entityType: "customer",
      entityId: String(cust.legacyId),
      details: { customerId: cust.id, deltaPoints: delta, reason: cleanReason, newPointsBalance },
    });

    return { ok: true, customerId: cust.id, legacyId: cust.legacyId, newPointsBalance };
  });
}

// =============================================================================
// 8. BOS 工作 Folders & Templates (10101–10106)
// =============================================================================

const OFFICE_DOC_TYPES = [
  "GOODS_RECEIPT",
  "PURCHASE_RETURN",
  "STOCK_TRANSFER_OUT",
  "STOCK_TRANSFER_IN",
  "WRITE_OFF",
  "STOCK_ADJUSTMENT",
  "STOCKTAKE",
  "PETTY_PAYOUT",
] as const;

export async function listBosWorkFolders(params: {
  folder: "in_progress" | "outbox" | "inbox" | "complete" | "templates";
  shopId?: number;
  q?: string;
  docType?: string;
  limit?: number;
}) {
  const conn = requireSharedDb();
  const limit = Math.min(100, Math.max(1, params.limit ?? 50));
  const q = params.q?.trim();
  const pattern = q ? `%${q}%` : null;
  const shopCond = params.shopId ? eq(bills.shopId, params.shopId) : undefined;

  const [inProgCnt, outboxCnt, inboxCnt, completeCnt, settings] = await Promise.all([
    conn.db
      .select({ cnt: sql<number>`COUNT(*)` })
      .from(bills)
      .where(and(shopCond, eq(bills.status, "held"))),
    conn.db
      .select({ cnt: sql<number>`COUNT(*)` })
      .from(bills)
      .where(
        and(
          shopCond,
          ne(bills.status, "cancelled"),
          or(
            eq(bills.docType, "STOCK_TRANSFER_OUT"),
            and(
              inArray(bills.paymentStatus, ["unpaid", "partial"]),
              sql`${bills.balanceDue} > 0`,
            ),
          ),
        ),
      ),
    conn.db
      .select({ cnt: sql<number>`COUNT(*)` })
      .from(deliveryOrders)
      .innerJoin(bills, eq(deliveryOrders.billId, bills.id))
      .where(
        and(
          shopCond,
          ne(bills.status, "cancelled"),
          inArray(deliveryOrders.deliveryStatus, ["pending", "problem", "rejected"]),
        ),
      ),
    conn.db
      .select({ cnt: sql<number>`COUNT(*)` })
      .from(bills)
      .where(and(shopCond, ne(bills.status, "cancelled"), inArray(bills.docType, [...OFFICE_DOC_TYPES]))),
    getAppSettings(params.shopId ?? 0),
  ]);

  const rawTemplates = settings?.bos_txn_templates;
  const templates: BosWorkTemplate[] = Array.isArray(rawTemplates)
    ? (rawTemplates as BosWorkTemplate[])
    : Array.isArray((rawTemplates as { items?: BosWorkTemplate[] } | undefined)?.items)
      ? ((rawTemplates as { items: BosWorkTemplate[] }).items)
      : [];

  const counts = {
    inProgressCount: Number(inProgCnt[0]?.cnt ?? 0),
    outboxCount: Number(outboxCnt[0]?.cnt ?? 0),
    inboxCount: Number(inboxCnt[0]?.cnt ?? 0),
    completeCount: Number(completeCnt[0]?.cnt ?? 0),
    templateCount: templates.length,
  };

  if (params.folder === "templates") {
    const filteredTemplates = pattern
      ? templates.filter((t) =>
          `${t.name} ${t.docType} ${t.reference ?? ""}`.toLowerCase().includes(q!.toLowerCase()),
        )
      : templates;
    return { folder: params.folder, counts, rows: [], templates: filteredTemplates };
  }

  const extraFilters = [];
  if (shopCond) extraFilters.push(shopCond);
  if (params.docType) extraFilters.push(eq(bills.docType, params.docType));
  if (pattern) {
    extraFilters.push(
      or(
        like(bills.invoiceNo, pattern),
        like(bills.notes, pattern),
        like(customers.nameZh, pattern),
        like(customers.nameEn, pattern),
        like(customers.phone, pattern),
      ),
    );
  }

  let baseWhere;
  if (params.folder === "in_progress") {
    baseWhere = eq(bills.status, "held");
  } else if (params.folder === "outbox") {
    baseWhere = and(
      ne(bills.status, "cancelled"),
      or(
        eq(bills.docType, "STOCK_TRANSFER_OUT"),
        and(inArray(bills.paymentStatus, ["unpaid", "partial"]), sql`${bills.balanceDue} > 0`),
      ),
    );
  } else if (params.folder === "inbox") {
    baseWhere = and(
      ne(bills.status, "cancelled"),
      inArray(deliveryOrders.deliveryStatus, ["pending", "problem", "rejected"]),
    );
  } else {
    baseWhere = and(ne(bills.status, "cancelled"), inArray(bills.docType, [...OFFICE_DOC_TYPES]));
  }

  const rows = await conn.db
    .select({
      id: bills.id,
      invoiceNo: bills.invoiceNo,
      docType: bills.docType,
      status: bills.status,
      paymentStatus: bills.paymentStatus,
      businessDate: bills.businessDate,
      netAmount: bills.netAmount,
      balanceDue: bills.balanceDue,
      notes: bills.notes,
      customerNameZh: customers.nameZh,
      customerNameEn: customers.nameEn,
      customerPhone: customers.phone,
      staffName: staff.displayName,
      deliveryStatus: deliveryOrders.deliveryStatus,
      scheduledDate: deliveryOrders.scheduledDate,
      deliveryAddress: deliveryOrders.deliveryAddress,
      recipientPhone: deliveryOrders.recipientPhone,
    })
    .from(bills)
    .leftJoin(customers, eq(bills.customerId, customers.id))
    .leftJoin(staff, eq(bills.staffId, staff.id))
    .leftJoin(deliveryOrders, eq(deliveryOrders.billId, bills.id))
    .where(extraFilters.length > 0 ? and(baseWhere, ...extraFilters) : baseWhere)
    .orderBy(desc(bills.issuedAt), desc(bills.id))
    .limit(limit);

  return {
    folder: params.folder,
    counts,
    rows: rows.map((r) => ({
      id: r.id,
      invoiceNo: r.invoiceNo,
      docType: r.docType,
      status: r.status,
      paymentStatus: r.paymentStatus,
      businessDate: r.businessDate,
      netAmountHkd: Number(r.netAmount),
      balanceDueHkd: Number(r.balanceDue),
      notes: r.notes ?? "",
      customerName: r.customerNameZh || r.customerNameEn || "",
      customerPhone: r.recipientPhone || r.customerPhone || "",
      staffName: r.staffName ?? "",
      deliveryStatus: r.deliveryStatus ?? null,
      scheduledDate: r.scheduledDate ?? null,
      deliveryAddress: r.deliveryAddress ?? "",
    })),
    templates,
  };
}

export async function upsertBosWorkTemplate(input: Omit<BosWorkTemplate, "id" | "updatedAtIso"> & { id?: string }) {
  const settings = await getAppSettings();
  const raw = settings?.bos_txn_templates;
  const current: BosWorkTemplate[] = Array.isArray(raw)
    ? (raw as BosWorkTemplate[])
    : Array.isArray((raw as { items?: BosWorkTemplate[] } | undefined)?.items)
      ? ((raw as { items: BosWorkTemplate[] }).items)
      : [];

  const id = input.id?.trim() || `tpl-${Date.now()}`;
  const entry: BosWorkTemplate = {
    id,
    name: input.name.trim(),
    docType: input.docType,
    supplierLegacyId: input.supplierLegacyId?.trim() || "",
    reference: input.reference?.trim() || "",
    lines: input.lines.map((l) => ({
      sku: l.sku.trim(),
      nameZh: l.nameZh.trim() || l.sku.trim(),
      quantity: Math.max(0.0001, Number(l.quantity || 1)),
      unitPriceHkd: Math.max(0, Number(l.unitPriceHkd || 0)),
    })),
    updatedAtIso: new Date().toISOString(),
  };

  const idx = current.findIndex((t) => t.id === id);
  const next = idx >= 0 ? current.map((t, i) => (i === idx ? entry : t)) : [entry, ...current];
  await upsertAppSetting("bos_txn_templates", { items: next }, 0);
  return { ok: true, id, templates: next };
}

export async function deleteBosWorkTemplate(id: string) {
  const settings = await getAppSettings();
  const raw = settings?.bos_txn_templates;
  const current: BosWorkTemplate[] = Array.isArray(raw)
    ? (raw as BosWorkTemplate[])
    : Array.isArray((raw as { items?: BosWorkTemplate[] } | undefined)?.items)
      ? ((raw as { items: BosWorkTemplate[] }).items)
      : [];

  const next = current.filter((t) => t.id !== id);
  await upsertAppSetting("bos_txn_templates", { items: next }, 0);
  return { ok: true, id, templates: next };
}

// =============================================================================
// 9. Stocktake Lookup Helper (STImportExcel / STSetZero)
// =============================================================================

export async function listAllActiveStockSkusForImport(shopId: number) {
  const conn = requireSharedDb();
  const rows = await conn.db
    .select({
      productId: products.id,
      sku: products.barcode,
      ubc: products.ubc,
      nameZh: products.nameZh,
      onHandQty: stockBalances.onHandQty,
    })
    .from(products)
    .leftJoin(stockBalances, and(eq(stockBalances.productId, products.id), eq(stockBalances.shopId, shopId)))
    .orderBy(products.barcode);

  return rows.map((r) => ({
    productId: r.productId,
    sku: r.sku,
    ubc: r.ubc ?? "",
    nameZh: r.nameZh,
    onHandQty: Number(r.onHandQty ?? 0),
  }));
}
