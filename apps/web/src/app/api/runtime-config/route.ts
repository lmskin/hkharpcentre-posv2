import { NextResponse } from "next/server";
import {
  formatHktBusinessDate,
  getAppSettings,
  getDiscountPresets,
  getEffectivePermissionsForLevel,
  getErunMaintConfig,
  listBosMasterLookups,
  resolveActiveStoreContext,
  resolveOpeningFloatForDate,
} from "@hkharp/db";
import { requireAuthenticatedSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function GET() {
  const auth = await requireAuthenticatedSession(1);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const session = auth.session;
  const roleLevel = session.roleLevel;
  const storeContext = await resolveActiveStoreContext();
  const targetShopId = session.shopId || storeContext.shopId;
  const [erunCfg, lookups, rawSettings, discountPresets, effectivePermissions, openingFloat] = await Promise.all([
    getErunMaintConfig(),
    listBosMasterLookups(),
    getAppSettings(targetShopId),
    getDiscountPresets(),
    getEffectivePermissionsForLevel(roleLevel),
    resolveOpeningFloatForDate(targetShopId, formatHktBusinessDate()),
  ]);
  const { erun_coupons: _redactedCoupons, google_contacts: _redactedGc, ...settings } = rawSettings;
  const rawFx = (settings.fx_rates ?? {}) as { RMB?: unknown; USD?: unknown; updatedAtIso?: unknown };
  const rmbRate = Number(rawFx.RMB);
  const usdRate = Number(rawFx.USD);
  const fxRates = {
    HKD: 1,
    RMB: Number.isFinite(rmbRate) && rmbRate > 0 ? rmbRate : 0.92,
    USD: Number.isFinite(usdRate) && usdRate > 0 ? usdRate : 0.1285,
    updatedAtIso: typeof rawFx.updatedAtIso === "string" ? rawFx.updatedAtIso : null,
  };

  return NextResponse.json({
    posParams: erunCfg.posParams,
    crmSchema: erunCfg.crmSchema,
    promotionRules: erunCfg.promotionRules,
    activeCouponsCount: erunCfg.coupons.filter((c) => c.status === "available" || c.status === "issued").length,
    lookupPresets: lookups.presets,
    payMethods: lookups.payMethods,
    customerGrades: lookups.customerGrades,
    crmRules: lookups.crmRules,
    units: lookups.units,
    storeContext,
    printerConfig: settings.printers ?? null,
    fxRates,
    openingFloat,
    settings,
    discountPresets,
    effectivePermissions,
    roleLevel,
  });
}
