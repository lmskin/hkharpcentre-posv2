"use client";

import { useEffect, useState } from "react";
import type { LegacyExcelReportId, LegacyReportDateBasis, LegacySheetReport } from "@hkharp/db";
import {
  currentBusinessDate,
  currentHktTimestamp,
  LegacyPrintFooter,
  reportBtn,
  reportInput,
} from "./ReportShell";

interface CategoryOpt {
  legacyC1: number;
  nameZh: string;
  nameEn: string;
}

const REPORT_MENU: ReadonlyArray<{
  id: LegacyExcelReportId;
  fileTitle: string;
  zhTitle: string;
}> = [
  { id: "daily_payment", fileTitle: "Daily Payment", zhTitle: "每日收款報表" },
  { id: "daily_sales_by_bill", fileTitle: "Daily Sales byBill", zhTitle: "每日銷售明細 (按單)" },
  { id: "payment_by_bill", fileTitle: "Payment by bill", zhTitle: "按單收款報表" },
  { id: "sales_with_product", fileTitle: "Sales with Product", zhTitle: "貨品銷售明細報表" },
  { id: "bill_check", fileTitle: "Bill Check", zhTitle: "貨品單據核對報表" },
  { id: "delivery", fileTitle: "Delivery", zhTitle: "送貨單報表" },
  { id: "delivery_address", fileTitle: "Delivery Address", zhTitle: "送貨地址列表" },
  { id: "delivery_detail_report", fileTitle: "Delivery Report", zhTitle: "送貨貨品明細報表" },
  { id: "harp_delivery", fileTitle: "Harp Delivery", zhTitle: "豎琴送貨明細報表" },
  { id: "deposit_report", fileTitle: "Deposit Report", zhTitle: "訂金及未完成訂單" },
  { id: "deposit_remark", fileTitle: "Deposit remark", zhTitle: "訂金收款備註" },
  { id: "monthly_sales", fileTitle: "Monthly Sales", zhTitle: "每月分類銷售量" },
  { id: "monthly_sales_by_cat", fileTitle: "Monthly Sales by Cat", zhTitle: "每月分類銷售額" },
  { id: "payment_with_remark", fileTitle: "Payment with remark", zhTitle: "收款連備註" },
  { id: "payout_report", fileTitle: "Payout Report", zhTitle: "門市支出 (Petty Cash)" },
  { id: "stock_quantity", fileTitle: "stock Quantity", zhTitle: "各店存貨數量" },
  { id: "stock_value", fileTitle: "Stock Value", zhTitle: "存貨價值報表" },
  { id: "stock_office", fileTitle: "Stock Office", zhTitle: "寫字樓/貨倉存貨" },
  { id: "txn_qty", fileTitle: "Transaction Qty", zhTitle: "交易數量樞紐報表" },
  { id: "txn_amt", fileTitle: "Transaction Amt", zhTitle: "交易金額樞紐報表" },
  { id: "txn_qty_by_shop", fileTitle: "Transaction Qty by shop", zhTitle: "各店交易數量報表" },
  { id: "txn_amt_by_shop", fileTitle: "Transaction Amt by shop", zhTitle: "各店交易金額報表" },
  { id: "yearly_sales", fileTitle: "Yearly Sales", zhTitle: "按年分類銷售毛利" },
];

function fmtCell(
  val: string | number | null | undefined,
  kind: LegacySheetReport["columns"][number]["kind"],
): string {
  if (val === null || val === undefined || val === "") return "";
  if (typeof val === "string") {
    if (kind === "dimension_date" && /^\d{4}-\d{2}-\d{2}$/.test(val)) {
      const [y, m, d] = val.split("-").map(Number);
      return `${y}/${m}/${d}`;
    }
    return val;
  }
  if (kind === "integer" || kind === "total_integer") {
    return new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(val);
  }
  return new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(val);
}

