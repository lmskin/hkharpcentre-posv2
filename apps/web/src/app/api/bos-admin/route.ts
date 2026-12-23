import { NextResponse } from "next/server";
import { z } from "zod";
import {
  deleteBosWorkTemplate,
  deleteCustomerGradeRecord,
  deleteSecondaryCategory,
  deleteUnitRecord,
  listBosMasterLookups,
  listBosWorkFolders,
  listRolePermissionsMatrix,
  listSecondaryCategories,
  listShopsAndTerminals,
  saveBosLookupPresets,
  updateRolePermissions,
  upsertBosWorkTemplate,
  upsertCrmRuleRecord,
  upsertCustomerGradeRecord,
  upsertPayMethodRecord,
  upsertSecondaryCategory,
  upsertShopRecord,
  upsertTerminalRecord,
  upsertUnitRecord,
} from "@hkharp/db";
import { requireAuthenticatedSession } from "@/lib/session";

const ActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("upsert_secondary_category"),
    id: z.number().int().positive().optional(),
    kind: z.enum(["C2", "C3"]),
    legacyKey: z.number().int().min(0).optional(),
    nameZh: z.string().trim().min(1).max(160),
    nameEn: z.string().trim().max(160).optional(),
    sortOrder: z.number().int().min(0).max(99999).optional(),
    active: z.boolean().optional(),
  }),
  z.object({
    action: z.literal("delete_secondary_category"),
    id: z.number().int().positive(),
  }),
  z.object({
    action: z.literal("upsert_unit"),
    id: z.number().int().positive().optional(),
    legacyUn: z.number().int().min(0).optional(),
    nameZh: z.string().trim().min(1).max(40),
    nameEn: z.string().trim().max(40).optional(),
  }),
  z.object({
    action: z.literal("delete_unit"),
    id: z.number().int().positive(),
  }),
  z.object({
    action: z.literal("upsert_customer_grade"),
    id: z.number().int().positive().optional(),
    legacyCode: z.number().int().min(0).optional(),
    nameZh: z.string().trim().min(1).max(80),
    nameEn: z.string().trim().max(80).optional(),
    defaultDiscountRate: z.number().min(0).max(1).optional(),
  }),
  z.object({
    action: z.literal("delete_customer_grade"),
    id: z.number().int().positive(),
  }),
  z.object({
    action: z.literal("save_lookup_presets"),
    presets: z.object({
      deliveryDistricts: z.array(z.string().trim().max(120)),
      cancelReasons: z.array(z.string().trim().max(120)),
      returnReasons: z.array(z.string().trim().max(120)),
      disposalReasons: z.array(z.string().trim().max(120)),
      adjustmentReasons: z.array(z.string().trim().max(120)),
    }),
  }),
  z.object({
    action: z.literal("upsert_work_template"),
    id: z.string().trim().max(80).optional(),
    name: z.string().trim().min(1).max(120),
    docType: z.string().trim().min(1).max(32),
    supplierLegacyId: z.string().trim().max(32).optional(),
    reference: z.string().trim().max(120).optional(),
    lines: z
      .array(
        z.object({
          sku: z.string().trim().min(1).max(40),
          nameZh: z.string().trim().max(200),
          quantity: z.number().positive(),
          unitPriceHkd: z.number().nonnegative(),
        }),
      )
      .min(1),
  }),
  z.object({
    action: z.literal("delete_work_template"),
    id: z.string().trim().min(1).max(80),
  }),
  z.object({
    action: z.literal("upsert_shop"),
    id: z.number().int().positive().optional(),
    legacySn: z.number().int().min(0).max(999),
    code: z.string().trim().min(1).max(16),
    nameZh: z.string().trim().min(1).max(120),
    nameEn: z.string().trim().max(120),
    active: z.boolean().optional(),
  }),
  z.object({
    action: z.literal("upsert_terminal"),
    id: z.number().int().positive().optional(),
    shopId: z.number().int().positive(),
    legacyMn: z.number().int().min(0).max(999),
    name: z.string().trim().min(1).max(120),
    octopusEnabled: z.boolean().optional(),
    integratedPaxEdcEnabled: z.boolean().optional(),
    active: z.boolean().optional(),
  }),
  z.object({
    action: z.literal("update_role_permissions"),
    roleId: z.number().int().positive(),
    permissions: z.record(z.string(), z.boolean()),
  }),
  z.object({
    action: z.literal("upsert_pay_method"),
    id: z.number().int().positive().optional(),
    code: z.string().trim().min(1).max(24),
    mode: z.string().trim().min(1).max(32),
    nameZh: z.string().trim().min(1).max(60),
    nameEn: z.string().trim().max(60),
    active: z.boolean().optional(),
  }),
  z.object({
    action: z.literal("upsert_crm_rule"),
    id: z.number().int().positive().optional(),
    legacyRid: z.number().int().min(0).optional(),
    ruleName: z.string().trim().min(1).max(120),
    descriptionEn: z.string().trim().max(240),
    actionType: z.number().int().min(0).max(99),
    enabled: z.boolean(),
    priority: z.number().int().min(0).max(9999),
  }),
]);

