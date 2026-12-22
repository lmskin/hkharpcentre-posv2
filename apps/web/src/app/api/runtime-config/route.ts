import { NextResponse } from "next/server";
import {
  getAppSettings,
  getDiscountPresets,
  getEffectivePermissionsForLevel,
  getErunMaintConfig,
  listBosMasterLookups,
  resolveActiveStoreContext,
} from "@hkharp/db";
import { getCurrentSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function GET() {
  const session = await getCurrentSession();
  const roleLevel = session?.roleLevel ?? 5;
  const [erunCfg, lookups, storeContext, settings, discountPresets, effectivePermissions] = await Promise.all([
    getErunMaintConfig(),
    listBosMasterLookups(),
    resolveActiveStoreContext(),
    getAppSettings(session?.shopId),
    getDiscountPresets(),
    getEffectivePermissionsForLevel(roleLevel),
  ]);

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
    settings,
    discountPresets,
    effectivePermissions,
    roleLevel,
  });
}
