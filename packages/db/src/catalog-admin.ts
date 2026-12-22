import { and, eq, or, sql } from "drizzle-orm";
import { categories, posMenuButtons, posMenus, products, subcategories } from "./schema/catalog";
import { customerSpecialPrices } from "./schema/crm";
import { harpInventory, harpRentals } from "./schema/harps";
import { billLines } from "./schema/sales-ar";
import { stockBalances, stockMovements } from "./schema/stock-ops";
import { requireSharedDb, resolveActiveStoreContext } from "./queries";

export interface CategoryWithDetails {
  id: number;
  legacyC1: number;
  nameZh: string;
  nameEn: string;
  sortOrder: number;
  productCount: number;
  posMenu: {
    id: number;
    code: string;
    titleZh: string;
    titleEn: string;
    sortOrder: number;
    buttonCount: number;
  } | null;
  subcategories: Array<{
    id: number;
    legacyC1: number;
    legacyC1s1: number;
    nameZh: string;
    nameEn: string;
    sortOrder: number;
    productCount: number;
  }>;
}

export async function deleteOrDeactivateProduct(input: { id?: number; barcode?: string }) {
  const conn = requireSharedDb();
  const [product] = input.id
    ? await conn.db.select().from(products).where(eq(products.id, input.id)).limit(1)
    : input.barcode
      ? await conn.db.select().from(products).where(eq(products.barcode, input.barcode.trim())).limit(1)
      : [];

  if (!product) {
    throw new Error("找不到指定貨品");
  }

  // Always detach from POS quick-pick buttons
  await conn.db.delete(posMenuButtons).where(eq(posMenuButtons.productId, product.id));

  const [refRow] = await conn.db
    .select({
      billLineCount: sql<number>`(SELECT COUNT(*) FROM ${billLines} WHERE ${billLines.productId} = ${product.id})`,
      movementCount: sql<number>`(SELECT COUNT(*) FROM ${stockMovements} WHERE ${stockMovements.productId} = ${product.id})`,
      harpInvCount: sql<number>`(SELECT COUNT(*) FROM ${harpInventory} WHERE ${harpInventory.productId} = ${product.id})`,
      harpRentCount: sql<number>`(SELECT COUNT(*) FROM ${harpRentals} WHERE ${harpRentals.productId} = ${product.id})`,
    })
    .from(products)
    .where(eq(products.id, product.id))
    .limit(1);

  const totalRefs =
    Number(refRow?.billLineCount ?? 0) +
    Number(refRow?.movementCount ?? 0) +
    Number(refRow?.harpInvCount ?? 0) +
    Number(refRow?.harpRentCount ?? 0);

  if (totalRefs > 0) {
    await conn.db
      .update(products)
      .set({ active: false, updatedAt: new Date() })
      .where(eq(products.id, product.id));
    return { ok: true, id: product.id, barcode: product.barcode, mode: "deactivated" as const };
  }

  await conn.db.delete(customerSpecialPrices).where(eq(customerSpecialPrices.productId, product.id));
  await conn.db.delete(stockBalances).where(eq(stockBalances.productId, product.id));
  await conn.db.delete(products).where(eq(products.id, product.id));
  return { ok: true, id: product.id, barcode: product.barcode, mode: "deleted" as const };
}