const L5_ACTIONS = new Set([
  "upsert_shop",
  "upsert_terminal",
  "update_role_permissions",
  "upsert_pay_method",
  "upsert_crm_rule",
]);

export async function GET(request: Request) {
  const url = new URL(request.url);
  const section = url.searchParams.get("section") ?? "lookups";

  if (section === "work") {
    const auth = await requireAuthenticatedSession(1);
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const folderRaw = url.searchParams.get("folder") ?? "in_progress";
    const folder =
      folderRaw === "outbox" ||
      folderRaw === "inbox" ||
      folderRaw === "complete" ||
      folderRaw === "templates"
        ? folderRaw
        : "in_progress";
    const data = await listBosWorkFolders({
      folder,
      shopId: auth.session.shopId || undefined,
      q: url.searchParams.get("q") ?? undefined,
      docType: url.searchParams.get("docType") ?? undefined,
      limit: Number(url.searchParams.get("limit") ?? "50") || 50,
    });
    return NextResponse.json(data);
  }

  const auth = await requireAuthenticatedSession(4);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  if (section === "shops") {
    return NextResponse.json(await listShopsAndTerminals());
  }
  if (section === "permissions") {
    return NextResponse.json(await listRolePermissionsMatrix());
  }
  if (section === "lookups") {
    return NextResponse.json(await listBosMasterLookups());
  }
  if (section === "secondary_categories") {
    const kindRaw = url.searchParams.get("kind");
    const kind = kindRaw === "C2" || kindRaw === "C3" ? kindRaw : undefined;
    return NextResponse.json({ items: await listSecondaryCategories(kind) });
  }
  return NextResponse.json({ error: "未知的 section 參數" }, { status: 400 });
}

export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  const parsed = ActionSchema.safeParse(body);
  if (!parsed.success) {
    const auth = await requireAuthenticatedSession(4);
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
    return NextResponse.json({ error: "參數格式錯誤", issues: parsed.error.issues }, { status: 400 });
  }

  const data = parsed.data;
  const requiredLevel = L5_ACTIONS.has(data.action) ? 5 : 4;
  const auth = await requireAuthenticatedSession(requiredLevel);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  try {
    switch (data.action) {
      case "upsert_secondary_category":
        return NextResponse.json(await upsertSecondaryCategory(data));
      case "delete_secondary_category":
        return NextResponse.json(await deleteSecondaryCategory(data.id));
      case "upsert_unit":
        return NextResponse.json(await upsertUnitRecord(data));
      case "delete_unit":
        return NextResponse.json(await deleteUnitRecord(data.id));
      case "upsert_customer_grade":
        return NextResponse.json(await upsertCustomerGradeRecord(data));
      case "delete_customer_grade":
        return NextResponse.json(await deleteCustomerGradeRecord(data.id));
      case "save_lookup_presets":
        return NextResponse.json(await saveBosLookupPresets(data.presets));
      case "upsert_work_template":
        return NextResponse.json(await upsertBosWorkTemplate(data));
      case "delete_work_template":
        return NextResponse.json(await deleteBosWorkTemplate(data.id));
      case "upsert_shop":
        return NextResponse.json(await upsertShopRecord(data));
      case "upsert_terminal":
        return NextResponse.json(await upsertTerminalRecord(data));
      case "update_role_permissions":
        return NextResponse.json(await updateRolePermissions(data));
      case "upsert_pay_method":
        return NextResponse.json(await upsertPayMethodRecord(data));
      case "upsert_crm_rule":
        return NextResponse.json(await upsertCrmRuleRecord(data));
    }
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "操作失敗" },
      { status: 422 },
    );
  }
}
