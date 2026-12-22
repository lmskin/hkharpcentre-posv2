import { NextResponse } from "next/server";
import {
  formatHktBusinessDate,
  getLegacySheetReport,
  type LegacyExcelReportId,
  type LegacyReportDateBasis,
} from "@hkharp/db";
import { buildLegacyXlsxBuffer } from "@/lib/legacy-xlsx";
import { requireAuthenticatedSession } from "@/lib/session";

const ALLOWED_REPORTS = new Set<LegacyExcelReportId>([
  "daily_payment",
  "daily_sales_by_bill",
  "delivery",
  "deposit_report",
  "deposit_remark",
  "monthly_sales",
  "monthly_sales_by_cat",
  "payment_with_remark",
  "payout_report",
  "stock_quantity",
  "stock_value",
  "stock_office",
  "yearly_sales",
  "sales_with_product",
  "delivery_address",
  "txn_qty",
  "txn_amt",
  "txn_qty_by_shop",
  "txn_amt_by_shop",
  "delivery_detail_report",
  "harp_delivery",
  "bill_check",
  "payment_by_bill",
]);

const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;

export async function GET(request: Request) {
  const auth = await requireAuthenticatedSession(4);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const sp = new URL(request.url).searchParams;
  const rawReport = sp.get("report") as LegacyExcelReportId | null;
  if (!rawReport || !ALLOWED_REPORTS.has(rawReport)) {
    return NextResponse.json({ error: "無效的舊版報表代碼" }, { status: 400 });
  }

  const today = formatHktBusinessDate();
  const fromDate = sp.get("from") || `${today.slice(0, 8)}01`;
  const toDate = sp.get("to") || today;
  if (!YMD_RE.test(fromDate) || !YMD_RE.test(toDate)) {
    return NextResponse.json({ error: "日期格式錯誤" }, { status: 400 });
  }

  const rawBasis = sp.get("dateBasis");
  const dateBasis: LegacyReportDateBasis | undefined =
    rawBasis === "fulfilled" || rawBasis === "paid" || rawBasis === "order" ? rawBasis : undefined;

  const rawC1 = sp.get("categoryC1");
  const categoryC1 = rawC1 && /^\d+$/.test(rawC1) ? Number(rawC1) : undefined;
  const q = sp.get("q") ?? undefined;
  const format = sp.get("format") === "xlsx" ? "xlsx" : "json";

  const sheet = await getLegacySheetReport({
    reportId: rawReport,
    fromDate,
    toDate,
    shopId: auth.session.shopId,
    dateBasis,
    categoryC1,
    q,
  });

  if (format === "xlsx") {
    const buf = buildLegacyXlsxBuffer(sheet);
    return new NextResponse(new Uint8Array(buf), {
      status: 200,
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${sheet.fileBaseName}.xlsx"`,
        "Cache-Control": "no-store",
      },
    });
  }

  return NextResponse.json(sheet);
}
