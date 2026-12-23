import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { NextResponse } from "next/server";
import { z } from "zod";
import {
  applyScheduledProductPrices,
  bulkAdjustProductPrices,
  bulkImportProducts,
  bulkImportSuppliers,
  deleteCustomAllStatFavorite,
  deleteCustomerMemberCard,
  exportAllProductsForExcel,
  formatHktBusinessDate,
  generateCouponsBatch,
  getCustomerCrmDetail,
  getDatabaseMaintenanceInfo,
  getErunMaintConfig,
  recalculateAverageCostsTx,
  reloadInterimTablesTx,
  saveCustomAllStatFavorite,
  saveErunPosParams,
  savePromotionRules,
  updateCouponStatus,
  upsertCustomerMemberCard,
  validateCouponForCart,
} from "@hkharp/db";
import { requireAuthenticatedSession } from "@/lib/session";

const execFileAsync = promisify(execFile);
const BACKUP_DIR = "C:\\eRun\\Support\\mysql";

function listBackupFiles() {
  try {
    if (!fs.existsSync(BACKUP_DIR)) return [];
    return fs
      .readdirSync(BACKUP_DIR)
      .filter((f) => f.toLowerCase().endsWith(".7z") || f.toLowerCase().endsWith(".sql"))
      .map((name) => {
        const st = fs.statSync(path.join(BACKUP_DIR, name));
        return { name, sizeBytes: st.size, mtimeIso: st.mtime.toISOString() };
      })
      .sort((a, b) => b.mtimeIso.localeCompare(a.mtimeIso))
      .slice(0, 25);
  } catch {
    return [];
  }
}

const PromoActionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("PERCENT_OFF"), percent: z.number().min(0).max(100) }),
  z.object({ type: z.literal("FIXED_PRICE"), unitPriceHkd: z.number().nonnegative() }),
  z.object({ type: z.literal("AMOUNT_OFF"), amountHkd: z.number().nonnegative() }),
  z.object({
    type: z.literal("MIX_MATCH"),
    requiredQuantity: z.number().int().positive(),
    bundlePriceHkd: z.number().nonnegative(),
  }),
]);

const PromoRuleSchema = z.object({
  id: z.number().int().positive(),
  code: z.string().trim().min(1).max(40),
  name: z.string().trim().min(1).max(160),
  priority: z.number().int().min(0).max(9999),
  stackable: z.boolean(),
  validFromIso: z.string().trim().optional(),
  validToIso: z.string().trim().optional(),
  targetSkus: z.array(z.string().trim().min(1)).optional(),
  targetCategoryC1: z.array(z.number().int().min(0)).optional(),
  minimumQuantity: z.number().nonnegative().optional(),
  minimumSubtotalHkd: z.number().nonnegative().optional(),
  action: PromoActionSchema,
});

const ActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("save_promotion_rules"),
    rules: z.array(PromoRuleSchema),
  }),
  z.object({
    action: z.literal("generate_coupons"),
    prefix: z.string().trim().max(16).default("CPN"),
    count: z.number().int().min(1).max(200),
    title: z.string().trim().max(120).default(""),
    faceValueHkd: z.number().nonnegative(),
    minSpendHkd: z.number().nonnegative().default(0),
    expiryDate: z.string().trim().min(4).max(10),
  }),
  z.object({
    action: z.literal("update_coupon_status"),
    code: z.string().trim().min(1).max(60),
    status: z.enum(["available", "issued", "redeemed", "voided"]),
  }),
  z.object({
    action: z.literal("bulk_import_products"),
    rows: z
      .array(
        z.object({
          barcode: z.string().trim().min(1).max(40),
          ubc: z.string().trim().max(40).optional(),
          nameZh: z.string().trim().min(1).max(200),
          nameEn: z.string().trim().max(200).optional(),
          legacyC1: z.number().int().min(0).max(999).optional(),
          legacyC1s1: z.number().int().min(0).max(999).optional(),
          legacyC2: z.number().int().min(0).max(99999).optional(),
          legacyC3: z.number().int().min(0).max(99999).optional(),
          sellPriceHkd: z.number().nonnegative().optional(),
          shelfLocation: z.string().trim().max(80).optional(),
          scheduledPriceHkd: z.number().nonnegative().nullable().optional(),
          scheduledPriceDate: z.string().trim().max(10).nullable().optional(),
          brand: z.string().trim().max(80).optional(),
          colorName: z.string().trim().max(80).optional(),
          sizeName: z.string().trim().max(80).optional(),
          remarks: z.string().trim().max(500).optional(),
        }),
      )
      .min(1)
      .max(2000),
  }),
  z.object({
    action: z.literal("apply_scheduled_prices"),
    asOfDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  }),
  z.object({
    action: z.literal("bulk_adjust_prices"),
    categoryC1: z.number().int().min(0).max(999).optional(),
    categoryC2: z.number().int().min(0).max(99999).optional(),
    categoryC3: z.number().int().min(0).max(99999).optional(),
    mode: z.enum(["percent", "amount", "schedule_percent"]),
    value: z.number().min(-99).max(1000000),
    effectiveDate: z.string().trim().max(10).optional(),
  }),
  z.object({
    action: z.literal("bulk_import_suppliers"),
    rows: z
      .array(
        z.object({
          legacyId: z.string().trim().min(1).max(32),
          nameZh: z.string().trim().min(1).max(160),
          nameEn: z.string().trim().max(160).optional(),
          phone: z.string().trim().max(40).optional(),
          phone2: z.string().trim().max(40).optional(),
          contactName: z.string().trim().max(120).optional(),
          email: z.string().trim().max(160).optional(),
          address: z.string().trim().max(300).optional(),
          remarks: z.string().trim().max(300).optional(),
        }),
      )
      .min(1)
      .max(500),
  }),
  z.object({
    action: z.literal("upsert_member_card"),
    customerId: z.number().int().positive(),
    cardNo: z.string().trim().min(1).max(40),
    active: z.boolean().optional(),
  }),
  z.object({
    action: z.literal("delete_member_card"),
    cardId: z.number().int().positive(),
  }),
  z.object({
    action: z.literal("save_allstat_favorite"),
    id: z.string().trim().max(80).optional(),
    name: z.string().trim().min(1).max(80),
    groupBy: z.string().trim().min(1).max(24),
    dateBucket: z.string().trim().min(1).max(16),
    scope: z.string().trim().min(1).max(16),
  }),
  z.object({
    action: z.literal("delete_allstat_favorite"),
    id: z.string().trim().min(1).max(80),
  }),
  z.object({
    action: z.literal("save_pos_params"),
    posParams: z.object({
      roundLevel: z.union([z.literal(0), z.literal(1), z.literal(2)]).optional().default(0),
      billItemRound: z.string().trim().max(16),
      billTotalRound: z.string().trim().max(16),
      allowNegStockSelling: z.boolean(),
      maxChgPriceAmt: z.number().nonnegative(),
      allowZeroDeposit: z.boolean(),
      cancelReasonMandatory: z.boolean(),
      discReasonMandatory: z.boolean(),
      messageToCustomerZh: z.string().max(160),
      messageToCustomerEn: z.string().max(160),
      defaultDeliveryDays: z.number().int().min(0).max(365),
      defaultDeliveryMode: z.enum(["deliver", "pickup"]),
      dePrintItemBill: z.boolean(),
      dePrintShopBills: z.boolean(),
      retentionDays: z.number().int().min(7).max(3650),
      authorityThresholds: z.object({
        showCost: z.number().int().min(1).max(5),
        cancelLine: z.number().int().min(1).max(5),
        issueInvoice: z.number().int().min(1).max(5),
        holdBill: z.number().int().min(1).max(5),
        vdaShowAmt: z.number().int().min(1).max(5),
        vdaShowCost: z.number().int().min(1).max(5),
      }),
      discountReasons: z.array(
        z.object({
          code: z.number().int().min(0),
          labelZh: z.string().trim().min(1).max(80),
          labelEn: z.string().trim().max(80),
          ratePct: z.number().min(0).max(100),
        }),
      ),
    }),
  }),
  z.object({
    action: z.literal("recalculate_costs"),
  }),
  z.object({
    action: z.literal("reload_interim_tables"),
  }),
  z.object({
    action: z.literal("trigger_backup"),
  }),
]);

const L5_ACTIONS = new Set([
  "save_pos_params",
  "recalculate_costs",
  "reload_interim_tables",
  "trigger_backup",
]);