export async function listCategoriesWithSubcategories(): Promise<CategoryWithDetails[]> {
  const conn = requireSharedDb();
  const [cats, subcats, menus, prodC1Counts, prodSubCounts, btnCounts] = await Promise.all([
    conn.db.select().from(categories).orderBy(categories.sortOrder, categories.legacyC1),
    conn.db
      .select()
      .from(subcategories)
      .orderBy(subcategories.legacyC1, subcategories.sortOrder, subcategories.legacyC1s1),
    conn.db.select().from(posMenus).orderBy(posMenus.sortOrder, posMenus.id),
    conn.db
      .select({
        legacyC1: products.legacyC1,
        cnt: sql<number>`COUNT(*)`,
      })
      .from(products)
      .groupBy(products.legacyC1),
    conn.db
      .select({
        legacyC1: products.legacyC1,
        legacyC1s1: products.legacyC1s1,
        cnt: sql<number>`COUNT(*)`,
      })
      .from(products)
      .groupBy(products.legacyC1, products.legacyC1s1),
    conn.db
      .select({
        menuId: posMenuButtons.menuId,
        cnt: sql<number>`COUNT(DISTINCT (${posMenuButtons.gridPosition} % 10000))`,
      })
      .from(posMenuButtons)
      .groupBy(posMenuButtons.menuId),
  ]);

  const prodCountByC1 = new Map<number, number>(prodC1Counts.map((r) => [r.legacyC1, Number(r.cnt)]));
  const prodCountBySub = new Map<string, number>(
    prodSubCounts.map((r) => [`${r.legacyC1}:${r.legacyC1s1}`, Number(r.cnt)]),
  );
  const btnCountByMenuId = new Map<number, number>(btnCounts.map((r) => [r.menuId, Number(r.cnt)]));
  const menuByC1 = new Map<number, (typeof menus)[number]>();
  for (const m of menus) {
    const match = /^BBG_(\d+)$/.exec(m.code);
    if (match) menuByC1.set(Number(match[1]), m);
  }

  const subcatsByC1 = new Map<number, CategoryWithDetails["subcategories"]>();
  for (const sc of subcats) {
    let arr = subcatsByC1.get(sc.legacyC1);
    if (!arr) {
      arr = [];
      subcatsByC1.set(sc.legacyC1, arr);
    }
    arr.push({
      id: sc.id,
      legacyC1: sc.legacyC1,
      legacyC1s1: sc.legacyC1s1,
      nameZh: sc.nameZh,
      nameEn: sc.nameEn,
      sortOrder: sc.sortOrder,
      productCount: prodCountBySub.get(`${sc.legacyC1}:${sc.legacyC1s1}`) ?? 0,
    });
  }

  return cats.map((c) => {
    const m = menuByC1.get(c.legacyC1);
    return {
      id: c.id,
      legacyC1: c.legacyC1,
      nameZh: c.nameZh,
      nameEn: c.nameEn,
      sortOrder: c.sortOrder,
      productCount: prodCountByC1.get(c.legacyC1) ?? 0,
      posMenu: m
        ? {
            id: m.id,
            code: m.code,
            titleZh: m.titleZh,
            titleEn: m.titleEn,
            sortOrder: m.sortOrder,
            buttonCount: btnCountByMenuId.get(m.id) ?? 0,
          }
        : null,
      subcategories: subcatsByC1.get(c.legacyC1) ?? [],
    };
  });
}

async function allocateNextLegacyC1(): Promise<number> {
  const conn = requireSharedDb();
  const [row] = await conn.db
    .select({
      maxLow: sql<number>`COALESCE(MAX(CASE WHEN ${categories.legacyC1} < 80 THEN ${categories.legacyC1} ELSE NULL END), 22)`,
      maxAll: sql<number>`COALESCE(MAX(${categories.legacyC1}), 0)`,
    })
    .from(categories);
  const candidate = Number(row?.maxLow ?? 22) + 1;
  if (candidate < 80) return candidate;
  return Number(row?.maxAll ?? 99) + 1;
}

