import { NextResponse } from "next/server";
import { formatHktBusinessDate, getErunMaintConfig, getItemSalesReport, hasRolePermission } from "@hkharp/db";
import { requireAuthenticatedSession } from "@/lib/session";

export async function GET(request: Request) {
  const auth = await requireAuthenticatedSession(1);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const [erunCfg, permCost] = await Promise.all([
    getErunMaintConfig().catch(() => null),
    hasRolePermission(auth.session.roleLevel, "VIEW_COST"),
  ]);
  const minLvl = Math.min(4, erunCfg?.posParams.authorityThresholds.vdaShowAmt ?? 3);
  if (auth.session.roleLevel < minLvl) {
    return NextResponse.json({ error: `權限不足（需要 L${minLvl}+ 才可查閱項報）` }, { status: 403 });
  }
  const params = new URL(request.url).searchParams;
  const today = formatHktBusinessDate();
  const date = params.get("from") ?? params.get("date") ?? today;
  const toDate = params.get("to") ?? date;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{4}-\d{2}-\d{2}$/.test(toDate) || date > toDate) {
    return NextResponse.json({ error: "日期格式錯誤" }, { status: 400 });
  }
  const rawC1 = params.get("categoryC1");
  const categoryC1 = rawC1 && /^\d+$/.test(rawC1) ? Number(rawC1) : undefined;
  const q = params.get("q") ?? undefined;
  const rep = await getItemSalesReport(date, auth.session.shopId, { toDate, categoryC1, q });
  const canViewCost = permCost && auth.session.roleLevel >= (erunCfg?.posParams.authorityThresholds.vdaShowCost ?? 4);
  if (!canViewCost) {
    return NextResponse.json({
      ...rep,
      totalCostAvHkd: 0,
      totalMarginAvHkd: 0,
      totalMarginAvPct: 0,
      items: rep.items.map((it) => ({ ...it, costAvHkd: 0, marginAvHkd: 0, marginAvPct: 0 })),
    });
  }
  return NextResponse.json(rep);
}
