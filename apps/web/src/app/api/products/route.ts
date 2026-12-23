import { NextResponse } from "next/server";
import { z } from "zod";
import {
  authorizeManagerOverride,
  countProducts,
  deleteOrDeactivateProduct,
  findExactProductByCode,
  getErunMaintConfig,
  hasRolePermission,
  listCategoriesAndUnits,
  searchProducts,
  upsertPosMenuButton,
  upsertProductRecord,
} from "@hkharp/db";
import { requireAuthenticatedSession } from "@/lib/session";

const AssignPosButtonSchema = z.object({
  menuId: z.number().int().positive(),
  ft: z.number().int().min(0).max(99),
  bli: z.number().int().min(1).max(25).optional(),
  labelZh: z.string().trim().max(80).optional(),
  labelEn: z.string().trim().max(80).optional(),
  colorHex: z.string().trim().max(16).nullable().optional(),
});

const UpsertProductSchema = z.object({
  id: z.number().int().positive().optional(),
  barcode: z.string().trim().min(1).max(40),
  ubc: z.string().trim().max(40).optional(),
  nameZh: z.string().trim().min(1).max(200),
  nameEn: z.string().trim().max(200).default(""),
  shortName: z.string().trim().max(120).optional(),
  remarks: z.string().trim().max(500).optional(),
  shelfLocation: z.string().trim().max(80).optional(),
  brand: z.string().trim().max(80).optional(),
  minStock: z.number().int().min(0).max(999999).optional(),
  colorName: z.string().trim().max(80).optional(),
  sizeName: z.string().trim().max(80).optional(),
  legacyC1: z.number().int().min(0).max(999),
  legacyC1s1: z.number().int().min(0).max(999).optional(),
  legacyC2: z.number().int().min(0).max(99999).optional(),
  legacyC3: z.number().int().min(0).max(99999).optional(),
  unitId: z.number().int().positive().nullable().optional(),
  sellPriceHkd: z.number().nonnegative(),
  fixedPriceHkd: z.number().nonnegative().nullable().optional(),
  scheduledPriceHkd: z.number().nonnegative().nullable().optional(),
  scheduledPriceDate: z.string().trim().max(10).nullable().optional(),
  lastPurchaseCostHkd: z.number().nonnegative().optional(),
  avgCostHkd: z.number().nonnegative().optional(),
  allowItemDiscount: z.boolean().optional(),
  excludeFromCrmBonus: z.boolean().optional(),
  active: z.boolean().optional(),
  managerPin: z.string().trim().max(32).optional(),
  assignPosButton: AssignPosButtonSchema.optional(),
});

const DeleteProductSchema = z.object({
  id: z.number().int().positive().optional(),
  barcode: z.string().trim().min(1).max(40).optional(),
  managerPin: z.string().trim().max(32).optional(),
});

async function requireL4OrManagerPin(managerPin?: string) {
  const auth = await requireAuthenticatedSession(1);
  if (!auth.ok) return auth;
  if (await hasRolePermission(auth.session.roleLevel, "MANAGE_CATALOG")) return auth;
  if (managerPin && managerPin.trim() !== "") {
    const override = await authorizeManagerOverride(managerPin, 4);
    if (override) {
      return { ok: true as const, session: { ...override, exp: 0 } };
    }
    return { ok: false as const, status: 403 as const, error: "經理 PIN 無效或權限不足 (需要 MANAGE_CATALOG)" };
  }
  return { ok: false as const, status: 403 as const, error: "權限不足 (需要 MANAGE_CATALOG 權限)" };
}