export async function upsertCategoryRecord(input: {
  id?: number;
  legacyC1?: number;
  nameZh: string;
  nameEn?: string;
  sortOrder?: number;
  showInPosMenu?: boolean;
}) {
  const conn = requireSharedDb();
  const cleanZh = input.nameZh.trim();
  const cleanEn = (input.nameEn ?? cleanZh).trim() || cleanZh;

  let existing: typeof categories.$inferSelect | undefined;
  if (input.id) {
    [existing] = await conn.db.select().from(categories).where(eq(categories.id, input.id)).limit(1);
  } else if (input.legacyC1 !== undefined) {
    [existing] = await conn.db
      .select()
      .from(categories)
      .where(eq(categories.legacyC1, input.legacyC1))
      .limit(1);
  }

  let catId: number;
  let legacyC1: number;
  let sortOrder: number;
  let created = false;

  if (existing) {
    catId = existing.id;
    legacyC1 = existing.legacyC1;
    sortOrder = input.sortOrder ?? existing.sortOrder;
    await conn.db
      .update(categories)
      .set({
        nameZh: cleanZh,
        nameEn: cleanEn,
        sortOrder,
      })
      .where(eq(categories.id, existing.id));
  } else {
    legacyC1 = input.legacyC1 !== undefined ? input.legacyC1 : await allocateNextLegacyC1();
    if (input.sortOrder !== undefined) {
      sortOrder = input.sortOrder;
    } else {
      const [maxSortRow] = await conn.db
        .select({ maxSort: sql<number>`COALESCE(MAX(${categories.sortOrder}), 0)` })
        .from(categories);
      sortOrder = Number(maxSortRow?.maxSort ?? 0) + 1;
    }
    const res = await conn.db.insert(categories).values({
      legacyC1,
      nameZh: cleanZh,
      nameEn: cleanEn,
      sortOrder,
    });
    catId = Number(res[0].insertId);
    created = true;
  }

  if (input.showInPosMenu === true) {
    const store = await resolveActiveStoreContext();
    const code = `BBG_${legacyC1}`;
    const [existingMenu] = await conn.db
      .select()
      .from(posMenus)
      .where(and(eq(posMenus.shopId, store.shopId), eq(posMenus.code, code)))
      .limit(1);
    if (existingMenu) {
      await conn.db
        .update(posMenus)
        .set({ titleZh: cleanZh, titleEn: cleanEn, sortOrder })
        .where(eq(posMenus.id, existingMenu.id));
    } else {
      await conn.db.insert(posMenus).values({
        shopId: store.shopId,
        code,
        titleZh: cleanZh,
        titleEn: cleanEn,
        sortOrder,
      });
    }
    const [subCntRow] = await conn.db
      .select({ cnt: sql<number>`COUNT(*)` })
      .from(subcategories)
      .where(eq(subcategories.legacyC1, legacyC1));
    if (Number(subCntRow?.cnt ?? 0) === 0) {
      await conn.db.insert(subcategories).values({
        categoryId: catId,
        legacyC1,
        legacyC1s1: 0,
        nameZh: "預設",
        nameEn: "Default",
        sortOrder: 0,
      });
    }
  } else if (input.showInPosMenu === false) {
    if (legacyC1 === 92) {
      throw new Error("不能移除系統保留分類 PAYOUT (92)");
    }
    await conn.db.delete(posMenus).where(eq(posMenus.code, `BBG_${legacyC1}`));
  }

  return { ok: true, id: catId, legacyC1, created };
}

export async function deleteCategoryRecord(input: { id?: number; legacyC1?: number }) {
  const conn = requireSharedDb();
  const [cat] = input.id
    ? await conn.db.select().from(categories).where(eq(categories.id, input.id)).limit(1)
    : input.legacyC1 !== undefined
      ? await conn.db.select().from(categories).where(eq(categories.legacyC1, input.legacyC1)).limit(1)
      : [];

  if (!cat) {
    throw new Error("找不到指定主分類");
  }
  if (cat.legacyC1 === 92) {
    throw new Error("不能刪除系統保留分類 PAYOUT (92)");
  }

  const [prodCntRow] = await conn.db
    .select({ cnt: sql<number>`COUNT(*)` })
    .from(products)
    .where(eq(products.legacyC1, cat.legacyC1));
  const prodCnt = Number(prodCntRow?.cnt ?? 0);
  if (prodCnt > 0) {
    throw new Error(`此分類下仍有 ${prodCnt} 件貨品，請先轉移或刪除貨品`);
  }

  await conn.db.delete(posMenus).where(eq(posMenus.code, `BBG_${cat.legacyC1}`));
  await conn.db.delete(subcategories).where(eq(subcategories.legacyC1, cat.legacyC1));
  await conn.db.delete(categories).where(eq(categories.id, cat.id));

  return { ok: true, id: cat.id, legacyC1: cat.legacyC1 };
}

