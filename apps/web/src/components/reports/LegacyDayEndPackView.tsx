"use client";

import { useEffect, useState } from "react";
import type { DayEndScopeReport, LegacyDayEndBundle } from "@hkharp/db";
import { HarpCentreLogo } from "@/components/LegacyIcons";
import { currentBusinessDate, downloadMultiSheetExcelFile, reportBtn, reportInput } from "./ReportShell";
import type { ExcelCell, ExcelSheetInput } from "@/lib/excel-export";

type DocFilter = "all" | "m1s_simple" | "m1s_full" | "m1s_items" | "shop_full" | "shop_simple" | "shop_items";

const DOC_TABS: ReadonlyArray<{ id: DocFilter; label: string }> = [
  { id: "all", label: "全部 6 份 (整套預覽/列印)" },
  { id: "m1s_simple", label: "1. 簡單日結報表 (M1S)" },
  { id: "m1s_full", label: "2. 清機日結(M1S)" },
  { id: "m1s_items", label: "3. 銷售數量 (M1S)" },
  { id: "shop_full", label: "4. 時計 (全舖)" },
  { id: "shop_simple", label: "5. 簡單日結報表 (全舖)" },
  { id: "shop_items", label: "6. 銷售數量 (全舖)" },
];

function fmt1(n: number): string {
  return new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  }).format(n);
}

function fmt1Plain(n: number): string {
  return n.toFixed(1);
}

function fmtParen1(n: number): string {
  return `(${fmt1(Math.abs(n))} )`;
}

