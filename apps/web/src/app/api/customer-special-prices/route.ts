import { NextResponse } from "next/server";
import { z } from "zod";
import {
  deleteCustomerSpecialPrice,
  getDiscountPresets,
  hasRolePermission,
  listCustomerSpecialPrices,
  saveDiscountPresets,
  upsertCustomerSpecialPrice,
} from "@hkharp/db";
import { requireAuthenticatedSession } from "@/lib/session";

const SpecialPriceSchema = z.object({
  kind: z.literal("special_price"),
  customerId: z.number().int().positive(),
  sku: z.string().trim().min(1).max(40),
  pricingMode: z.enum(["PRICE", "DISCOUNT"]),
  specialPriceHkd: z.number().nonnegative().nullable().optional(),
  discountPct: z.number().min(0).max(100).nullable().optional(),
  remarks: z.string().trim().max(200).optional(),
});

const PresetsSchema = z.object({
  kind: z.literal("presets"),
  presets: z
    .array(
      z.object({
        id: z.string().trim().min(1).max(40),
        label: z.string().trim().min(1).max(60),
        rate: z.number().min(0).max(1),
      }),
    )
    .min(1)
    .max(30),
});

const PostSchema = z.discriminatedUnion("kind", [SpecialPriceSchema, PresetsSchema]);

export async function GET(request: Request) {
  const auth = await requireAuthenticatedSession(1);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const url = new URL(request.url);
  const customerIdRaw = url.searchParams.get("customerId");
  const loadPresets = url.searchParams.get("presets") === "1" || !customerIdRaw;

  const [presets, items] = await Promise.all([
    loadPresets ? getDiscountPresets() : Promise.resolve(undefined),
    customerIdRaw ? listCustomerSpecialPrices(Number(customerIdRaw)) : Promise.resolve([]),
  ]);

  return NextResponse.json({
    ...(presets ? { presets } : {}),
    items,
  });
}

export async function POST(request: Request) {
  const auth = await requireAuthenticatedSession(1);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const raw = await request.json().catch(() => null);
  const parsed = PostSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: "客戶特別優惠格式不正確", issues: parsed.error.issues }, { status: 400 });
  }

  try {
    if (parsed.data.kind === "presets") {
      const canManagePresets =
        auth.session.roleLevel >= 4 ||
        (await hasRolePermission(auth.session.roleLevel, "MANAGE_SETTINGS")) ||
        (await hasRolePermission(auth.session.roleLevel, "MANAGE_CATALOG"));
      if (!canManagePresets) {
        return NextResponse.json({ error: "權限不足（修改全域折扣預設需要 L4+ 權限）" }, { status: 403 });
      }
      const presets = await saveDiscountPresets(parsed.data.presets);
      return NextResponse.json({ ok: true, presets });
    }
    const canOverride =
      auth.session.roleLevel >= 2 &&
      ((await hasRolePermission(auth.session.roleLevel, "PRICE_OVERRIDE")) ||
        (await hasRolePermission(auth.session.roleLevel, "MANAGE_CUSTOMERS")));
    if (!canOverride) {
      return NextResponse.json({ error: "權限不足（設定客戶專屬特價需要 PRICE_OVERRIDE / MANAGE_CUSTOMERS 權限）" }, { status: 403 });
    }
    const item = await upsertCustomerSpecialPrice({
      customerId: parsed.data.customerId,
      sku: parsed.data.sku,
      pricingMode: parsed.data.pricingMode,
      specialPriceHkd: parsed.data.specialPriceHkd,
      discountPct: parsed.data.discountPct,
      remarks: parsed.data.remarks,
    });
    return NextResponse.json({ ok: true, item }, { status: 201 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "儲存特別優惠失敗" },
      { status: 422 },
    );
  }
}

export async function DELETE(request: Request) {
  const auth = await requireAuthenticatedSession(1);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const canDelete =
    auth.session.roleLevel >= 2 &&
    ((await hasRolePermission(auth.session.roleLevel, "PRICE_OVERRIDE")) ||
      (await hasRolePermission(auth.session.roleLevel, "MANAGE_CUSTOMERS")));
  if (!canDelete) {
    return NextResponse.json({ error: "權限不足（刪除客戶專屬特價需要 PRICE_OVERRIDE / MANAGE_CUSTOMERS 權限）" }, { status: 403 });
  }

  const url = new URL(request.url);
  const id = Number(url.searchParams.get("id") ?? "0");
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ error: "無效紀錄編號" }, { status: 400 });
  }

  return NextResponse.json(await deleteCustomerSpecialPrice(id));
}
