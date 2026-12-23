import { redirect } from "next/navigation";
import { getErunMaintConfig, hasRolePermission } from "@hkharp/db";
import { LegacyReportCenter, type ReportCenterTab } from "@/components/reports/LegacyReportCenter";
import { getCurrentSession, isAuthRequired } from "@/lib/session";

const ALLOWED_TABS = new Set<ReportCenterTab>([
  "legacy_excel",
  "dayend_pack",
  "hourly",
  "shift",
  "items",
  "history",
  "allstat",
  "cost",
  "stock_val",
  "movement",
  "check_ledger",
  "office_tx",
  "stats",
  "office31",
]);

export default async function ReportsBackOfficePage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>;
}) {
  const session = await getCurrentSession();
  if (!session && isAuthRequired()) {
    redirect("/login?next=/backoffice/reports");
  }
  const sp = await searchParams;
  const roleLevel = session?.roleLevel ?? 5;
  const [erunCfg, permViewCost] = await Promise.all([
    getErunMaintConfig().catch(() => null),
    hasRolePermission(roleLevel, "VIEW_COST"),
  ]);
  const minCostLevel = erunCfg?.posParams.authorityThresholds.vdaShowCost ?? 4;
  const hideCostTab = !(permViewCost && roleLevel >= minCostLevel);
  const requestedTab = sp.tab as ReportCenterTab | undefined;
  const initialTab: ReportCenterTab =
    requestedTab && ALLOWED_TABS.has(requestedTab) && !(hideCostTab && requestedTab === "cost")
      ? requestedTab
      : "legacy_excel";

  return <LegacyReportCenter mode="page" initialTab={initialTab} hideCostTab={hideCostTab} />;
}