function SimpleDayEndSheet({
  bundle,
  scopeReport,
  pageBreak = false,
}: {
  bundle: LegacyDayEndBundle;
  scopeReport: DayEndScopeReport;
  pageBreak?: boolean;
}) {
  const s = scopeReport.simpleSummary;
  return (
    <div
      className={`mx-auto w-[720px] max-w-full bg-white px-8 py-6 text-[13px] text-black shadow-sm print:w-full print:px-2 print:py-2 print:shadow-none ${
        pageBreak ? "legacy-dayend-page-break" : ""
      }`}
      style={{ fontFamily: "'Microsoft JhengHei', 'PMingLiU', Tahoma, sans-serif" }}
    >
      <div className="text-center text-[18px]">Hong Kong Harp Centre</div>
      <div className="mt-1 text-center text-[17px]">{bundle.shopLabel}</div>
      <div className="mt-3 text-center text-[12px] font-bold">簡單日結報表</div>

      <div className="mt-3 flex justify-between text-[12px]">
        <span>{s.dateFormattedEn}</span>
        <span>{scopeReport.scopeLabel}</span>
        <span>{bundle.staffName}</span>
      </div>
      <div className="mt-1 border-t border-black" />

      <div className="mt-4 grid grid-cols-2 gap-12">
        {/* Left Summary */}
        <div className="flex flex-col justify-between">
          <div>
            <div className="flex justify-between">
              <span>總銷售收入</span>
              <span className="font-mono">{fmt1(s.totalSalesIncomeHkd)}</span>
            </div>
            <div className="mt-0.5 flex justify-between">
              <span>+ 訂金</span>
              <span className="font-mono">{fmt1(s.newDepositsHkd)}</span>
            </div>
            <div className="my-5 border-t border-black" />
            <div className="flex justify-between">
              <span>金額</span>
              <span className="font-mono">{fmt1(s.subTotalHkd)}</span>
            </div>
            <div className="mt-0.5 flex justify-between">
              <span>- 前付訂金</span>
              <span className="font-mono">{fmtParen1(s.priorDepositsAppliedHkd)}</span>
            </div>
            {s.unpaidCompletedHkd > 0 ? (
              <div className="mt-0.5 flex justify-between">
                <span>- 未收尾數</span>
                <span className="font-mono">{fmtParen1(s.unpaidCompletedHkd)}</span>
              </div>
            ) : null}
            <div className="mt-5 flex justify-between">
              <span>- 其他支出</span>
              <span className="font-mono">{fmtParen1(s.otherExpensesHkd)}</span>
            </div>
          </div>
        </div>

        {/* Right Payment Breakdown */}
        <div>
          <div className="space-y-0.5">
            {s.tenders.map((t) => (
              <div key={t.code} className="grid grid-cols-[1fr_48px_90px] items-baseline">
                <span>{t.label}</span>
                <span className="text-right font-mono">{t.txCount > 0 ? t.txCount : "-"}</span>
                <span className="text-right font-mono">
                  {t.isDlyBal || t.amountHkd === null ? "-" : fmt1(t.amountHkd)}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="mt-4 border-t border-black pt-2">
        <div className="grid grid-cols-2 gap-12">
          <div>
            <div className="flex justify-between font-bold">
              <span>總金額</span>
              <span className="font-mono">${fmt1(s.netTotalHkd)}</span>
            </div>
            <div className="mt-0.5 flex justify-between">
              <span>數量:</span>
              <span className="font-mono">{s.totalItemQty}</span>
            </div>
          </div>
          <div>
            <div className="flex justify-between font-bold">
              <span>總金額</span>
              <span className="font-mono">${fmt1(s.netTotalHkd)}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function FullDayEndSheet({
  bundle,
  scopeReport,
  pageBreak = false,
}: {
  bundle: LegacyDayEndBundle;
  scopeReport: DayEndScopeReport;
  pageBreak?: boolean;
}) {
  const f = scopeReport.fullDayEnd;
  const cd = f.cashDrawer;
  const ba = f.businessAccount;
  const os = f.orderStats;
  const isM1s = scopeReport.scope === "m1s";

  return (
    <div
      className={`mx-auto w-[720px] max-w-full bg-white px-8 py-6 text-[12px] text-black shadow-sm print:w-full print:px-2 print:py-2 print:shadow-none ${
        pageBreak ? "legacy-dayend-page-break" : ""
      }`}
      style={{ fontFamily: "'Microsoft JhengHei', 'PMingLiU', Tahoma, sans-serif" }}
    >
      <HarpCentreLogo compact />
      <div className="mt-1 text-center text-[17px]">{bundle.shopLabel}</div>
      <div className="mt-2 text-center text-[13px] font-bold">{f.title}</div>

      <div className="mt-2 flex justify-between text-[12px]">
        <span>{f.dateSlash}</span>
        <span>{scopeReport.scopeLabel}</span>
        <span>{bundle.staffName}</span>
      </div>
      <div className="mt-1 border-t border-black" />

      {/* Hourly breakdown */}
      <div className="mt-2 grid grid-cols-[1fr_90px_140px] text-[12px]">
        <span className="underline">時間</span>
        <span className="text-right underline">單數*</span>
        <span className="text-right underline">金額</span>
      </div>

      <div className="mt-1 space-y-2.5 font-mono text-[12px]">
        {f.hourlyBands.map((band, bIdx) => (
          <div key={bIdx}>
            {band.rows.map((r) => (
              <div key={r.hourLabel} className="grid grid-cols-[1fr_90px_140px]">
                <span>{r.hourLabel}</span>
                <span className="text-right">{r.billCount}</span>
                <span className="text-right">{fmt1(r.amountHkd)}</span>
              </div>
            ))}
            <div className="mt-0.5 grid grid-cols-[1fr_90px_140px]">
              <span />
              <span className="border-t border-dashed border-black text-right">{band.subBillCount}</span>
              <span className="ml-8 border-t border-dashed border-black text-right">{fmt1(band.subAmountHkd)}</span>
            </div>
          </div>
        ))}
      </div>

      <div className="mt-3 grid grid-cols-[1fr_90px_140px] items-baseline font-bold">
        <span>總銷售收入</span>
        <span className="border-t border-dashed border-black border-b-4 border-b-black pb-0.5 text-right font-mono" style={{ borderBottomStyle: "double" }}>
          {f.totalSalesBillCount}
        </span>
        <span className="ml-8 border-t border-dashed border-black border-b-4 border-b-black pb-0.5 text-right font-mono" style={{ borderBottomStyle: "double" }}>
          ${fmt1(f.totalSalesIncomeHkd)}
        </span>
      </div>
      <div className="mt-2 text-[10px]">* 含稅款/退售</div>

      {/* 銀櫃賬 */}
      <div className="mt-5">
        <div className="text-[13px] font-bold underline">銀櫃賬(Cash值)</div>
        <div className="mt-1.5 flex justify-between">
          <span>銀頭</span>
          <span className="font-mono">{fmt1(cd.openingFloatHkd)}</span>
        </div>
        <div className="flex justify-between">
          <span>Cash收入</span>
          <span className="font-mono">{fmt1(cd.cashIncomeHkd)}</span>
        </div>
        <div className="mt-0.5 flex justify-between font-bold">
          <span>銀櫃內Cash</span>
          <span className="w-28 border-t border-dashed border-black text-right font-mono">
            {fmt1(cd.drawerCashHkd)}
          </span>
        </div>

        <div className="mt-2">收入</div>
        <div className="grid grid-cols-[200px_100px_1fr_140px] text-[11px]">
          <span className="underline">付款方法</span>
          <span className="underline">貨幣</span>
          <span className="text-right underline">單#</span>
          <span className="text-right underline">Cash值</span>
        </div>
        <div className="mt-0.5 space-y-0.5 font-mono">
          {cd.activeTenders.map((t) => (
            <div key={t.label} className="grid grid-cols-[200px_100px_1fr_140px]">
              <span className="font-sans">+ {t.label}</span>
              <span />
              <span className="text-right">{t.txCount}</span>
              <span className="text-right font-bold">{fmt1(t.amountHkd)}</span>
            </div>
          ))}
        </div>
        <div className="mt-1 flex justify-between font-bold">
          <span>款項收入</span>
          <span className="w-28 border-t border-dashed border-black border-b-4 pb-0.5 text-right font-mono" style={{ borderBottomStyle: "double" }}>
            {fmt1(cd.totalCollectedHkd)}
          </span>
        </div>

        <div className="mt-2 flex justify-between">
          <span>總銀櫃數</span>
          <span className="font-mono">{fmt1(cd.totalDrawerCountHkd)}</span>
        </div>
        {isM1s ? (
          <>
            <div className="mt-0.5 flex justify-between">
              <span>+ 補差</span>
              <span className="w-28 border-t-4 border-black pt-0.5 text-right font-mono" style={{ borderTopStyle: "double" }}>
                {fmt1(cd.varianceHkd)}
              </span>
            </div>
            <div className="flex justify-between">
              <span>- 非現金(咭數..)</span>
              <span className="font-mono">{fmt1(cd.nonCashHkd)}</span>
            </div>
            <div className="grid grid-cols-[200px_1fr_140px]">
              <span>- 入銀行</span>
              <span>Cash</span>
              <span className="text-right font-mono">{fmt1(cd.bankInCashHkd)}</span>
            </div>
            <div className="mt-0.5 flex justify-between font-bold">
              <span>= 下更銀頭</span>
              <span className="w-28 border-t border-dashed border-black border-b-4 pb-0.5 text-right font-mono" style={{ borderBottomStyle: "double" }}>
                {fmt1(cd.nextFloatHkd)}
              </span>
            </div>
            <div className="mt-3 grid grid-cols-[200px_1fr_140px] text-[11px]">
              <span />
              <span className="text-right underline">銀碼</span>
              <span className="text-right underline">誤差</span>
            </div>
            <div className="grid grid-cols-[200px_1fr_140px] font-mono text-[11px]">
              <span className="font-sans">第一次數實</span>
              <span className="text-right">{fmt1(cd.firstCountHkd)}</span>
              <span className="text-right">{fmt1(cd.varianceHkd)}</span>
            </div>
            <div className="grid grid-cols-[200px_1fr_140px] font-mono text-[11px]">
              <span className="font-sans">第二次數實</span>
              <span className="text-right">{fmt1(cd.secondCountHkd)}</span>
              <span className="text-right">{fmt1(cd.varianceHkd)}</span>
            </div>
          </>
        ) : null}
      </div>

      {/* 營業賬 */}
      <div className="mt-6">
        <div className="text-[13px] font-bold underline">營業賬</div>
        <div className="mt-1.5 flex justify-between">
          <span>+ 銷售額</span>
          <span className="font-mono">{fmt1(ba.grossSalesHkd)}</span>
        </div>
        <div className="grid grid-cols-[200px_1fr_140px]">
          <span>- 項折</span>
          <span className="text-center font-mono">{ba.itemDiscountCount}</span>
          <span className="text-right font-mono">{fmtParen1(ba.itemDiscountHkd)}</span>
        </div>
        <div className="mt-0.5 flex justify-between font-bold">
          <span>= 淨銷售</span>
          <span className="w-24 border-t border-dashed border-black text-right font-mono">
            {fmt1(ba.netSalesAfterItemDiscHkd)}
          </span>
        </div>
        <div className="grid grid-cols-[200px_1fr_140px]">
          <span>- 單折</span>
          <span className="text-center font-mono">{ba.billDiscountCount}</span>
          <span className="text-right font-mono">{fmtParen1(ba.billDiscountHkd)}</span>
        </div>
        <div className="mt-0.5 flex justify-between font-bold">
          <span>= 總銷售收入</span>
          <span className="w-24 border-t border-dashed border-black text-right font-mono">
            {fmt1(ba.totalSalesIncomeHkd)}
          </span>
        </div>
        <div className="mt-2 flex justify-between font-bold">
          <span>= 營業額</span>
          <span className="w-24 border-t border-dashed border-black border-b-4 pb-0.5 text-right font-mono" style={{ borderBottomStyle: "double" }}>
            {fmt1(ba.totalSalesIncomeHkd)}
          </span>
        </div>

        <div className="mt-3 flex justify-between font-bold">
          <span>總銷售收入</span>
          <span className="font-mono">{fmt1(ba.totalSalesIncomeHkd)}</span>
        </div>
        <div className="mt-1 flex justify-between">
          <span>+ 訂金</span>
          <span className="font-mono">{fmt1(ba.newDepositsHkd)}</span>
        </div>
        <div className="flex justify-between">
          <span>- 前付訂金</span>
          <span className="font-mono">{fmtParen1(ba.priorDepositsAppliedHkd)}</span>
        </div>
        <div className="flex justify-between">
          <span>+ 多付/撻訂收入</span>
          <span className="font-mono">{fmt1(ba.overpayForfeitHkd)}</span>
        </div>
        <div className="grid grid-cols-[200px_1fr_140px]">
          <span>+ 其他收入</span>
          <span className="text-center font-mono">{ba.otherIncomeCount}</span>
          <span className="text-right font-mono">{fmt1(ba.otherIncomeHkd)}</span>
        </div>
        <div className="grid grid-cols-[200px_1fr_140px]">
          <span>- 其他支出</span>
          <span className="text-center font-mono">{ba.otherExpenseCount}</span>
          <span className="text-right font-mono">{fmtParen1(ba.otherExpenseHkd)}</span>
        </div>
        <div className="mt-1 flex justify-between font-bold">
          <span>總收入</span>
          <span className="w-28 border-t border-dashed border-black border-b-4 pb-0.5 text-right font-mono" style={{ borderBottomStyle: "double" }}>
            {fmt1(ba.totalIncomeHkd)}
          </span>
        </div>
      </div>

      {/* 訂單統計 */}
      <div className="mt-6">
        <div className="text-[13px] font-bold underline">訂單統計</div>
        <div className="mt-1.5 space-y-0.5">
          <div className="grid grid-cols-[200px_1fr_140px]">
            <span>新單總數</span>
            <span className="text-center font-mono">{os.newOrdersTotal.count}</span>
            <span className="text-right font-mono">{fmt1(os.newOrdersTotal.amountHkd)}</span>
          </div>
          <div className="grid grid-cols-[200px_1fr_140px]">
            <span>- 新單(已完成)</span>
            <span className="text-center font-mono">{os.newOrdersCompleted.count}</span>
            <span className="text-right font-mono">{fmt1(os.newOrdersCompleted.amountHkd)}</span>
          </div>
          <div className="grid grid-cols-[200px_1fr_140px]">
            <span>= 新單(未完成)</span>
            <span className="mx-auto w-12 border-t border-dashed border-black text-center font-mono">
              {os.newOrdersPending.count}
            </span>
            <span className="ml-8 border-t border-dashed border-black text-right font-mono">
              {fmt1(os.newOrdersPending.amountHkd)}
            </span>
          </div>
          <div className="grid grid-cols-[200px_1fr_140px]">
            <span>- 新單落訂</span>
            <span />
            <span className="text-right font-mono">{fmtParen1(os.newOrdersDepositPaidHkd)}</span>
          </div>
          <div className="grid grid-cols-[200px_1fr_140px]">
            <span>= 新單尾數</span>
            <span className="mx-auto w-12 border-t border-dashed border-black text-center font-mono">
              {os.newOrdersPending.count}
            </span>
            <span className="ml-8 border-t border-dashed border-black text-right font-mono">
              {fmt1(os.newOrdersBalanceHkd)}
            </span>
          </div>

          <div className="pt-2 grid grid-cols-[200px_1fr_140px]">
            <span>舊單總數</span>
            <span className="text-center font-mono">{os.oldOrdersTotal.count}</span>
            <span className="text-right font-mono">{fmt1(os.oldOrdersTotal.amountHkd)}</span>
          </div>
          <div className="grid grid-cols-[200px_1fr_140px]">
            <span>- 舊單(完成)</span>
            <span className="text-center font-mono">{os.oldOrdersCompleted.count}</span>
            <span className="text-right font-mono">{fmt1(os.oldOrdersCompleted.amountHkd)}</span>
          </div>
          <div className="grid grid-cols-[200px_1fr_140px]">
            <span>= 舊單(未完成)</span>
            <span className="mx-auto w-12 border-t border-dashed border-black text-center font-mono">
              {os.oldOrdersPending.count}
            </span>
            <span className="ml-8 border-t border-dashed border-black text-right font-mono">
              {fmt1(os.oldOrdersPending.amountHkd)}
            </span>
          </div>
          <div className="grid grid-cols-[200px_1fr_140px]">
            <span>- 舊單訂</span>
            <span />
            <span className="text-right font-mono">{fmtParen1(os.oldOrdersDepositPaidHkd)}</span>
          </div>
          <div className="grid grid-cols-[200px_1fr_140px]">
            <span>= 舊單尾數</span>
            <span className="mx-auto w-12 border-t border-dashed border-black text-center font-mono">
              {os.oldOrdersPending.count}
            </span>
            <span className="ml-8 border-t border-dashed border-black text-right font-mono">
              {fmt1(os.oldOrdersBalanceHkd)}
            </span>
          </div>
          <div className="grid grid-cols-[200px_1fr_140px] font-bold">
            <span>尾數總額</span>
            <span className="mx-auto w-12 border-t border-dashed border-black border-b-4 pb-0.5 text-center font-mono" style={{ borderBottomStyle: "double" }}>
              {os.totalBalance.count}
            </span>
            <span className="ml-8 border-t border-dashed border-black border-b-4 pb-0.5 text-right font-mono" style={{ borderBottomStyle: "double" }}>
              {fmt1(os.totalBalance.amountHkd)}
            </span>
          </div>
        </div>
      </div>

      {/* 優惠統計 & 其他營業資訊 */}
      <div className="mt-5 text-[13px] font-bold underline">優惠統計</div>
      <div className="mt-4 text-[13px] font-bold underline">其他營業資訊</div>
      <div className="mt-1.5 space-y-0.5 text-[12px]">
        <div className="grid grid-cols-[200px_1fr_140px]">
          <span>單折總額</span>
          <span className="text-center font-mono">{f.otherInfo.billDiscountTotal.count}</span>
          <span className="text-right font-mono">{fmt1(f.otherInfo.billDiscountTotal.amountHkd)}</span>
        </div>
        <div className="mt-2 grid grid-cols-[200px_1fr_140px]">
          <span>全單取消</span>
          <span className="text-center font-mono">{f.otherInfo.cancelledBills.count}</span>
          <span className="text-right font-mono">{fmt1(f.otherInfo.cancelledBills.amountHkd)}</span>
        </div>
        <div className="grid grid-cols-[200px_1fr_140px]">
          <span>項目取消</span>
          <span className="text-center font-mono">{f.otherInfo.cancelledLines.count}</span>
          <span className="text-right font-mono">{fmt1(f.otherInfo.cancelledLines.amountHkd)}</span>
        </div>
      </div>

      {/* 收支損耗明細 */}
      <div className="mt-5 text-[13px] font-bold underline">收支損耗明細</div>
      <div className="mt-1.5 space-y-0.5 text-[11px]">
        {f.expenseDetails.length === 0 ? (
          <div className="text-[#666]">(無)</div>
        ) : (
          f.expenseDetails.map((e, idx) => (
            <div key={idx} className="grid grid-cols-[120px_1fr_80px_120px]">
              <span>{e.typeLabel}</span>
              <span>{e.itemName}</span>
              <span className="text-right font-mono">{e.count}</span>
              <span className="text-right font-mono">{fmt1(e.signedAmountHkd)}</span>
            </div>
          ))
        )}
      </div>

      {/* 交易統計 */}
      <div className="mt-5 text-[13px] font-bold underline">交易統計</div>
      <div className="mt-1.5 space-y-0.5 text-[12px]">
        {f.txStats.map((t) => (
          <div key={t.label} className="grid grid-cols-[200px_1fr_140px]">
            <span>{t.label}</span>
            <span className="text-center font-mono">{t.count}</span>
            <span className="text-right font-mono">{fmt1(t.amountHkd)}</span>
          </div>
        ))}
      </div>

      {isM1s ? (
        <div className="mt-10 space-y-6 text-[11px]">
          <div>收銀員簽署: __________________________</div>
          <div>店主管核實: __________________________</div>
        </div>
      ) : null}

      <div className="mt-6 text-center font-mono text-[11px]">
        1-1-{bundle.printedAtStamp}-{bundle.staffCode}
      </div>
    </div>
  );
}

function ItemSalesByPickupSheet({
  bundle,
  scopeReport,
  pageBreak = false,
}: {
  bundle: LegacyDayEndBundle;
  scopeReport: DayEndScopeReport;
  pageBreak?: boolean;
}) {
  const ip = scopeReport.itemSalesByPickup;
  return (
    <div
      className={`mx-auto w-[720px] max-w-full bg-white px-8 py-6 text-[12px] text-black shadow-sm print:w-full print:px-2 print:py-2 print:shadow-none ${
        pageBreak ? "legacy-dayend-page-break" : ""
      }`}
      style={{ fontFamily: "'Microsoft JhengHei', 'PMingLiU', Tahoma, sans-serif" }}
    >
      <HarpCentreLogo compact />
      <div className="mt-1 text-center text-[17px]">{bundle.shopLabel}</div>
      <div className="mt-2 text-center text-[13px] font-bold">銷售數量</div>
      <div className="text-center text-[12px]">(以提貨日計)</div>

      <div className="mt-2 flex justify-between text-[12px]">
        <span>{ip.dateSlash}</span>
        <span>{scopeReport.scopeLabel}</span>
        <span>{bundle.staffName}</span>
      </div>
      <div className="mt-1 border-t border-black" />

      <div className="mt-1.5 grid grid-cols-[1fr_80px_120px_110px] text-[12px]">
        <span />
        <span className="text-right underline">數量</span>
        <span className="text-right underline">金額</span>
        <span className="text-right underline">百分比</span>
      </div>

      <div className="mt-2 space-y-3">
        {ip.categories.map((cat) => (
          <div key={cat.categoryTitle}>
            <div className="mb-1 text-[17px] tracking-wide">{cat.categoryTitle}</div>
            <div className="space-y-0.5 text-[11px]">
              {cat.items.map((it) => (
                <div key={it.sku}>
                  <div className="grid grid-cols-[1fr_80px_120px_110px] font-mono">
                    <span className="font-sans">{it.sku}</span>
                    <span className="text-right">{it.quantity}</span>
                    <span className="text-right">{fmt1Plain(it.amountHkd)}</span>
                    <span className="text-right">{it.sharePct.toFixed(2)}%</span>
                  </div>
                  <div className="text-[11px]">{it.productName}</div>
                </div>
              ))}
              <div className="mt-1 grid grid-cols-[1fr_80px_120px_110px] font-mono">
                <span />
                <span className="ml-8 border-t border-dashed border-black text-right">{cat.subQty}</span>
                <span className="ml-10 border-t border-dashed border-black text-right">
                  {fmt1Plain(cat.subAmountHkd)}
                </span>
                <span className="ml-10 border-t border-dashed border-black text-right">
                  {cat.subSharePct.toFixed(2)}%
                </span>
              </div>
            </div>
          </div>
        ))}
        {ip.categories.length === 0 ? (
          <div className="py-6 text-center text-[#666]">此營業日暫無銷售數量紀錄</div>
        ) : null}
      </div>

      <div className="mt-4 space-y-1 text-[11px]">
        <div className="grid grid-cols-[1fr_80px_120px_110px] font-mono font-bold">
          <span className="font-sans">銷售額</span>
          <span className="ml-8 border-t border-dashed border-black text-right">{ip.totalQty}</span>
          <span className="ml-10 border-t border-dashed border-black text-right">
            {fmt1Plain(ip.salesAmountHkd)}
          </span>
          <span className="ml-10 border-t border-dashed border-black text-right">
            {ip.categories.length > 0 ? "100.00%" : "0.00%"}
          </span>
        </div>
        <div className="grid grid-cols-[1fr_80px_120px_110px] font-mono">
          <span className="font-sans">單折</span>
          <span className="text-right">{ip.billDiscountCount}</span>
          <span className="text-right">{fmt1Plain(ip.billDiscountHkd)}</span>
          <span />
        </div>
        <div className="grid grid-cols-[1fr_80px_120px_110px] font-mono">
          <span className="font-sans">會員折扣/調整</span>
          <span className="text-right">{ip.memberDiscountCount}</span>
          <span className="text-right">{fmt1Plain(ip.memberDiscountHkd)}</span>
          <span />
        </div>
        <div className="grid grid-cols-[1fr_80px_120px_110px] font-mono font-bold">
          <span className="font-sans">總銷售收入</span>
          <span />
          <span className="ml-10 border-t border-dashed border-black text-right">
            {fmt1Plain(ip.totalSalesIncomeHkd)}
          </span>
          <span className="ml-10 border-t border-dashed border-black text-right">--</span>
        </div>
        <div className="grid grid-cols-[1fr_80px_120px_110px] pt-2 font-mono font-bold">
          <span className="font-sans">= 營業額</span>
          <span className="ml-8 border-t border-dashed border-black" />
          <span className="ml-10 border-t border-dashed border-black text-right">
            {fmt1Plain(ip.totalSalesIncomeHkd)}
          </span>
          <span className="ml-10 border-t border-dashed border-black" />
        </div>
      </div>

      <div className="mt-8 text-center font-mono text-[11px]">
        1-1-{bundle.printedAtStamp}-{bundle.staffCode}
      </div>
    </div>
  );
}

export function LegacyDayEndPackView({
  initialDate,
  onClose,
}: {
  initialDate?: string;
  shopLabel?: string;
  onClose?: () => void;
}) {
  const [date, setDate] = useState(initialDate || currentBusinessDate());
  const [docFilter, setDocFilter] = useState<DocFilter>("all");
  const [bundle, setBundle] = useState<LegacyDayEndBundle | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (initialDate) setDate(initialDate);
  }, [initialDate]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    fetch(`/api/reports/day-end-pack?date=${encodeURIComponent(date)}`)
      .then(async (res) => {
        const body = (await res.json()) as LegacyDayEndBundle & { error?: string };
        if (!res.ok) throw new Error(body.error ?? "未能讀取每日埋數報表");
        if (active) {
          setBundle(body);
          setError("");
        }
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : "未能讀取每日埋數報表");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [date, tick]);

function buildSimpleDayEndRows(bundle: LegacyDayEndBundle, scopeReport: DayEndScopeReport): ExcelCell[][] {
  const s = scopeReport.simpleSummary;
  const rows: ExcelCell[][] = [
    ["項目", "金額(HK$)", "付款方式", "筆數", "收款金額(HK$)"],
    ["總銷售收入", s.totalSalesIncomeHkd, "", "", ""],
    ["+ 訂金", s.newDepositsHkd, "", "", ""],
    ["金額 (小計)", s.subTotalHkd, "", "", ""],
    ["- 前付訂金", -Math.abs(s.priorDepositsAppliedHkd), "", "", ""],
    ...(s.unpaidCompletedHkd > 0 ? [["- 未收尾數", -Math.abs(s.unpaidCompletedHkd), "", "", ""]] : []),
    ["- 其他支出", -Math.abs(s.otherExpensesHkd), "", "", ""],
    ["總金額", s.netTotalHkd, "總金額", s.totalItemQty, s.netTotalHkd],
    [],
    ["數量合計", s.totalItemQty, "日期/範圍/職員", s.dateFormattedEn, `${scopeReport.scopeLabel} / ${bundle.staffName}`],
  ];
  for (let i = 0; i < s.tenders.length; i++) {
    const t = s.tenders[i]!;
    const targetIdx = i + 1;
    if (!rows[targetIdx]) rows[targetIdx] = ["", "", "", "", ""];
    rows[targetIdx]![2] = t.label;
    rows[targetIdx]![3] = t.txCount > 0 ? t.txCount : 0;
    rows[targetIdx]![4] = t.isDlyBal || t.amountHkd === null ? "-" : t.amountHkd;
  }
  return rows;
}

function buildFullDayEndRows(bundle: LegacyDayEndBundle, scopeReport: DayEndScopeReport): ExcelCell[][] {
  const f = scopeReport.fullDayEnd;
  const cd = f.cashDrawer;
  const ba = f.businessAccount;
  const os = f.orderStats;
  const isM1s = scopeReport.scope === "m1s";
  const rows: ExcelCell[][] = [
    ["區段", "項目 / 時間", "單數 / 數量", "金額(HK$)", "備註 / 誤差"],
    ["基本資料", `${f.title} (${f.dateSlash})`, 1, f.totalSalesIncomeHkd, `${scopeReport.scopeLabel} / ${bundle.staffName}`],
  ];
  for (const band of f.hourlyBands) {
    for (const r of band.rows) {
      rows.push(["時段銷售", r.hourLabel, r.billCount, r.amountHkd, ""]);
    }
    rows.push(["時段小計", "小計", band.subBillCount, band.subAmountHkd, ""]);
  }
  rows.push(["時段銷售", "總銷售收入", f.totalSalesBillCount, f.totalSalesIncomeHkd, "* 含稅款/退售"]);
  rows.push(["銀櫃賬", "銀頭", "", cd.openingFloatHkd, ""]);
  rows.push(["銀櫃賬", "Cash收入", "", cd.cashIncomeHkd, ""]);
  rows.push(["銀櫃賬", "銀櫃內Cash", "", cd.drawerCashHkd, ""]);
  for (const t of cd.activeTenders) {
    rows.push(["銀櫃賬(付款方法)", t.label, t.txCount, t.amountHkd, ""]);
  }
  rows.push(["銀櫃賬", "款項收入", "", cd.totalCollectedHkd, ""]);
  rows.push(["銀櫃賬", "總銀櫃數", "", cd.totalDrawerCountHkd, ""]);
  if (isM1s) {
    rows.push(["銀櫃賬", "+ 補差", "", cd.varianceHkd, ""]);
    rows.push(["銀櫃賬", "- 非現金(咭數..)", "", cd.nonCashHkd, ""]);
    rows.push(["銀櫃賬", "- 入銀行 (Cash)", "", cd.bankInCashHkd, ""]);
    rows.push(["銀櫃賬", "= 下更銀頭", "", cd.nextFloatHkd, ""]);
    rows.push(["數實紀錄", "第一次數實", "", cd.firstCountHkd, cd.varianceHkd]);
    rows.push(["數實紀錄", "第二次數實", "", cd.secondCountHkd, cd.varianceHkd]);
  }
  rows.push(["營業賬", "+ 銷售額", "", ba.grossSalesHkd, ""]);
  rows.push(["營業賬", "- 項折", ba.itemDiscountCount, -Math.abs(ba.itemDiscountHkd), ""]);
  rows.push(["營業賬", "= 淨銷售", "", ba.netSalesAfterItemDiscHkd, ""]);
  rows.push(["營業賬", "- 單折", ba.billDiscountCount, -Math.abs(ba.billDiscountHkd), ""]);
  rows.push(["營業賬", "= 總銷售收入 / 營業額", "", ba.totalSalesIncomeHkd, ""]);
  rows.push(["營業賬", "+ 訂金", "", ba.newDepositsHkd, ""]);
  rows.push(["營業賬", "- 前付訂金", "", -Math.abs(ba.priorDepositsAppliedHkd), ""]);
  rows.push(["營業賬", "+ 多付/撻訂收入", "", ba.overpayForfeitHkd, ""]);
  rows.push(["營業賬", "+ 其他收入", ba.otherIncomeCount, ba.otherIncomeHkd, ""]);
  rows.push(["營業賬", "- 其他支出", ba.otherExpenseCount, -Math.abs(ba.otherExpenseHkd), ""]);
  rows.push(["營業賬", "總收入", "", ba.totalIncomeHkd, ""]);
  rows.push(["訂單統計", "新單總數", os.newOrdersTotal.count, os.newOrdersTotal.amountHkd, ""]);
  rows.push(["訂單統計", "- 新單(已完成)", os.newOrdersCompleted.count, os.newOrdersCompleted.amountHkd, ""]);
  rows.push(["訂單統計", "= 新單(未完成)", os.newOrdersPending.count, os.newOrdersPending.amountHkd, ""]);
  rows.push(["訂單統計", "- 新單落訂", "", -Math.abs(os.newOrdersDepositPaidHkd), ""]);
  rows.push(["訂單統計", "= 新單尾數", os.newOrdersPending.count, os.newOrdersBalanceHkd, ""]);
  rows.push(["訂單統計", "舊單總數", os.oldOrdersTotal.count, os.oldOrdersTotal.amountHkd, ""]);
  rows.push(["訂單統計", "- 舊單(完成)", os.oldOrdersCompleted.count, os.oldOrdersCompleted.amountHkd, ""]);
  rows.push(["訂單統計", "= 舊單(未完成)", os.oldOrdersPending.count, os.oldOrdersPending.amountHkd, ""]);
  rows.push(["訂單統計", "- 舊單訂", "", -Math.abs(os.oldOrdersDepositPaidHkd), ""]);
  rows.push(["訂單統計", "= 舊單尾數", os.oldOrdersPending.count, os.oldOrdersBalanceHkd, ""]);
  rows.push(["訂單統計", "尾數總額", os.totalBalance.count, os.totalBalance.amountHkd, ""]);
  rows.push(["其他營業資訊", "單折總額", f.otherInfo.billDiscountTotal.count, f.otherInfo.billDiscountTotal.amountHkd, ""]);
  rows.push(["其他營業資訊", "全單取消", f.otherInfo.cancelledBills.count, f.otherInfo.cancelledBills.amountHkd, ""]);
  rows.push(["其他營業資訊", "項目取消", f.otherInfo.cancelledLines.count, f.otherInfo.cancelledLines.amountHkd, ""]);
  for (const e of f.expenseDetails) {
    rows.push(["收支損耗明細", `${e.typeLabel} - ${e.itemName}`, e.count, e.signedAmountHkd, ""]);
  }
  for (const t of f.txStats) {
    rows.push(["交易統計", t.label, t.count, t.amountHkd, ""]);
  }
  return rows;
}

function buildItemSalesRows(scopeReport: DayEndScopeReport): ExcelCell[][] {
  const ip = scopeReport.itemSalesByPickup;
  const rows: ExcelCell[][] = [["主分類", "條碼(BC)", "貨品名稱", "數量", "金額(HK$)", "百分比(%)"]];
  for (const cat of ip.categories) {
    for (const it of cat.items) {
      rows.push([cat.categoryTitle, it.sku, it.productName, it.quantity, it.amountHkd, it.sharePct.toFixed(2)]);
    }
    rows.push([cat.categoryTitle, "", "分類小計", cat.subQty, cat.subAmountHkd, cat.subSharePct.toFixed(2)]);
  }
  rows.push(["合計", "", "銷售額", ip.totalQty, ip.salesAmountHkd, ip.categories.length > 0 ? "100.00" : "0.00"]);
  rows.push(["合計", "", "單折", ip.billDiscountCount, ip.billDiscountHkd, ""]);
  rows.push(["合計", "", "會員折扣/調整", ip.memberDiscountCount, ip.memberDiscountHkd, ""]);
  rows.push(["合計", "", "總銷售收入 / 營業額", "", ip.totalSalesIncomeHkd, ""]);
  return rows;
}

  function handleDownloadExcel() {
    if (!bundle) return;
    const sheets: ExcelSheetInput[] = [
      { name: "1.簡單日結(M1S)", rows: buildSimpleDayEndRows(bundle, bundle.m1s) },
      { name: "2.清機日結(M1S)", rows: buildFullDayEndRows(bundle, bundle.m1s) },
      { name: "3.銷售數量(M1S)", rows: buildItemSalesRows(bundle.m1s) },
      { name: "4.時計(全舖)", rows: buildFullDayEndRows(bundle, bundle.wholeShop) },
      { name: "5.簡單日結(全舖)", rows: buildSimpleDayEndRows(bundle, bundle.wholeShop) },
      { name: "6.銷售數量(全舖)", rows: buildItemSalesRows(bundle.wholeShop) },
    ];
    void downloadMultiSheetExcelFile(`day-end-pack-${date}.xlsx`, sheets);
  }

  const show = (id: Exclude<DocFilter, "all">) => docFilter === "all" || docFilter === id;

  return (
    <div className="flex h-full min-h-0 flex-col bg-[#f0f0f0]">
      <div className="print-hide flex flex-wrap items-center gap-2 border-b border-[#aca899] bg-[#f0f0f0] p-2 text-[12px]">
        <label>
          營業日期
          <input
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className={`${reportInput} ml-1`}
          />
        </label>
        <div className="flex flex-wrap gap-1">
          {DOC_TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setDocFilter(t.id)}
              className={`border px-2 py-0.5 text-[11px] ${
                docFilter === t.id
                  ? "border-[#316ac5] bg-[#316ac5] font-bold text-white"
                  : "border-[#7f9db9] bg-white text-black hover:bg-[#e5e1d5]"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
        <div className="ml-auto flex gap-1.5">
          <button type="button" onClick={() => setTick((n) => n + 1)} className={reportBtn}>
            重新整理
          </button>
          <button
            type="button"
            disabled={!bundle || loading}
            onClick={handleDownloadExcel}
            className="border border-[#1d6f42] bg-[#e6f4ea] px-3 py-1 text-[12px] font-bold text-[#135c33] hover:bg-[#d2ebd9] disabled:opacity-40"
          >
            匯出 Excel (.xlsx)
          </button>
          <button
            type="button"
            disabled={!bundle}
            onClick={() => window.print()}
            className="border border-[#316ac5] bg-[#e8f0fe] px-3 py-1 text-[12px] font-bold text-[#1d3f72] hover:bg-[#d2e3fc] disabled:opacity-40"
          >
            列印 / 儲存 PDF
          </button>
          {onClose ? (
            <button
              type="button"
              onClick={onClose}
              className="border border-[#7f9db9] bg-[#e1dfff] px-4 py-1 text-[12px] text-black hover:bg-[#d0ccff]"
            >
              離開
            </button>
          ) : null}
        </div>
      </div>

      {error ? (
        <div className="print-hide bg-[#ffffe1] px-2 py-1 text-[12px] text-[#c00000]">
          營運通訊息 - 053：{error}
        </div>
      ) : null}

      <div
        id="legacy-dayend-print-sheet"
        className="legacy-report-scroll min-h-0 flex-1 overflow-auto bg-[#dcdcdc] p-4 print:bg-white print:p-0"
      >
        {loading && !bundle ? (
          <div className="p-8 text-center text-[12px] text-black">讀取每日埋數報表中…</div>
        ) : bundle ? (
          <div className="space-y-6 print:space-y-0">
            {show("m1s_simple") ? (
              <SimpleDayEndSheet bundle={bundle} scopeReport={bundle.m1s} pageBreak={docFilter === "all"} />
            ) : null}
            {show("m1s_full") ? (
              <FullDayEndSheet bundle={bundle} scopeReport={bundle.m1s} pageBreak={docFilter === "all"} />
            ) : null}
            {show("m1s_items") ? (
              <ItemSalesByPickupSheet bundle={bundle} scopeReport={bundle.m1s} pageBreak={docFilter === "all"} />
            ) : null}
            {show("shop_full") ? (
              <FullDayEndSheet bundle={bundle} scopeReport={bundle.wholeShop} pageBreak={docFilter === "all"} />
            ) : null}
            {show("shop_simple") ? (
              <SimpleDayEndSheet bundle={bundle} scopeReport={bundle.wholeShop} pageBreak={docFilter === "all"} />
            ) : null}
            {show("shop_items") ? (
              <ItemSalesByPickupSheet bundle={bundle} scopeReport={bundle.wholeShop} pageBreak={false} />
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