export async function GET(request: Request) {
  const auth = await requireAuthenticatedSession(1);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const [permViewCost, erunCfg] = await Promise.all([
    hasRolePermission(auth.session.roleLevel, "VIEW_COST"),
    getErunMaintConfig().catch(() => null),
  ]);
  const showCostMin = erunCfg?.posParams.authorityThresholds.showCost ?? 4;
  const canViewCost = permViewCost && auth.session.roleLevel >= showCostMin;

  const url = new URL(request.url);
  const exactCode = url.searchParams.get("exactCode");
  if (exactCode !== null) {
    const item = await findExactProductByCode(exactCode);
    const safeItem =
      item && !canViewCost ? { ...item, lastPurchaseCostHkd: 0, avgCostHkd: 0 } : item;
    return NextResponse.json({ item: safeItem });
  }
  const q = url.searchParams.get("q") ?? undefined;
  const c1Raw = url.searchParams.get("categoryC1");
  const categoryC1 = c1Raw !== null && c1Raw !== "" ? Number(c1Raw) : undefined;
  const c1s1Raw = url.searchParams.get("categoryC1s1");
  const categoryC1s1 = c1s1Raw !== null && c1s1Raw !== "" ? Number(c1s1Raw) : undefined;
  const c2Raw = url.searchParams.get("categoryC2");
  const categoryC2 = c2Raw !== null && c2Raw !== "" ? Number(c2Raw) : undefined;
  const c3Raw = url.searchParams.get("categoryC3");
  const categoryC3 = c3Raw !== null && c3Raw !== "" ? Number(c3Raw) : undefined;
  const activeRaw = url.searchParams.get("active");
  const activeFilter: "all" | "active" | "inactive" =
    activeRaw === "active" || activeRaw === "inactive" ? activeRaw : "all";
  const page = Math.max(1, Number(url.searchParams.get("page") ?? "1") || 1);
  const pageSize = Math.min(500, Math.max(1, Number(url.searchParams.get("pageSize") ?? url.searchParams.get("limit") ?? "60") || 60));

  const [items, total, lookups] = await Promise.all([
    searchProducts({ q, categoryC1, categoryC1s1, categoryC2, categoryC3, activeFilter, limit: pageSize, offset: (page - 1) * pageSize }),
    countProducts({ q, categoryC1, categoryC1s1, categoryC2, categoryC3, activeFilter }),
    listCategoriesAndUnits(),
  ]);
  const safeItems = canViewCost
    ? items
    : items.map((it) => ({ ...it, lastPurchaseCostHkd: 0, avgCostHkd: 0 }));

  return NextResponse.json({
    items: safeItems,
    total,
    page,
    pageSize,
    pageCount: Math.max(1, Math.ceil(total / pageSize)),
    categories: lookups.categories,
    subcategories: lookups.subcategories,
    secondaryCategories: lookups.secondaryCategories,
    units: lookups.units,
  });
}

export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  const rawPin =
    body && typeof body === "object" && typeof (body as { managerPin?: unknown }).managerPin === "string"
      ? (body as { managerPin: string }).managerPin
      : undefined;
  const auth = await requireL4OrManagerPin(rawPin);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const parsed = UpsertProductSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid product data", issues: parsed.error.issues }, { status: 400 });
  }

  try {
    const { managerPin: _pin, assignPosButton, ...productData } = parsed.data;
    const res = await upsertProductRecord(productData);
    let posButtonResult = null;
    if (assignPosButton) {
      posButtonResult = await upsertPosMenuButton({
        menuId: assignPosButton.menuId,
        productId: res.id,
        ft: assignPosButton.ft,
        bli: assignPosButton.bli,
        labelZh: assignPosButton.labelZh,
        labelEn: assignPosButton.labelEn,
        colorHex: assignPosButton.colorHex,
      });
    }
    return NextResponse.json(
      posButtonResult ? { ...res, posButton: posButtonResult } : res,
      { status: res.created ? 201 : 200 },
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "儲存貨品失敗" },
      { status: 422 },
    );
  }
}

export async function DELETE(request: Request) {
  const url = new URL(request.url);
  const body = await request.json().catch(() => null);
  const parsedBody = DeleteProductSchema.safeParse(body ?? {});
  const idParam = url.searchParams.get("id");
  const barcodeParam = url.searchParams.get("barcode");
  const pinParam = url.searchParams.get("managerPin") ?? undefined;

  const id = parsedBody.success && parsedBody.data.id ? parsedBody.data.id : idParam ? Number(idParam) : undefined;
  const barcode =
    parsedBody.success && parsedBody.data.barcode
      ? parsedBody.data.barcode
      : barcodeParam?.trim() || undefined;
  const managerPin =
    parsedBody.success && parsedBody.data.managerPin ? parsedBody.data.managerPin : pinParam;

  const auth = await requireL4OrManagerPin(managerPin);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  if (!id && !barcode) {
    return NextResponse.json({ error: "請提供貨品 ID 或條碼" }, { status: 400 });
  }

  try {
    const res = await deleteOrDeactivateProduct({ id: id && Number.isInteger(id) && id > 0 ? id : undefined, barcode });
    return NextResponse.json(res);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "刪除/停賣貨品失敗" },
      { status: 422 },
    );
  }
}
