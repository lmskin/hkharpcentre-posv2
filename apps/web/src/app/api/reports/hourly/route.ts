import { NextResponse } from "next/server";
import { formatHktBusinessDate, getErunMaintConfig, getHourlySalesReport } from "@hkharp/db";
import { requireAuthenticatedSession } from "@/lib/session";

export async function GET(request: Request) {
  const auth = await requireAuthenticatedSession(1);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const erunCfg = await getErunMaintConfig().catch(() => null);
  const minLvl = Math.min(4, erunCfg?.posParams.authorityThresholds.vdaShowAmt ?? 3);
  if (auth.session.roleLevel < minLvl) {
    return NextResponse.json({ error: `權限不足（需要 L${minLvl}+ 才可查閱時報）` }, { status: 403 });
  }
  const date = new URL(request.url).searchParams.get("date") ?? formatHktBusinessDate();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return NextResponse.json({ error: "日期格式錯誤" }, { status: 400 });
  return NextResponse.json(await getHourlySalesReport(date, auth.session.shopId));
}