export async function upsertSubcategoryRecord(input: {
  id?: number;
  legacyC1: number;
  legacyC1s1?: number;
  nameZh: string;
  nameEn?: string;
  sortOrder?: number;
}) {
  const conn = requireSharedDb();
  const cleanZh = input.nameZh.trim();
  const cleanEn = (input.nameEn ?? cleanZh).trim() || cleanZh;

  const [cat] = await conn.db
    .select()
    .from(categories)
    .where(eq(categories.legacyC1, input.legacyC1))
    .limit(1);
  if (!cat) {
    throw new Error(`找不到主分類 C1=${input.legacyC1}`);
  }

  let existing: typeof subcategories.$inferSelect | undefined;
  if (input.id) {
    [existing] = await conn.db.select().from(subcategories).where(eq(subcategories.id, input.id)).limit(1);
  } else if (input.legacyC1s1 !== undefined) {
    [existing] = await conn.db
      .select()
      .from(subcategories)
      .where(and(eq(subcategories.legacyC1, input.legacyC1), eq(subcategories.legacyC1s1, input.legacyC1s1)))
      .limit(1);
  }

  if (existing) {
    await conn.db
      .update(subcategories)
      .set({
        categoryId: cat.id,
        nameZh: cleanZh,
        nameEn: cleanEn,
        sortOrder: input.sortOrder ?? existing.sortOrder,
      })
      .where(eq(subcategories.id, existing.id));
    return { ok: true, id: existing.id, legacyC1: existing.legacyC1, legacyC1s1: existing.legacyC1s1, created: false };
  }

  const [maxRow] = await conn.db
    .select({
      maxSub: sql<number>`COALESCE(MAX(${subcategories.legacyC1s1}), -1)`,
      maxSort: sql<number>`COALESCE(MAX(${subcategories.sortOrder}), -1)`,
    })
    .from(subcategories)
    .where(eq(subcategories.legacyC1, input.legacyC1));

  const nextSub = input.legacyC1s1 !== undefined ? input.legacyC1s1 : Number(maxRow?.maxSub ?? -1) + 1;
  const nextSort = input.sortOrder !== undefined ? input.sortOrder : Number(maxRow?.maxSort ?? -1) + 1;

  const res = await conn.db.insert(subcategories).values({
    categoryId: cat.id,
    legacyC1: input.legacyC1,
    legacyC1s1: nextSub,
    nameZh: cleanZh,
    nameEn: cleanEn,
    sortOrder: nextSort,
  });

  return { ok: true, id: Number(res[0].insertId), legacyC1: input.legacyC1, legacyC1s1: nextSub, created: true };
}

export async function deleteSubcategoryRecord(id: number) {
  const conn = requireSharedDb();
  const [sub] = await conn.db.select().from(subcategories).where(eq(subcategories.id, id)).limit(1);
  if (!sub) {
    throw new Error("找不到指定副分類");
  }

  await conn.db
    .update(products)
    .set({ legacyC1s1: 0, updatedAt: new Date() })
    .where(and(eq(products.legacyC1, sub.legacyC1), eq(products.legacyC1s1, sub.legacyC1s1)));

  const [menu] = await conn.db
    .select()
    .from(posMenus)
    .where(eq(posMenus.code, `BBG_${sub.legacyC1}`))
    .limit(1);
  if (menu) {
    await conn.db
      .delete(posMenuButtons)
      .where(
        and(
          eq(posMenuButtons.menuId, menu.id),
          sql`FLOOR((${posMenuButtons.gridPosition} % 10000) / 100) = ${sub.legacyC1s1}`,
        ),
      );
  }

  await conn.db.delete(subcategories).where(eq(subcategories.id, sub.id));
  return { ok: true, id: sub.id, legacyC1: sub.legacyC1, legacyC1s1: sub.legacyC1s1 };
}

