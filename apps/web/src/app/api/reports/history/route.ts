import { NextResponse } from "next/server";
import {
  formatHktBusinessDate,
  getErunMaintConfig,
  getHistoricalSalesReport,
  type HistoryGranularity,
} from "@hkharp/db";
import { requireAuthenticatedSession } from "@/lib/session";

const ALLOWED_GRANULARITY: HistoryGranularity[] = ["day", "week", "month", "quarter", "year", "weekday"];

export async function GET(request: Request) {
  const auth = await requireAuthenticatedSession(1);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const erunCfg = await getErunMaintConfig().catch(() => null);
  const minLvl = Math.min(4, erunCfg?.posParams.authorityThresholds.vdaShowAmt ?? 3);
  if (auth.session.roleLevel < minLvl) {
    return NextResponse.json({ error: `權限不足（需要 L${minLvl}+ 才可查閱歷史數據）` }, { status: 403 });
  }
  const params = new URL(request.url).searchParams;
  const today = formatHktBusinessDate();
  const from = params.get("from") ?? `${today.slice(0, 8)}01`;
  const to = params.get("to") ?? today;
  if (![from, to].every((date) => /^\d{4}-\d{2}-\d{2}$/.test(date)) || from > to) {
    return NextResponse.json({ error: "日期範圍錯誤" }, { status: 400 });
  }
  const rawGran = params.get("granularity") ?? "day";
  const granularity = ALLOWED_GRANULARITY.includes(rawGran as HistoryGranularity)
    ? (rawGran as HistoryGranularity)
    : "day";
  return NextResponse.json(await getHistoricalSalesReport(from, to, auth.session.shopId, granularity));
}
