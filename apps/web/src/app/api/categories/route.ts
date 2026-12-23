import { NextResponse } from "next/server";
import { z } from "zod";
import {
  authorizeManagerOverride,
  deleteCategoryRecord,
  deletePosMenuButton,
  deletePosMenuCategory,
  deleteSubcategoryRecord,
  hasRolePermission,
  listCategoriesAndUnits,
  listCategoriesWithSubcategories,
  listPosMenusWithButtons,
  upsertCategoryRecord,
  upsertPosMenuButton,
  upsertPosMenuCategory,
  upsertSubcategoryRecord,
} from "@hkharp/db";
import { requireAuthenticatedSession } from "@/lib/session";

const CategoryActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("upsert_category"),
    id: z.number().int().positive().optional(),
    legacyC1: z.number().int().min(0).max(999).optional(),
    nameZh: z.string().trim().min(1).max(120),
    nameEn: z.string().trim().max(120).optional(),
    sortOrder: z.number().int().min(0).max(9999).optional(),
    showInPosMenu: z.boolean().optional(),
    managerPin: z.string().trim().max(32).optional(),
  }),
  z.object({
    action: z.literal("delete_category"),
    id: z.number().int().positive().optional(),
    legacyC1: z.number().int().min(0).max(999).optional(),
    managerPin: z.string().trim().max(32).optional(),
  }),
  z.object({
    action: z.literal("upsert_subcategory"),
    id: z.number().int().positive().optional(),
    legacyC1: z.number().int().min(0).max(999),
    legacyC1s1: z.number().int().min(0).max(999).optional(),
    nameZh: z.string().trim().min(1).max(120),
    nameEn: z.string().trim().max(120).optional(),
    sortOrder: z.number().int().min(0).max(9999).optional(),
    managerPin: z.string().trim().max(32).optional(),
  }),
  z.object({
    action: z.literal("delete_subcategory"),
    id: z.number().int().positive(),
    managerPin: z.string().trim().max(32).optional(),
  }),
  z.object({
    action: z.literal("upsert_pos_menu"),
    id: z.number().int().positive().optional(),
    legacyC1: z.number().int().min(0).max(999).optional(),
    createNewCategory: z.boolean().optional(),
    titleZh: z.string().trim().min(1).max(120),
    titleEn: z.string().trim().max(120).optional(),
    sortOrder: z.number().int().min(0).max(9999).optional(),
    managerPin: z.string().trim().max(32).optional(),
  }),
  z.object({
    action: z.literal("delete_pos_menu"),
    menuId: z.number().int().positive(),
    managerPin: z.string().trim().max(32).optional(),
  }),
  z.object({
    action: z.literal("upsert_pos_button"),
    menuId: z.number().int().positive(),
    productId: z.number().int().positive().optional(),
    sku: z.string().trim().min(1).max(40).optional(),
    ft: z.number().int().min(0).max(99),
    bli: z.number().int().min(1).max(25).optional(),
    labelZh: z.string().trim().max(80).optional(),
    labelEn: z.string().trim().max(80).optional(),
    colorHex: z.string().trim().max(16).nullable().optional(),
    managerPin: z.string().trim().max(32).optional(),
  }),
  z.object({
    action: z.literal("delete_pos_button"),
    buttonId: z.number().int().positive().optional(),
    menuId: z.number().int().positive().optional(),
    ft: z.number().int().min(0).max(99).optional(),
    bli: z.number().int().min(1).max(25).optional(),
    managerPin: z.string().trim().max(32).optional(),
  }),
]);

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

export async function GET() {
  const auth = await requireAuthenticatedSession(1);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const [categories, posMenus, lookups] = await Promise.all([
    listCategoriesWithSubcategories(),
    listPosMenusWithButtons(),
    listCategoriesAndUnits(),
  ]);

  return NextResponse.json({
    categories,
    posMenus,
    units: lookups.units,
  });
}

export async function POST(request: Request) {
  const raw = await request.json().catch(() => null);
  const rawPin =
    raw && typeof raw === "object" && typeof (raw as { managerPin?: unknown }).managerPin === "string"
      ? (raw as { managerPin: string }).managerPin
      : undefined;
  const auth = await requireL4OrManagerPin(rawPin);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const parsed = CategoryActionSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: "分類或按鈕資料格式不正確", issues: parsed.error.issues }, { status: 400 });
  }

  try {
    let result: Record<string, unknown> = {};
    let status = 200;

    switch (parsed.data.action) {
      case "upsert_category": {
        const { action: _a, managerPin: _p, ...payload } = parsed.data;
        const r = await upsertCategoryRecord(payload);
        result = r;
        status = r.created ? 201 : 200;
        break;
      }
      case "delete_category": {
        result = await deleteCategoryRecord({ id: parsed.data.id, legacyC1: parsed.data.legacyC1 });
        break;
      }
      case "upsert_subcategory": {
        const { action: _a, managerPin: _p, ...payload } = parsed.data;
        const r = await upsertSubcategoryRecord(payload);
        result = r;
        status = r.created ? 201 : 200;
        break;
      }
      case "delete_subcategory": {
        result = await deleteSubcategoryRecord(parsed.data.id);
        break;
      }
      case "upsert_pos_menu": {
        const { action: _a, managerPin: _p, ...payload } = parsed.data;
        const r = await upsertPosMenuCategory(payload);
        result = r;
        status = r.created ? 201 : 200;
        break;
      }
      case "delete_pos_menu": {
        result = await deletePosMenuCategory(parsed.data.menuId);
        break;
      }
      case "upsert_pos_button": {
        const { action: _a, managerPin: _p, ...payload } = parsed.data;
        result = await upsertPosMenuButton(payload);
        status = 201;
        break;
      }
      case "delete_pos_button": {
        result = await deletePosMenuButton({
          buttonId: parsed.data.buttonId,
          menuId: parsed.data.menuId,
          ft: parsed.data.ft,
          bli: parsed.data.bli,
        });
        break;
      }
    }

    const [categories, posMenus] = await Promise.all([
      listCategoriesWithSubcategories(),
      listPosMenusWithButtons(),
    ]);

    return NextResponse.json({ ...result, ok: true, categories, posMenus }, { status });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "更新分類或按鈕失敗" },
      { status: 422 },
    );
  }
}