function monthRange(ym: string): { from: string; to: string } {
  const [y, m] = ym.split("-").map(Number);
  const lastDay = new Date(y!, m!, 0).getDate();
  return {
    from: `${ym}-01`,
    to: `${ym}-${String(lastDay).padStart(2, "0")}`,
  };
}

function shiftYm(ym: string, delta: number): string {
  const [y, m] = ym.split("-").map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1 + delta, 1));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function LegacyExcelReportsView({
  shopLabel = "Central(1)",
  categories = [],
}: {
  shopLabel?: string;
  categories?: CategoryOpt[];
}) {
  const today = currentBusinessDate();
  const [reportId, setReportId] = useState<LegacyExcelReportId>("daily_payment");
  const [fromDate, setFromDate] = useState(`${today.slice(0, 8)}01`);
  const [toDate, setToDate] = useState(today);
  const [dateBasis, setDateBasis] = useState<LegacyReportDateBasis>("fulfilled");
  const [categoryC1, setCategoryC1] = useState("");
  const [q, setQ] = useState("");
  const [showAllRows, setShowAllRows] = useState(false);
  const [data, setData] = useState<LegacySheetReport | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [tick, setTick] = useState(0);

  const isStockReport =
    reportId === "stock_quantity" || reportId === "stock_value" || reportId === "stock_office";
  const supportsCategoryFilter = isStockReport || reportId === "sales_with_product";
  const supportsSearchFilter =
    isStockReport ||
    reportId === "sales_with_product" ||
    reportId === "bill_check" ||
    reportId === "delivery_detail_report" ||
    reportId === "harp_delivery";
  const supportsBasis =
    reportId === "daily_payment" ||
    reportId === "deposit_remark" ||
    reportId === "payment_with_remark" ||
    reportId === "payment_by_bill";

  function buildQueryParams(format: "json" | "xlsx" = "json"): URLSearchParams {
    const sp = new URLSearchParams({
      report: reportId,
      from: fromDate,
      to: toDate,
      format,
    });
    if (supportsBasis) sp.set("dateBasis", dateBasis);
    if (supportsCategoryFilter && categoryC1 !== "") sp.set("categoryC1", categoryC1);
    if (supportsSearchFilter && q.trim()) sp.set("q", q.trim());
    return sp;
  }

  useEffect(() => {
    if (!isStockReport && fromDate > toDate) return;
    let active = true;
    setLoading(true);
    setShowAllRows(false);
    const sp = buildQueryParams("json");
    fetch(`/api/reports/legacy?${sp.toString()}`)
      .then(async (res) => {
        const body = (await res.json()) as LegacySheetReport & { error?: string };
        if (!res.ok) throw new Error(body.error ?? "未能讀取舊版報表");
        if (active) {
          setData(body);
          setError("");
        }
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : "未能讀取舊版報表");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reportId, fromDate, toDate, dateBasis, categoryC1, q, tick]);

  function handleDownloadXlsx() {
    const sp = buildQueryParams("xlsx");
    window.location.assign(`/api/reports/legacy?${sp.toString()}`);
  }

  const displayedRows =
    data && !showAllRows && data.rows.length > 500 ? data.rows.slice(0, 500) : (data?.rows ?? []);

  return (
    <div className="flex h-full min-h-0 flex-col bg-[#f0f0f0]">
      {/* Top toolbar */}
      <div className="print-hide flex flex-wrap items-center gap-2 border-b border-[#aca899] bg-[#f0f0f0] p-2 text-[12px]">
        {!isStockReport ? (
          <>
            <label>
              由
              <input
                type="date"
                value={fromDate}
                onChange={(e) => setFromDate(e.target.value)}
                className={`${reportInput} ml-1`}
              />
            </label>
            <label>
              至
              <input
                type="date"
                value={toDate}
                onChange={(e) => setToDate(e.target.value)}
                className={`${reportInput} ml-1`}
              />
            </label>
            <button
              type="button"
              onClick={() => {
                const r = monthRange(today.slice(0, 7));
                setFromDate(r.from);
                setToDate(today);
              }}
              className={reportBtn}
            >
              本月
            </button>
            <button
              type="button"
              onClick={() => {
                const prev = shiftYm(today.slice(0, 7), -1);
                const r = monthRange(prev);
                setFromDate(r.from);
                setToDate(r.to);
              }}
              className={reportBtn}
            >
              上月
            </button>
          </>
        ) : null}

        {supportsCategoryFilter ? (
          <label>
            主分類
            <select
              value={categoryC1}
              onChange={(e) => setCategoryC1(e.target.value)}
              className={`${reportInput} ml-1`}
            >
              <option value="">全部分類</option>
              {categories.map((c) => (
                <option key={c.legacyC1} value={String(c.legacyC1)}>
                  {c.legacyC1} - {c.nameEn || c.nameZh}
                </option>
              ))}
            </select>
          </label>
        ) : null}

        {supportsSearchFilter ? (
          <input
            type="text"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={reportId === "bill_check" ? "搜尋貨碼 / 條碼 / 貨品" : "搜尋條碼 / 貨品"}
            className={`${reportInput} w-44`}
          />
        ) : null}

        {supportsBasis ? (
          <label>
            日期基準
            <select
              value={dateBasis}
              onChange={(e) => setDateBasis(e.target.value as LegacyReportDateBasis)}
              className={`${reportInput} ml-1`}
            >
              <option value="fulfilled">以提貨/完成營業日 (舊版預設)</option>
              <option value="paid">以實際收款日</option>
              <option value="order">以開單日 (Order Date)</option>
            </select>
          </label>
        ) : null}

        <div className="ml-auto flex flex-wrap gap-1.5">
          <button type="button" onClick={() => setTick((n) => n + 1)} className={reportBtn}>
            執行查詢
          </button>
          <button
            type="button"
            disabled={!data || loading}
            onClick={handleDownloadXlsx}
            className="border border-[#1d6f42] bg-[#e6f4ea] px-3 py-1 text-[12px] font-bold text-[#135c33] hover:bg-[#d2ebd9] disabled:opacity-40"
          >
            匯出 Excel (.xlsx)
          </button>
          <button type="button" onClick={() => window.print()} className={reportBtn}>
            列印預覽
          </button>
        </div>
      </div>

      {error ? (
        <div className="print-hide bg-[#ffffe1] px-2 py-1 text-[12px] text-[#c00000]">
          系統訊息 - 053：{error}
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left 11-report selector list */}
        <aside
          aria-label="舊版標準報表選單"
          className="print-hide w-56 shrink-0 overflow-y-auto border-r border-[#aca899] bg-[#f4f4f2] p-1.5"
        >
          <div className="mb-1 border-b border-[#aca899] px-1.5 py-1 text-[11px] font-bold text-[#1d3f72]">
            舊版標準報表 ({REPORT_MENU.length} 份)
          </div>
          <div className="space-y-1">
            {REPORT_MENU.map((item) => {
              const active = reportId === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setReportId(item.id)}
                  className={`block w-full border px-2 py-1.5 text-left text-[11px] leading-tight ${
                    active
                      ? "border-[#316ac5] bg-[#316ac5] font-bold text-white"
                      : "border-[#c8c8c0] bg-white text-black hover:bg-[#e5e1d5]"
                  }`}
                >
                  <div className="font-mono text-[11px]">{item.fileTitle}</div>
                  <div className={`mt-0.5 text-[10px] ${active ? "text-[#e6efff]" : "text-[#555]"}`}>
                    {item.zhTitle}
                  </div>
                </button>
              );
            })}
          </div>
        </aside>

        {/* Main legacy Excel-styled sheet canvas */}
        <div className="legacy-report-scroll min-h-0 flex-1 overflow-auto bg-white">
          <div className="flex min-h-full flex-col bg-white text-black">
            <div className="flex flex-wrap items-center justify-between border-b border-[#d4d0c8] bg-[#fafcff] px-3 py-1.5 text-[11px]">
              <span className="font-bold text-[#1d3f72]">
                HONG KONG HARP CENTRE · 店舖: {shopLabel} · {data?.titleZh ?? ""}
              </span>
              <span suppressHydrationWarning className="font-mono text-[#333]">
                編印 Printed: {currentHktTimestamp()}
              </span>
            </div>

            {loading && !data ? (
              <div className="p-8 text-center text-[12px] text-[#444]">讀取舊版報表中…</div>
            ) : data ? (
              <div
                className="flex-1 p-3"
                style={{ fontFamily: "'Times New Roman', 'PMingLiU', 'Microsoft JhengHei', serif" }}
              >
                <div className="text-[12px] leading-5 text-black">{data.headerLine1}</div>
                <div className="mb-3 text-[12px] leading-5 text-black">{data.headerLine2}</div>

                <table className="legacy-report-table w-full border-collapse text-[12px] text-black">
                  <thead>
                    <tr>
                      {data.columns.map((col) => (
                        <th
                          key={col.key}
                          className={`border border-[#b8b8d8] bg-[#ccccff] px-2 py-1 font-bold text-black ${
                            col.align === "right" ? "text-right" : "text-left"
                          }`}
                        >
                          {col.label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {displayedRows.map((row, rIdx) => (
                      <tr key={rIdx}>
                        {data.columns.map((col, cIdx) => {
                          const raw = row[cIdx];
                          const isDim = col.kind === "dimension" || col.kind === "dimension_date";
                          const isTotal = col.kind === "total_currency" || col.kind === "total_integer";
                          const bgClass = isDim
                            ? "bg-[#ccccff]"
                            : isTotal
                              ? "bg-[#e0ffe0] font-bold"
                              : "bg-white";
                          return (
                            <td
                              key={col.key}
                              className={`border border-[#d8d8e0] px-2 py-0.5 ${bgClass} ${
                                col.align === "right" ? "text-right" : "text-left"
                              }`}
                            >
                              {fmtCell(raw, col.kind)}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                    {data.rows.length === 0 ? (
                      <tr>
                        <td
                          colSpan={data.columns.length}
                          className="border border-[#d8d8e0] p-6 text-center text-[#666]"
                        >
                          此期間及條件下暫無報表資料
                        </td>
                      </tr>
                    ) : null}
                  </tbody>
                  <tfoot>
                    <tr>
                      {data.columns.map((col, cIdx) => {
                        const raw = data.grandTotalRow[cIdx];
                        return (
                          <td
                            key={col.key}
                            className={`border border-[#a8cca8] bg-[#e0ffe0] px-2 py-1 font-bold text-black ${
                              col.align === "right" ? "text-right" : "text-left"
                            }`}
                          >
                            {fmtCell(raw, col.kind)}
                          </td>
                        );
                      })}
                    </tr>
                  </tfoot>
                </table>

                {data.rows.length > 500 && !showAllRows ? (
                  <div className="print-hide mt-2 flex items-center justify-between border border-[#aca899] bg-[#ffffe1] px-3 py-1.5 text-[11px]">
                    <span>
                      為保持瀏覽流暢，畫面顯示前 500 筆（共 {data.rows.length} 筆；匯出 Excel 包含全部{" "}
                      {data.rows.length} 筆）。
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowAllRows(true)}
                      className="border border-[#7f9db9] bg-white px-2.5 py-0.5 font-bold hover:bg-[#e5e1d5]"
                    >
                      顯示全部 {data.rows.length} 筆
                    </button>
                  </div>
                ) : null}
              </div>
            ) : null}

            <LegacyPrintFooter recordCount={data?.rows.length} />
          </div>
        </div>
      </div>
    </div>
  );
}