export async function GET(request: Request) {
  const url = new URL(request.url);
  const section = url.searchParams.get("section") ?? "config";

  if (section === "config") {
    const auth = await requireAuthenticatedSession(1);
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const cfg = await getErunMaintConfig();
    if (auth.session.roleLevel < 4) {
      return NextResponse.json({ ...cfg, coupons: [] });
    }
    return NextResponse.json(cfg);
  }

  if (section === "customer_crm") {
    const auth = await requireAuthenticatedSession(1);
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const cid = Number(url.searchParams.get("customerId") ?? "");
    if (!Number.isInteger(cid) || cid <= 0) {
      return NextResponse.json({ error: "無效的 customerId" }, { status: 400 });
    }
    return NextResponse.json(await getCustomerCrmDetail(cid));
  }

  if (section === "validate_coupon") {
    const auth = await requireAuthenticatedSession(1);
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const code = url.searchParams.get("code") ?? "";
    const subtotal = Number(url.searchParams.get("subtotal") ?? "0");
    try {
      const res = await validateCouponForCart(code, Number.isFinite(subtotal) ? subtotal : 0);
      return NextResponse.json({ ok: true, coupon: res.coupon });
    } catch (err) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : "優惠券無效" },
        { status: 422 },
      );
    }
  }

  const auth = await requireAuthenticatedSession(4);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  if (section === "products_export") {
    return NextResponse.json({ items: await exportAllProductsForExcel() });
  }

  if (section === "technical") {
    const dbInfo = await getDatabaseMaintenanceInfo();
    return NextResponse.json({ ...dbInfo, backups: listBackupFiles() });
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
      case "save_promotion_rules":
        return NextResponse.json(await savePromotionRules(data.rules as unknown as Array<Record<string, unknown>>));
      case "generate_coupons":
        return NextResponse.json(await generateCouponsBatch(data));
      case "update_coupon_status":
        return NextResponse.json(await updateCouponStatus(data));
      case "bulk_import_products":
        return NextResponse.json(await bulkImportProducts(data.rows));
      case "apply_scheduled_prices":
        return NextResponse.json(await applyScheduledProductPrices(data.asOfDate ?? formatHktBusinessDate()));
      case "bulk_adjust_prices":
        return NextResponse.json(await bulkAdjustProductPrices(data));
      case "bulk_import_suppliers":
        return NextResponse.json(await bulkImportSuppliers(data.rows));
      case "upsert_member_card":
        return NextResponse.json(await upsertCustomerMemberCard(data));
      case "delete_member_card":
        return NextResponse.json(await deleteCustomerMemberCard(data.cardId));
      case "save_allstat_favorite":
        return NextResponse.json(await saveCustomAllStatFavorite(data));
      case "delete_allstat_favorite":
        return NextResponse.json(await deleteCustomAllStatFavorite(data.id));
      case "save_pos_params":
        return NextResponse.json(await saveErunPosParams(data.posParams));
      case "recalculate_costs":
        return NextResponse.json(await recalculateAverageCostsTx(auth.session.staffId));
      case "reload_interim_tables":
        return NextResponse.json(await reloadInterimTablesTx(auth.session.shopId, auth.session.staffId));
      case "trigger_backup": {
        const scriptPath = path.resolve(process.cwd(), "..", "..", "scripts", "backup-mysql.ps1");
        const fallbackPath = path.resolve(process.cwd(), "scripts", "backup-mysql.ps1");
        const targetScript = fs.existsSync(scriptPath) ? scriptPath : fallbackPath;
        if (!fs.existsSync(targetScript)) {
          return NextResponse.json({ error: `找不到備份腳本：${targetScript}` }, { status: 404 });
        }
        const env = { ...process.env };
        delete env.DATABASE_URL;
        delete env.MIGRATE_DATABASE_URL;
        const { stdout } = await execFileAsync(
          "powershell.exe",
          ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", targetScript],
          { env, timeout: 120_000, encoding: "utf8" },
        );
        return NextResponse.json({
          ok: true,
          output: stdout.trim(),
          backups: listBackupFiles(),
        });
      }
    }
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "操作失敗" },
      { status: 422 },
    );
  }
}