export async function upsertPosMenuCategory(input: {
  id?: number;
  legacyC1?: number;
  createNewCategory?: boolean;
  titleZh: string;
  titleEn?: string;
  sortOrder?: number;
}) {
  const conn = requireSharedDb();
  const store = await resolveActiveStoreContext();
  const cleanZh = input.titleZh.trim();
  const cleanEn = (input.titleEn ?? cleanZh).trim() || cleanZh;

  if (input.id) {
    const [existing] = await conn.db.select().from(posMenus).where(eq(posMenus.id, input.id)).limit(1);
    if (!existing) throw new Error("找不到指定 POS 按鈕分類");
    await conn.db
      .update(posMenus)
      .set({
        titleZh: cleanZh,
        titleEn: cleanEn,
        sortOrder: input.sortOrder ?? existing.sortOrder,
      })
      .where(eq(posMenus.id, existing.id));
    return { ok: true, id: existing.id, code: existing.code, created: false };
  }

  let legacyC1 = input.legacyC1;
  let catId: number | null = null;

  if (input.createNewCategory || legacyC1 === undefined) {
    const catRes = await upsertCategoryRecord({
      nameZh: cleanZh,
      nameEn: cleanEn,
      sortOrder: input.sortOrder,
      showInPosMenu: true,
    });
    const [menu] = await conn.db
      .select()
      .from(posMenus)
      .where(eq(posMenus.code, `BBG_${catRes.legacyC1}`))
      .limit(1);
    return { ok: true, id: menu?.id ?? 0, code: `BBG_${catRes.legacyC1}`, legacyC1: catRes.legacyC1, created: true };
  }

  const [cat] = await conn.db.select().from(categories).where(eq(categories.legacyC1, legacyC1)).limit(1);
  if (!cat) {
    throw new Error(`找不到主分類 C1=${legacyC1}`);
  }
  catId = cat.id;

  const code = `BBG_${legacyC1}`;
  const [existingMenu] = await conn.db
    .select()
    .from(posMenus)
    .where(and(eq(posMenus.shopId, store.shopId), eq(posMenus.code, code)))
    .limit(1);

  let sortOrder = input.sortOrder;
  if (sortOrder === undefined) {
    const [maxRow] = await conn.db
      .select({
        maxSort: sql<number>`COALESCE(MAX(CASE WHEN ${posMenus.code} <> 'BBG_92' THEN ${posMenus.sortOrder} ELSE NULL END), 0)`,
      })
      .from(posMenus);
    sortOrder = Number(maxRow?.maxSort ?? 0) + 1;
  }

  let menuId: number;
  let created = false;
  if (existingMenu) {
    menuId = existingMenu.id;
    await conn.db
      .update(posMenus)
      .set({
        titleZh: cleanZh,
        titleEn: cleanEn,
        sortOrder: input.sortOrder ?? existingMenu.sortOrder,
      })
      .where(eq(posMenus.id, existingMenu.id));
  } else {
    const res = await conn.db.insert(posMenus).values({
      shopId: store.shopId,
      code,
      titleZh: cleanZh,
      titleEn: cleanEn,
      sortOrder,
    });
    menuId = Number(res[0].insertId);
    created = true;
  }

  const [subCntRow] = await conn.db
    .select({ cnt: sql<number>`COUNT(*)` })
    .from(subcategories)
    .where(eq(subcategories.legacyC1, legacyC1));
  if (Number(subCntRow?.cnt ?? 0) === 0) {
    await conn.db.insert(subcategories).values({
      categoryId: catId,
      legacyC1,
      legacyC1s1: 0,
      nameZh: "預設",
      nameEn: "Default",
      sortOrder: 0,
    });
  }

  return { ok: true, id: menuId, code, legacyC1, created };
}

export async function deletePosMenuCategory(menuId: number) {
  const conn = requireSharedDb();
  const [menu] = await conn.db.select().from(posMenus).where(eq(posMenus.id, menuId)).limit(1);
  if (!menu) throw new Error("找不到指定 POS 按鈕分類");
  if (menu.code === "BBG_92") throw new Error("不能移除系統保留分類 PAYOUT (92)");
  await conn.db.delete(posMenus).where(eq(posMenus.id, menu.id));
  return { ok: true, id: menu.id, code: menu.code };
}

