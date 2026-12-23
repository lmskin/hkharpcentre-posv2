"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { formatHkd } from "@hkharp/domain/money";
import { LegacyDayEndPackView } from "@/components/reports/LegacyDayEndPackView";

interface DayEndPreview {
  businessDate: string;
  openingFloatHkd?: number;
  openingFloatInfo?: {
    amountHkd: number;
    carriedForward: boolean;
    anchorDate: string | null;
    anchorAmountHkd: number;
    carriedNetCashHkd: number;
    carriedVarianceHkd: number;
    carriedBankInCashHkd: number;
  };
  bankInCashHkd?: number;
  billCount: number;
  issuedSalesTotalHkd: number;
  unpaidIssuedBalanceHkd: number;
  collectedByTender: Array<{ tenderCode: string; txCount: number; collectedAmountHkd: number }>;
  recentBatches: Array<{ id: number; businessDate: string; batchNo: number; status: string; issuedSalesTotalHkd: number; collectedPaymentsTotalHkd: number; closedAtIso: string | null }>;
}

const cell = "border-b border-[#d4d0c8] px-2 py-1";
const button = "border border-[#7f9db9] bg-[#f0f0f0] px-5 py-1 text-[12px] text-black hover:bg-[#e5e1d5] disabled:cursor-not-allowed disabled:opacity-40";

