import { NextResponse } from "next/server";
import { formatHktBusinessDate, getLegacyDayEndBundle, resolveActiveStoreContext } from "@hkharp/db";
import { requireAuthenticatedSession } from "@/lib/session";

export async function GET(request: Request) {
  const auth = await requireAuthenticatedSession(1);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const sp = new URL(request.url).searchParams;
  const businessDate = sp.get("date") ?? formatHktBusinessDate();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(businessDate)) {
    return NextResponse.json({ error: "日期格式錯誤" }, { status: 400 });
  }

  const storeCtx = await resolveActiveStoreContext();
  const bundle = await getLegacyDayEndBundle({
    businessDate,
    shopId: auth.session.shopId || storeCtx.shopId,
    terminalId: storeCtx.terminalId,
    staffName: auth.session.displayName,
    staffCode: auth.session.legacyId || String(auth.session.staffId),
  });

  return NextResponse.json(bundle);
}