export async function upsertPosMenuButton(input: {
  menuId: number;
  productId?: number;
  sku?: string;
  ft: number;
  bli?: number;
  labelZh?: string;
  labelEn?: string;
  colorHex?: string | null;
}) {
  const conn = requireSharedDb();
  const [menu] = await conn.db.select().from(posMenus).where(eq(posMenus.id, input.menuId)).limit(1);
  if (!menu) throw new Error("找不到指定 POS 按鈕分類");

  let product: typeof products.$inferSelect | undefined;
  if (input.productId) {
    [product] = await conn.db.select().from(products).where(eq(products.id, input.productId)).limit(1);
  } else if (input.sku?.trim()) {
    const clean = input.sku.trim();
    [product] = await conn.db
      .select()
      .from(products)
      .where(or(eq(products.barcode, clean), eq(products.ubc, clean)))
      .limit(1);
  }
  if (!product) throw new Error("找不到指定貨品，請先建立或選擇有效貨品");

  const ft = Math.max(0, Math.min(99, Math.round(input.ft)));
  let bli = input.bli !== undefined ? Math.round(input.bli) : undefined;

  if (bli === undefined) {
    const existingRows = await conn.db
      .select({ gridPosition: posMenuButtons.gridPosition })
      .from(posMenuButtons)
      .where(
        and(
          eq(posMenuButtons.menuId, menu.id),
          sql`FLOOR((${posMenuButtons.gridPosition} % 10000) / 100) = ${ft}`,
        ),
      );
    const usedSlots = new Set(existingRows.map((r) => r.gridPosition % 100));
    for (let s = 1; s <= 25; s++) {
      if (!usedSlots.has(s)) {
        bli = s;
        break;
      }
    }
    if (bli === undefined) {
      throw new Error("此分頁的 25 個按鈕位置已滿，請先移除舊按鈕或新增副分類分頁");
    }
  } else if (bli < 1 || bli > 25) {
    throw new Error("按鈕位置必須介乎 1 至 25");
  }

  const slotRemainder = ft * 100 + bli;
  // Clear all legacy sn variants (e.g. sn=0 and sn=1) occupying this exact (ft, bli) slot
  await conn.db
    .delete(posMenuButtons)
    .where(and(eq(posMenuButtons.menuId, menu.id), sql`(${posMenuButtons.gridPosition} % 10000) = ${slotRemainder}`));

  const labelZh = (input.labelZh?.trim() || product.shortName.trim() || product.nameZh || product.barcode).slice(0, 80);
  const labelEn = (input.labelEn?.trim() || product.shortName.trim() || product.nameEn || labelZh).slice(0, 80);
  const colorHex = input.colorHex && /^#[0-9a-f]{3,8}$/i.test(input.colorHex.trim()) ? input.colorHex.trim() : null;

  const gridPosition = 10000 + slotRemainder;
  const res = await conn.db.insert(posMenuButtons).values({
    menuId: menu.id,
    productId: product.id,
    labelZh,
    labelEn,
    gridPosition,
    colorHex,
  });

  return { ok: true, id: Number(res[0].insertId), menuId: menu.id, ft, bli, productId: product.id };
}

export async function deletePosMenuButton(input: {
  buttonId?: number;
  menuId?: number;
  ft?: number;
  bli?: number;
}) {
  const conn = requireSharedDb();
  let menuId = input.menuId;
  let slotRemainder: number | undefined;

  if (menuId !== undefined && input.ft !== undefined && input.bli !== undefined) {
    slotRemainder = Math.round(input.ft) * 100 + Math.round(input.bli);
  } else if (input.buttonId) {
    const [btn] = await conn.db
      .select()
      .from(posMenuButtons)
      .where(eq(posMenuButtons.id, input.buttonId))
      .limit(1);
    if (!btn) throw new Error("找不到指定快捷按鈕");
    menuId = btn.menuId;
    slotRemainder = btn.gridPosition % 10000;
  } else {
    throw new Error("缺少快捷按鈕刪除參數");
  }

  await conn.db
    .delete(posMenuButtons)
    .where(and(eq(posMenuButtons.menuId, menuId), sql`(${posMenuButtons.gridPosition} % 10000) = ${slotRemainder}`));

  return { ok: true, menuId, ft: Math.floor(slotRemainder / 100), bli: slotRemainder % 100 };
}