export default function DayEndBackOfficePage() {
  const router = useRouter();
  const [date, setDate] = useState(() => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Hong_Kong" }).format(new Date()));
  const [preview, setPreview] = useState<DayEndPreview | null>(null);
  const [counted, setCounted] = useState<Record<string, string>>({});
  const [bankInCashInput, setBankInCashInput] = useState("0");
  const [managerPin, setManagerPin] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const [showDayEndReports, setShowDayEndReports] = useState(false);
  const [dePrintItemBill, setDePrintItemBill] = useState(true);
  const [dePrintShopBills, setDePrintShopBills] = useState(true);

  useEffect(() => {
    fetch("/api/runtime-config")
      .then((r) => (r.ok ? r.json() : null))
      .then(
        (d: { posParams?: { dePrintItemBill?: boolean; dePrintShopBills?: boolean } } | null) => {
          if (typeof d?.posParams?.dePrintItemBill === "boolean") setDePrintItemBill(d.posParams.dePrintItemBill);
          if (typeof d?.posParams?.dePrintShopBills === "boolean") setDePrintShopBills(d.posParams.dePrintShopBills);
        },
      )
      .catch(() => {});
  }, []);

  async function loadPreview(value: string) {
    const res = await fetch(`/api/day-end?date=${encodeURIComponent(value)}`);
    const data = (await res.json()) as DayEndPreview & { error?: string };
    if (!res.ok) { setMessage(data.error ?? "未能讀取日結資料"); return; }
    setPreview(data);
    setBankInCashInput(String(data.bankInCashHkd ?? 0));
    setMessage("");
  }

  useEffect(() => { setCounted({}); void loadPreview(date); }, [date]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "F1") {
        e.preventDefault();
        router.push("/");
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [router]);

  const closedBatch = preview?.recentBatches.find((batch) => batch.businessDate === date && batch.status === "closed");
  const expectedTotal = preview?.collectedByTender.reduce((sum, row) => sum + row.collectedAmountHkd, 0) ?? 0;
  const countedTotal = preview?.collectedByTender.reduce((sum, row) => sum + (counted[row.tenderCode] === undefined || counted[row.tenderCode] === "" ? row.collectedAmountHkd : Number(counted[row.tenderCode])), 0) ?? 0;
  const cashRow = preview?.collectedByTender.find((r) => r.tenderCode === "CASH");
  const cashSales = cashRow?.collectedAmountHkd ?? 0;
  const cashOpen = preview?.openingFloatHkd ?? 0;
  const expectedCash = cashOpen + cashSales;
  const countedCash = counted.CASH === undefined || counted.CASH === "" ? expectedCash : Number(counted.CASH) + cashOpen;
  const cashDiscrepancy = Number((countedCash - expectedCash).toFixed(2));
  const bankInCashNum = Math.max(0, Number(bankInCashInput) || 0);
  const nextCashOpen = Number((countedCash - bankInCashNum).toFixed(2));

  async function closeShift() {
    if (!preview || closedBatch) return;
    setBusy(true); setMessage("");
    try {
      const res = await fetch("/api/day-end", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "CLOSE",
          businessDate: date,
          bankInCashHkd: bankInCashNum,
          managerPin: managerPin.trim() || undefined,
          countedByTender: preview.collectedByTender.map((row) => ({
            tenderCode: row.tenderCode,
            countedAmountHkd: counted[row.tenderCode] === undefined || counted[row.tenderCode] === "" ? row.collectedAmountHkd : Number(counted[row.tenderCode]),
          })),
        }),
      });
      const data = (await res.json()) as { ok?: boolean; batchNo?: number; nextFloatHkd?: number; error?: string };
      if (!res.ok) throw new Error(data.error ?? "日結失敗（需要 L4+ 權限）");
      setConfirmClose(false);
      setManagerPin("");
      setMessage(
        `批次 #${data.batchNo} 已完成，${date} 單據已封存${typeof data.nextFloatHkd === "number" ? `（下更銀頭承轉：${formatHkd(data.nextFloatHkd)}）` : ""}`,
      );
      if (dePrintShopBills) setShowDayEndReports(true);
      await loadPreview(date);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "日結失敗");
    } finally { setBusy(false); }
  }

  return (
    <div className="border border-[#808080] bg-[#f0f0f0] font-[Tahoma,'Microsoft_JhengHei',sans-serif] text-black shadow-[4px_4px_8px_rgba(0,0,0,0.25)] print:border-0 print:shadow-none">
      <div className={showDayEndReports ? "print:hidden" : ""}>
      <div className="flex items-center border-b border-[#d4d0c8] px-2 py-1 text-[12px] font-bold">
        <span>日結 - DayendInput</span>
        <span className="ml-3 hidden font-mono font-normal print:inline">營業日期：{date}</span>
        <span className="ml-auto font-normal">BatchHeader / DayendPad</span>
      </div>
      <div className="flex items-center gap-2 border-b border-[#aca899] p-2 text-[12px] print:hidden">
        <label>營業日期<input type="date" value={date} onChange={(event) => setDate(event.target.value)} className="ml-2 border border-[#7f9db9] bg-white px-2 py-1" /></label>
        <button type="button" className={button} onClick={() => void loadPreview(date)}>重新計算</button>
        <button type="button" className={button} onClick={() => window.print()}>列印預覽</button>
        <button type="button" className={`${button} bg-[#e8f0fe] font-bold text-[#1d3f72]`} onClick={() => setShowDayEndReports(true)}>每日埋數報表 (6份)</button>
        <span className="text-[11px] text-[#555]">
          自動列印：{dePrintShopBills ? "全舖日結 ✓" : "全舖日結 ✗"} / {dePrintItemBill ? "項飛 ✓" : "項飛 ✗"}
        </span>
        <button type="button" disabled={!preview || Boolean(closedBatch) || busy} className={`${button} ml-auto bg-[#fff8dc]`} onClick={() => setConfirmClose(true)}>{closedBatch ? "已日結封存" : "完成日結"}</button>
        <button type="button" className={`${button} bg-[#e1dfff]`} onClick={() => router.push("/")}>離開</button>
      </div>
      {message ? (
        <div className="flex items-center justify-between border-b border-[#aca899] bg-[#ffffe1] px-2 py-1 text-[12px] text-[#c00000] print:hidden">
          <span>系統訊息 - 055：{message}</span>
          <div className="flex items-center gap-2">
            {dePrintItemBill ? (
              <button
                type="button"
                onClick={() => router.push("/backoffice/reports?tab=items")}
                className="border border-[#7f9db9] bg-white px-2.5 py-0.5 text-[11px] font-bold text-[#0a246a] hover:bg-[#e8f0fe]"
              >
                列印當日項報
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => setShowDayEndReports(true)}
              className="border border-[#7f9db9] bg-white px-2.5 py-0.5 text-[11px] font-bold text-[#1d3f72] hover:bg-[#e8f0fe]"
            >
              開啟每日埋數報表 (6份)
            </button>
          </div>
        </div>
      ) : null}
      {preview ? (
        <>
          <div className="grid grid-cols-4 gap-px border-b border-[#aca899] bg-[#aca899]">
            <div className="bg-white p-3">
              <div className="flex items-center justify-between text-[11px]">
                <span>開櫃銀頭</span>
                {preview.openingFloatInfo?.carriedForward && preview.openingFloatInfo.anchorDate ? (
                  <span className="rounded bg-[#e8f0fe] px-1 text-[10px] text-[#0a246a]">
                    承前結餘 ({preview.openingFloatInfo.anchorDate})
                  </span>
                ) : null}
              </div>
              <div className="mt-1 font-mono text-[20px]">{formatHkd(preview.openingFloatHkd ?? 0)}</div>
            </div>
            <div className="bg-white p-3"><div className="text-[11px]">已開單據 ({preview.billCount})</div><div className="mt-1 font-mono text-[20px]">{formatHkd(preview.issuedSalesTotalHkd)}</div></div>
            <div className="bg-white p-3"><div className="text-[11px]">未收發票餘額</div><div className="mt-1 font-mono text-[20px] text-[#9c6500]">{formatHkd(preview.unpaidIssuedBalanceHkd)}</div></div>
            <div className="bg-white p-3"><div className="text-[11px]">已收款項</div><div className="mt-1 font-mono text-[20px] text-[#0a7a2f]">{formatHkd(expectedTotal)}</div></div>
          </div>
          <div className="grid grid-cols-6 gap-px border-b border-[#aca899] bg-[#aca899] text-[11px]">
            <div className="bg-[#f8f9fb] px-2.5 py-1.5"><span>銀頭 Cash Open：</span><span className="font-mono font-bold">{formatHkd(cashOpen)}</span></div>
            <div className="bg-[#f8f9fb] px-2.5 py-1.5"><span>現金銷售 Cash Sales：</span><span className="font-mono font-bold">{formatHkd(cashSales)}</span></div>
            <div className="bg-[#f8f9fb] px-2.5 py-1.5"><span>機數 Expected Cash：</span><span className="font-mono font-bold">{formatHkd(expectedCash)}</span></div>
            <div className="bg-[#f8f9fb] px-2.5 py-1.5"><span>實點金額 Counted：</span><span className="font-mono font-bold">{formatHkd(countedCash)}</span></div>
            <div className="flex items-center gap-1 bg-[#f8f9fb] px-2.5 py-1">
              <span>入銀行 Cash：</span>
              <input
                type="number"
                min="0"
                step="0.01"
                disabled={Boolean(closedBatch)}
                aria-label="入銀行 Cash"
                value={bankInCashInput}
                onChange={(e) => setBankInCashInput(e.target.value)}
                className="w-20 border border-[#7f9db9] bg-white px-1 py-0.5 text-right font-mono disabled:bg-[#e8e8e8] print:border-0 print:bg-transparent"
              />
            </div>
            <div className="bg-[#f8f9fb] px-2.5 py-1.5">
              <span>下更銀頭：</span>
              <span className="font-mono font-bold text-[#0a246a]">{formatHkd(nextCashOpen)}</span>
              {cashDiscrepancy !== 0 ? (
                <span className="ml-1 font-mono text-[#c00000]">(差 {formatHkd(cashDiscrepancy)})</span>
              ) : null}
            </div>
          </div>
        </>
      ) : null}
      <div className="grid min-h-[390px] grid-cols-[minmax(0,1fr)_360px] print:min-h-0 print:grid-cols-1">
        <div className="overflow-auto bg-white print:overflow-visible">
          <div className="border-b border-[#aca899] bg-[#e8eef5] px-2 py-1 text-[12px] font-bold">DayendPad · 付款方式點算</div>
          <table className="w-full border-collapse text-[12px]"><thead><tr className="bg-[#f4f7fa] text-left"><th className={`${cell} font-normal`}>方法</th><th className={`${cell} text-right font-normal`}>交易數</th><th className={`${cell} text-right font-normal`}>系統應收</th><th className={`${cell} text-right font-normal`}>實點金額</th><th className={`${cell} text-right font-normal`}>差額</th></tr></thead><tbody>{preview?.collectedByTender.map((row) => { const actual = counted[row.tenderCode] === undefined || counted[row.tenderCode] === "" ? row.collectedAmountHkd : Number(counted[row.tenderCode]); return <tr key={row.tenderCode}><td className={`${cell} font-mono font-bold`}>{row.tenderCode}</td><td className={`${cell} text-right`}>{row.txCount}</td><td className={`${cell} text-right font-mono`}>{formatHkd(row.collectedAmountHkd)}</td><td className={`${cell} text-right`}><input type="number" min="0" step="0.01" disabled={Boolean(closedBatch)} value={counted[row.tenderCode] ?? row.collectedAmountHkd} onChange={(event) => setCounted((current) => ({ ...current, [row.tenderCode]: event.target.value }))} className="w-28 border border-[#7f9db9] bg-white px-2 py-0.5 text-right font-mono disabled:bg-[#e8e8e8] print:border-0 print:bg-transparent print:px-0" /></td><td className={`${cell} text-right font-mono ${actual - row.collectedAmountHkd === 0 ? "" : "text-[#c00000]"}`}>{formatHkd(actual - row.collectedAmountHkd)}</td></tr>; })}</tbody><tfoot><tr className="bg-[#ffffe1] font-bold"><td className={cell}>總計</td><td className={cell} /><td className={`${cell} text-right`}>{formatHkd(expectedTotal)}</td><td className={`${cell} text-right`}>{formatHkd(countedTotal)}</td><td className={`${cell} text-right`}>{formatHkd(countedTotal - expectedTotal)}</td></tr></tfoot></table>
          {preview && preview.collectedByTender.length === 0 ? <div className="p-8 text-center text-[12px] text-[#666]">{date} 暫無收款記錄</div> : null}
        </div>
        <div className="overflow-auto border-l border-[#aca899] bg-white print:overflow-visible print:border-l-0 print:border-t">
          <div className="border-b border-[#aca899] bg-[#e8eef5] px-2 py-1 text-[12px] font-bold">DayEndList · 最近批次</div>
          <table className="w-full border-collapse text-[11px]"><thead><tr className="text-left"><th className={`${cell} font-normal`}>日期</th><th className={`${cell} font-normal`}>批次</th><th className={`${cell} font-normal`}>狀態</th><th className={`${cell} text-right font-normal`}>收款</th></tr></thead><tbody>{preview?.recentBatches.map((batch) => <tr key={batch.id} className={batch.businessDate === date ? "bg-[#ffffe1]" : ""}><td className={`${cell} font-mono`}>{batch.businessDate}</td><td className={cell}>#{batch.batchNo}</td><td className={cell}>{batch.status === "closed" ? "已封存" : batch.status}</td><td className={`${cell} text-right font-mono`}>{formatHkd(batch.collectedPaymentsTotalHkd)}</td></tr>)}</tbody></table>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-4 border-t border-[#aca899] px-2 py-1.5 text-[11px] text-[#333]">
        <span className="print:hidden">完成後，當日已完成單據會變為「已封存」，新交易及取消單會被拒絕（F1 離開）。</span>
        <span className="font-mono">收銀員簽署 : ____________________　　店主管核實 : ____________________</span>
      </div>
      </div>
      {confirmClose ? <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/20" role="alertdialog" aria-modal="true"><form onSubmit={(e) => { e.preventDefault(); if (!busy) void closeShift(); }} className="w-[450px] border border-[#808080] bg-[#f0f0f0] p-4 shadow-xl"><div className="text-[13px] font-bold text-[#2e7ec2]">系統訊息 - 056</div><div className="mt-2 text-[13px]">確定完成 {date} 日結？完成後當日單據將會封存。</div><div className="mt-2 bg-white p-2 font-mono text-[12px]"><div>應收 {formatHkd(expectedTotal)} · 實點 {formatHkd(countedTotal)} · 差額 {formatHkd(countedTotal - expectedTotal)}</div><div className="mt-1 text-[#0a246a]">入銀行 Cash {formatHkd(bankInCashNum)} · 下更銀頭 {formatHkd(nextCashOpen)}</div></div><label className="mt-3 block text-[12px]">經理覆核密碼 (6位 PIN，非 L4+ 時填寫)<input name="managerPin" autoComplete="one-time-code" type="password" inputMode="numeric" maxLength={6} value={managerPin} onChange={(e) => setManagerPin(e.target.value.replace(/\D/g, ""))} placeholder="L4+ 免填" className="mt-1 w-full border border-[#7f9db9] bg-white px-2 py-1 font-mono" /></label><div className="mt-4 flex justify-end gap-2"><button type="submit" disabled={busy} className={button}>{busy ? "處理中…" : "確定日結"}</button><button type="button" autoFocus className={`${button} bg-[#e1dfff]`} onClick={() => setConfirmClose(false)}>離開</button></div></form></div> : null}
      {showDayEndReports ? (
        <div
          className="fixed inset-0 z-[80] flex flex-col bg-black/25 p-3 print:static print:bg-white print:p-0"
          role="dialog"
          aria-modal="true"
          aria-label="每日埋數報表 (6份)"
        >
          <div className="flex min-h-0 flex-1 flex-col border-2 border-[#0a246a] bg-[#f0f0f0] shadow-2xl print:border-0 print:shadow-none">
            <div className="print-hide flex items-center justify-between bg-[#0a246a] px-3 py-1 text-[12px] font-bold text-white">
              <span>每日埋數後報表 · {date} (POS330G × 6)</span>
              <button type="button" onClick={() => setShowDayEndReports(false)} className="px-1 hover:text-[#ffe6a0]">
                ✕
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-hidden">
              <LegacyDayEndPackView initialDate={date} onClose={() => setShowDayEndReports(false)} />
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
