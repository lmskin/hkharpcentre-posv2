"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { AutoSuggestInput } from "@/components/AutoSuggestInput";
import {
  currentBusinessDate,
  downloadExcelFile,
  fmtAmt,
  fmtPct,
  fmtQty,
  reportBtn,
  reportCell,
  reportHeader,
  reportInput,
  ReportPaper,
  reportTable,
  reportTotalRow,
} from "./ReportShell";

interface CategoryOpt {
  legacyC1: number;
  nameZh: string;
  nameEn: string;
}

type Office31SubTab = "check_bills" | "compare_bills" | "cost_fifo" | "customer_grades";

interface CheckBillData {
  range: { fromDate: string; toDate: string };
  scannedBillCount: number;
  totalIssueCount: number;
  errorCount: number;
  warningCount: number;
  byCode: Record<string, number>;
  issues: Array<{
    billId: number;
    invoiceNo: string;
    businessDate: string;
    docType: string;
    status: string;
    paymentStatus: string;
    severity: "error" | "warning";
    issueCode: string;
    issueLabelZh: string;
    expectedValue: string;
    actualValue: string;
    details: string;
  }>;
}

interface BillBundle {
  header: {
    id: number;
    invoiceNo: string;
    docType: string;
    status: string;
    paymentStatus: string;
    businessDate: string;
    grossAmountHkd: number;
    discountAmountHkd: number;
    netAmountHkd: number;
    paidAmountHkd: number;
    balanceDueHkd: number;
    issuedAtIso: string;
    notes: string;
    customerName: string;
    customerLegacyId: string;
    staffName: string;
  };
  lines: Array<{
    lineNo: number;
    sku: string;
    name: string;
    quantity: number;
    unitPriceHkd: number;
    discountRate: number;
    lineDiscountAmountHkd: number;
    lineTotalHkd: number;
    cancelled: boolean;
    notes: string;
    serialNo: string;
  }>;
  payments: Array<{
    id: number;
    tenderCode: string;
    amountHkd: number;
    businessDate: string;
    paidAtIso: string;
    referenceNo: string;
    voided: boolean;
  }>;
  audits: Array<{
    id: number;
    action: string;
    entityType: string;
    entityId: string;
    staffName: string;
    createdAtIso: string;
    details: unknown;
  }>;
  relatedBills: Array<{
    invoiceNo: string;
    docType: string;
    businessDate: string;
    netAmountHkd: number;
    paymentStatus: string;
    status: string;
  }>;
}

interface CompareBillsData {
  billA: BillBundle;
  billB: BillBundle | null;
  headerDiff: {
    grossDeltaHkd: number;
    discountDeltaHkd: number;
    netDeltaHkd: number;
    paidDeltaHkd: number;
    balanceDeltaHkd: number;
  } | null;
  lineDiffs: Array<{
    sku: string;
    name: string;
    qtyA: number;
    qtyB: number;
    qtyDelta: number;
    priceA: number;
    priceB: number;
    totalA: number;
    totalB: number;
    totalDelta: number;
    diffKind: "MATCH" | "ONLY_A" | "ONLY_B" | "CHANGED";
  }>;
}

interface VerifyCostData {
  scannedProducts: number;
  totalFindings: number;
  errorCount: number;
  warningCount: number;
  byCode: Record<string, number>;
  findings: Array<{
    productId: number;
    sku: string;
    ubc: string;
    name: string;
    categoryName: string;
    onHandQty: number;
    soldQty: number;
    sellPriceHkd: number;
    avgCostHkd: number;
    lastCostHkd: number;
    marginPct: number;
    severity: "error" | "warning";
    issueCode: string;
    issueLabelZh: string;
    details: string;
  }>;
}

interface FifoData {
  asOfDate: string;
  totals: {
    skuCount: number;
    totalQty: number;
    avgValueHkd: number;
    fifoValueHkd: number;
    varianceHkd: number;
    fifoCoveredSkus: number;
  };
  rows: Array<{
    productId: number;
    sku: string;
    ubc: string;
    name: string;
    categoryC1: number;
    categoryName: string;
    asOfQty: number;
    avgCostHkd: number;
    avgValueHkd: number;
    fifoUnitCostHkd: number;
    fifoValueHkd: number;
    lastCostHkd: number;
    varianceFifoVsAvgHkd: number;
    fifoLayerCount: number;
    newestLayerDate: string | null;
    costSource: "FIFO_LAYERS" | "PARTIAL_FALLBACK" | "AVG_FALLBACK";
  }>;
}

interface CustomerGradeData {
  grades: Array<{
    id: number;
    legacyCode: number;
    nameZh: string;
    nameEn: string;
    defaultDiscountRate: number;
  }>;
  gradeSummary: Array<{
    gradeName: string;
    customerCount: number;
    totalSpendHkd: number;
    totalArHkd: number;
  }>;
  totals: {
    totalCustomers: number;
    upgradeCandidatesCount: number;
    totalAccumulatedSalesHkd: number;
    totalArBalanceHkd: number;
  };
  rows: Array<{
    customerId: number;
    legacyId: string;
    nameZh: string;
    nameEn: string;
    phone: string;
    email: string;
    currentGradeId: number | null;
    currentGradeName: string;
    currentDiscountRate: number;
    recommendedGradeId: number | null;
    recommendedGradeName: string;
    pointsBalance: number;
    birthdayText: string;
    birthMonth: number | null;
    billCount: number;
    accumulatedSalesHkd: number;
    avgPerBillHkd: number;
    arBalanceHkd: number;
    lastTxDate: string | null;
  }>;
}

export function Office31ToolsView({
  shopLabel = "Central(1)",
  categories = [],
}: {
  shopLabel?: string;
  categories?: CategoryOpt[];
}) {
  const today = currentBusinessDate();
  const [subTab, setSubTab] = useState<Office31SubTab>("check_bills");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // 1. Check Bill state (fmChkBill)
  const [chkFrom, setChkFrom] = useState(`${today.slice(0, 4)}-01-01`);
  const [chkTo, setChkTo] = useState(today);
  const [chkDocType, setChkDocType] = useState("");
  const [chkInvoiceNo, setChkInvoiceNo] = useState("");
  const [chkData, setChkData] = useState<CheckBillData | null>(null);
  const [chkLoading, setChkLoading] = useState(false);

  // 2. Compare Bill state (fmCompareResult)
  const [cmpA, setCmpA] = useState("");
  const [cmpB, setCmpB] = useState("");
  const [cmpData, setCmpData] = useState<CompareBillsData | null>(null);
  const [cmpLoading, setCmpLoading] = useState(false);

  // 3. Cost Verify & FIFO state (fmCost)
  const [costMode, setCostMode] = useState<"verify" | "fifo">("verify");
  const [costCat, setCostCat] = useState("");
  const [costQ, setCostQ] = useState("");
  const [costDriftPct, setCostDriftPct] = useState("25");
  const [fifoAsOfDate, setFifoAsOfDate] = useState(today);
  const [fifoPositiveOnly, setFifoPositiveOnly] = useState(true);
  const [verifyData, setVerifyData] = useState<VerifyCostData | null>(null);
  const [fifoData, setFifoData] = useState<FifoData | null>(null);
  const [costLoading, setCostLoading] = useState(false);

  // 4. Customer Accumulated Sales & Auto Grade state
  const [cgFrom, setCgFrom] = useState("");
  const [cgTo, setCgTo] = useState("");
  const [cgBirthMonth, setCgBirthMonth] = useState("");
  const [cgGradeId, setCgGradeId] = useState("");
  const [cgOnlyUpgrades, setCgOnlyUpgrades] = useState(false);
  const [cgOnlyAr, setCgOnlyAr] = useState(false);
  const [cgQ, setCgQ] = useState("");
  const [cgThresholds, setCgThresholds] = useState<Record<number, string>>({});
  const [cgData, setCgData] = useState<CustomerGradeData | null>(null);
  const [cgLoading, setCgLoading] = useState(false);
  const [cgApplying, setCgApplying] = useState(false);

  const loadCheckBills = useCallback(async (invoiceNoOverride?: string) => {
    setChkLoading(true);
    setError("");
    try {
      const targetInv = (invoiceNoOverride ?? chkInvoiceNo).trim();
      const sp = new URLSearchParams({ tool: "check_bills", from: chkFrom, to: chkTo });
      if (chkDocType) sp.set("docType", chkDocType);
      if (targetInv) sp.set("invoiceNo", targetInv);
      const res = await fetch(`/api/office-tools?${sp.toString()}`);
      const body = (await res.json()) as CheckBillData & { error?: string };
      if (!res.ok) throw new Error(body.error ?? "未能執行單據核對");
      setChkData(body);
    } catch (err) {
      setError(err instanceof Error ? err.message : "未能執行單據核對");
    } finally {
      setChkLoading(false);
    }
  }, [chkFrom, chkTo, chkDocType, chkInvoiceNo]);

  const loadCompareBills = useCallback(async (invA: string, invB: string) => {
    if (!invA.trim()) return;
    setCmpLoading(true);
    setError("");
    try {
      const sp = new URLSearchParams({ tool: "compare_bills", a: invA.trim() });
      if (invB.trim()) sp.set("b", invB.trim());
      const res = await fetch(`/api/office-tools?${sp.toString()}`);
      const body = (await res.json()) as CompareBillsData & { error?: string };
      if (!res.ok) throw new Error(body.error ?? "未能讀取單據比較");
      setCmpData(body);
    } catch (err) {
      setCmpData(null);
      setError(err instanceof Error ? err.message : "未能讀取單據比較");
    } finally {
      setCmpLoading(false);
    }
  }, []);

  const loadCostOrFifo = useCallback(async (modeOverride?: "verify" | "fifo", qOverride?: string) => {
    const activeMode = modeOverride ?? costMode;
    const activeQ = (qOverride ?? costQ).trim();
    setCostLoading(true);
    setError("");
    try {
      if (activeMode === "verify") {
        const sp = new URLSearchParams({ tool: "verify_cost", driftPct: costDriftPct });
        if (costCat !== "") sp.set("categoryC1", costCat);
        if (activeQ) sp.set("q", activeQ);
        const res = await fetch(`/api/office-tools?${sp.toString()}`);
        const body = (await res.json()) as VerifyCostData & { error?: string };
        if (!res.ok) throw new Error(body.error ?? "未能執行成本核對");
        setVerifyData(body);
      } else {
        const sp = new URLSearchParams({
          tool: "fifo_valuation",
          asOfDate: fifoAsOfDate,
          positiveOnly: fifoPositiveOnly ? "1" : "0",
        });
        if (costCat !== "") sp.set("categoryC1", costCat);
        if (activeQ) sp.set("q", activeQ);
        const res = await fetch(`/api/office-tools?${sp.toString()}`);
        const body = (await res.json()) as FifoData & { error?: string };
        if (!res.ok) throw new Error(body.error ?? "未能計算 FIFO 存貨估值");
        setFifoData(body);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "未能讀取成本工具資料");
    } finally {
      setCostLoading(false);
    }
  }, [costMode, costCat, costQ, costDriftPct, fifoAsOfDate, fifoPositiveOnly]);

  const loadCustomerGrades = useCallback(
    async (thresholdsOverride?: Record<number, string>) => {
      setCgLoading(true);
      setError("");
      try {
        const thMap = thresholdsOverride ?? cgThresholds;
        const thList = Object.entries(thMap)
          .map(([gid, val]) => ({ gradeId: Number(gid), minSpendHkd: Number(val) }))
          .filter((t) => Number.isInteger(t.gradeId) && t.gradeId > 0 && Number.isFinite(t.minSpendHkd) && t.minSpendHkd > 0);
        const sp = new URLSearchParams({
          tool: "customer_grades",
          onlyUpgrades: cgOnlyUpgrades ? "1" : "0",
          onlyAr: cgOnlyAr ? "1" : "0",
        });
        if (cgFrom) sp.set("from", cgFrom);
        if (cgTo) sp.set("to", cgTo);
        if (cgBirthMonth) sp.set("birthdayMonth", cgBirthMonth);
        if (cgGradeId) sp.set("gradeId", cgGradeId);
        if (cgQ.trim()) sp.set("q", cgQ.trim());
        if (thList.length > 0) sp.set("thresholds", JSON.stringify(thList));
        const res = await fetch(`/api/office-tools?${sp.toString()}`);
        const body = (await res.json()) as CustomerGradeData & { error?: string };
        if (!res.ok) throw new Error(body.error ?? "未能計算會員累計消費");
        setCgData(body);
      } catch (err) {
        setError(err instanceof Error ? err.message : "未能計算會員累計消費");
      } finally {
        setCgLoading(false);
      }
    },
    [cgFrom, cgTo, cgBirthMonth, cgGradeId, cgOnlyUpgrades, cgOnlyAr, cgQ, cgThresholds],
  );

  const autoLoadedTabsRef = useRef<Record<string, boolean>>({});

  useEffect(() => {
    setError("");
    setNotice("");
    if (subTab === "check_bills" && !autoLoadedTabsRef.current.check_bills) {
      autoLoadedTabsRef.current.check_bills = true;
      void loadCheckBills();
    }
    if (subTab === "cost_fifo" && !autoLoadedTabsRef.current.cost_fifo) {
      autoLoadedTabsRef.current.cost_fifo = true;
      void loadCostOrFifo();
    }
    if (subTab === "customer_grades" && !autoLoadedTabsRef.current.customer_grades) {
      autoLoadedTabsRef.current.customer_grades = true;
      void loadCustomerGrades();
    }
  }, [subTab, loadCheckBills, loadCostOrFifo, loadCustomerGrades]);

  async function applyAutoGrades() {
    if (!cgData) return;
    let sourceRows = cgData.rows;
    if (cgData.totals.upgradeCandidatesCount > sourceRows.filter((r) => r.recommendedGradeId !== null).length) {
      const thList = Object.entries(cgThresholds)
        .map(([gid, val]) => ({ gradeId: Number(gid), minSpendHkd: Number(val) }))
        .filter((t) => Number.isInteger(t.gradeId) && t.gradeId > 0 && Number.isFinite(t.minSpendHkd) && t.minSpendHkd > 0);
      const sp = new URLSearchParams({
        tool: "customer_grades",
        onlyUpgrades: "1",
        onlyAr: cgOnlyAr ? "1" : "0",
        limit: "5000",
      });
      if (cgFrom) sp.set("from", cgFrom);
      if (cgTo) sp.set("to", cgTo);
      if (cgBirthMonth) sp.set("birthdayMonth", cgBirthMonth);
      if (cgGradeId) sp.set("gradeId", cgGradeId);
      if (cgQ.trim()) sp.set("q", cgQ.trim());
      if (thList.length > 0) sp.set("thresholds", JSON.stringify(thList));
      const fullRes = await fetch(`/api/office-tools?${sp.toString()}`);
      if (fullRes.ok) {
        const fullBody = (await fullRes.json()) as CustomerGradeData;
        if (Array.isArray(fullBody.rows)) sourceRows = fullBody.rows;
      }
    }
    const candidates = sourceRows
      .filter((r) => r.recommendedGradeId !== null)
      .map((r) => ({ customerId: r.customerId, newGradeId: r.recommendedGradeId! }));
    if (candidates.length === 0) return;
    if (!window.confirm(`確定將 ${candidates.length} 位合資格客戶套用建議會員級別？此操作將寫入系統審計日誌。`)) {
      return;
    }
    setCgApplying(true);
    setError("");
    setNotice("");
    try {
      const res = await fetch("/api/office-tools", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "apply_auto_grade", updates: candidates }),
      });
      const body = (await res.json()) as { ok?: boolean; updatedCount?: number; error?: string };
      if (!res.ok) throw new Error(body.error ?? "套用自動升級失敗 (需要 L5 Admin)");
      setNotice(`已完成自動升級會員級別：共更新 ${body.updatedCount ?? candidates.length} 位客戶。`);
      await loadCustomerGrades();
    } catch (err) {
      setError(err instanceof Error ? err.message : "套用自動升級失敗");
    } finally {
      setCgApplying(false);
    }
  }

  return (
    <div className="flex h-full flex-col">
      {/* Sub-tab bar */}
      <div className="print-hide flex flex-wrap items-center gap-1.5 border-b border-[#aca899] bg-[#e8eef5] px-2 py-1.5 text-[12px]">
        {(
          [
            ["check_bills", "1. 單據完整性核對 (fmChkBill)"],
            ["compare_bills", "2. 單據比較 / 歷史對照 (fmCompareResult)"],
            ["cost_fifo", "3. 成本核對 & FIFO 估值 (fmCost)"],
            ["customer_grades", "4. 會員累計消費 / 自動升級 / 生日"],
          ] as Array<[Office31SubTab, string]>
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setSubTab(id)}
            className={`border px-2.5 py-1 ${
              subTab === id
                ? "border-[#1d3f72] bg-[#1d3f72] font-bold text-white"
                : "border-[#7f9db9] bg-white text-black hover:bg-[#e5e1d5]"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {error ? (
        <div className="print-hide bg-[#ffffe1] px-3 py-1 text-[12px] font-bold text-[#c00000]">
          系統訊息：{error}
        </div>
      ) : null}
      {notice ? (
        <div className="print-hide bg-[#eaf7ee] px-3 py-1 text-[12px] font-bold text-[#0a7a2f]">
          {notice}
        </div>
      ) : null}

      {/* ================================================================= */}
      {/* SUB-TAB 1: fmChkBill — Bill Integrity Audit                       */}
      {/* ================================================================= */}
      {subTab === "check_bills" ? (
        <>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void loadCheckBills();
            }}
            className="print-hide flex flex-wrap items-center gap-2 border-b border-[#aca899] bg-[#f0f0f0] p-2 text-[12px]"
          >
            <label>
              由
              <input type="date" value={chkFrom} onChange={(e) => setChkFrom(e.target.value)} className={`${reportInput} ml-1`} />
            </label>
            <label>
              至
              <input type="date" value={chkTo} onChange={(e) => setChkTo(e.target.value)} className={`${reportInput} ml-1`} />
            </label>
            <select value={chkDocType} onChange={(e) => setChkDocType(e.target.value)} className={reportInput}>
              <option value="">全部單據類型</option>
              <option value="RETAIL_SALE">零售銷售 (RETAIL_SALE)</option>
              <option value="SALES_INVOICE">發票銷售 (SALES_INVOICE)</option>
              <option value="SALES_RETURN">銷售退貨 (SALES_RETURN)</option>
              <option value="GOODS_RECEIPT">採購到貨 (GOODS_RECEIPT)</option>
            </select>
            <AutoSuggestInput
              theme="legacy"
              name="chkBillInvoiceNo"
              suggestKind="invoice"
              historyKey="office31_chkbill_inv"
              value={chkInvoiceNo}
              onChange={(e) => setChkInvoiceNo(e.target.value)}
              onValueSelect={(val) => {
                setChkInvoiceNo(val);
                void loadCheckBills(val);
              }}
              placeholder="篩選單號 (可留空)"
              className={`${reportInput} w-44`}
            />
            <div className="ml-auto flex gap-1.5">
              <button type="submit" disabled={chkLoading} className={reportBtn}>
                {chkLoading ? "核對中…" : "開始核對單據"}
              </button>
              <button
                type="button"
                disabled={!chkData}
                onClick={() => {
                  if (!chkData) return;
                  downloadExcelFile(`office31-check-bills-${chkFrom}-${chkTo}.xlsx`, [
                    ["日期", "單號", "單據類型", "嚴重程度", "異常代碼", "異常項目", "應計數值", "系統記錄", "詳細說明"],
                    ...chkData.issues.map((i) => [
                      i.businessDate,
                      i.invoiceNo,
                      i.docType,
                      i.severity.toUpperCase(),
                      i.issueCode,
                      i.issueLabelZh,
                      i.expectedValue,
                      i.actualValue,
                      i.details,
                    ]),
                  ]);
                }}
                className={reportBtn}
              >
                匯出 Excel
              </button>
            </div>
          </form>

          <div className="legacy-report-scroll min-h-0 flex-1 overflow-auto bg-white">
            <ReportPaper
              reportTitle="單據完整性核對報告 (Office3.1 Check Bill Audit)"
              legacyCode="fmChkBill"
              subtitle={`掃描期間: ${chkFrom} 至 ${chkTo}`}
              shopLabel={shopLabel}
              recordCount={chkData?.totalIssueCount}
            >
              {chkData ? (
                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-2 text-[12px] sm:grid-cols-6">
                    <div className="border border-[#aca899] bg-[#f8fafc] p-2">
                      <div className="text-[10px] text-[#555]">掃描單據總數</div>
                      <div className="font-mono text-[16px] font-bold">{chkData.scannedBillCount.toLocaleString()}</div>
                    </div>
                    <div className="border border-[#aca899] bg-[#fff5f5] p-2">
                      <div className="text-[10px] text-[#900]">錯誤 (Errors)</div>
                      <div className="font-mono text-[16px] font-bold text-[#c00000]">{chkData.errorCount}</div>
                    </div>
                    <div className="border border-[#aca899] bg-[#fffbea] p-2">
                      <div className="text-[10px] text-[#7a4f00]">警告 (Warnings)</div>
                      <div className="font-mono text-[16px] font-bold text-[#b45309]">{chkData.warningCount}</div>
                    </div>
                    <div className="border border-[#aca899] bg-white p-2">
                      <div className="text-[10px] text-[#555]">缺明細 / 細項重覆</div>
                      <div className="font-mono text-[13px] font-bold">
                        {chkData.byCode.MISSING_DETAIL ?? 0} / {chkData.byCode.DUPLICATE_DETAIL ?? 0}
                      </div>
                    </div>
                    <div className="border border-[#aca899] bg-white p-2">
                      <div className="text-[10px] text-[#555]">行金額 / 單頭總額不符</div>
                      <div className="font-mono text-[13px] font-bold">
                        {chkData.byCode.LINE_AMOUNT_MISMATCH ?? 0} / {chkData.byCode.HEADER_TOTAL_MISMATCH ?? 0}
                      </div>
                    </div>
                    <div className="border border-[#aca899] bg-white p-2">
                      <div className="text-[10px] text-[#555]">收款 / 付款狀態不符</div>
                      <div className="font-mono text-[13px] font-bold">
                        {chkData.byCode.PAYMENT_MISMATCH ?? 0} / {chkData.byCode.STATUS_MISMATCH ?? 0}
                      </div>
                    </div>
                  </div>

                  <table className={reportTable}>
                    <thead>
                      <tr className={reportHeader}>
                        <th className="px-2 py-1 font-bold">日期</th>
                        <th className="px-2 py-1 font-bold">單號</th>
                        <th className="px-2 py-1 font-bold">類型</th>
                        <th className="px-2 py-1 font-bold">等級</th>
                        <th className="px-2 py-1 font-bold">異常類別</th>
                        <th className="px-2 py-1 font-bold">預期數值</th>
                        <th className="px-2 py-1 font-bold">系統記錄</th>
                        <th className="px-2 py-1 font-bold">詳細說明</th>
                        <th className="print-hide px-2 py-1 font-bold">檢視</th>
                      </tr>
                    </thead>
                    <tbody>
                      {chkData.issues.map((item, idx) => (
                        <tr key={`${item.billId}-${item.issueCode}-${idx}`} className={idx % 2 ? "bg-[#f4f7fa]" : "bg-white"}>
                          <td className={`${reportCell} font-mono whitespace-nowrap`}>{item.businessDate}</td>
                          <td className={`${reportCell} font-mono font-semibold whitespace-nowrap`}>{item.invoiceNo}</td>
                          <td className={`${reportCell} font-mono text-[10px]`}>{item.docType}</td>
                          <td className={reportCell}>
                            <span
                              className={`inline-block rounded px-1.5 py-0.5 text-[10px] font-bold ${
                                item.severity === "error"
                                  ? "bg-[#fee2e2] text-[#b91c1c]"
                                  : "bg-[#fef3c7] text-[#92400e]"
                              }`}
                            >
                              {item.severity === "error" ? "錯誤" : "警告"}
                            </span>
                          </td>
                          <td className={`${reportCell} font-semibold`}>{item.issueLabelZh}</td>
                          <td className={`${reportCell} font-mono`}>{item.expectedValue}</td>
                          <td className={`${reportCell} font-mono`}>{item.actualValue}</td>
                          <td className={reportCell}>{item.details}</td>
                          <td className={`print-hide ${reportCell} whitespace-nowrap`}>
                            <Link
                              href={`/invoices/${encodeURIComponent(item.invoiceNo)}/print`}
                              className="mr-2 text-[#1d4ed8] underline"
                            >
                              開單
                            </Link>
                            <button
                              type="button"
                              onClick={() => {
                                setCmpA(item.invoiceNo);
                                setCmpB("");
                                setSubTab("compare_bills");
                                void loadCompareBills(item.invoiceNo, "");
                              }}
                              className="text-[#0f766e] underline"
                            >
                              對照
                            </button>
                          </td>
                        </tr>
                      ))}
                      {chkData.issues.length === 0 ? (
                        <tr>
                          <td colSpan={9} className="p-8 text-center font-semibold text-[#0a7a2f]">
                            全部 {chkData.scannedBillCount.toLocaleString()} 張單據核對正常，無發現異常。
                          </td>
                        </tr>
                      ) : null}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="p-6 text-center text-[12px]">讀取中…</div>
              )}
            </ReportPaper>
          </div>
        </>
      ) : null}

      {/* ================================================================= */}
      {/* SUB-TAB 2: fmCompareResult — Compare Same / Related Bills         */}
      {/* ================================================================= */}
      {subTab === "compare_bills" ? (
        <>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void loadCompareBills(cmpA, cmpB);
            }}
            className="print-hide flex flex-wrap items-center gap-2 border-b border-[#aca899] bg-[#f0f0f0] p-2 text-[12px]"
          >
            <label className="flex items-center gap-1">
              基準單號 A *
              <AutoSuggestInput
                theme="legacy"
                name="compareBillA"
                suggestKind="invoice"
                historyKey="office31_cmp_a"
                value={cmpA}
                onChange={(e) => setCmpA(e.target.value)}
                onValueSelect={(val) => {
                  setCmpA(val);
                  void loadCompareBills(val, cmpB);
                }}
                placeholder="例如 R992612180110128581"
                className={`${reportInput} w-52 font-mono`}
              />
            </label>
            <label className="flex items-center gap-1">
              對比單號 B (留空 = 查同單歷史及相關單)
              <AutoSuggestInput
                theme="legacy"
                name="compareBillB"
                suggestKind="invoice"
                historyKey="office31_cmp_b"
                value={cmpB}
                onChange={(e) => setCmpB(e.target.value)}
                onValueSelect={(val) => {
                  setCmpB(val);
                  if (cmpA.trim()) void loadCompareBills(cmpA, val);
                }}
                placeholder="可選：另一張相關單號"
                className={`${reportInput} w-52 font-mono`}
              />
            </label>
            <button type="submit" disabled={cmpLoading || !cmpA.trim()} className={reportBtn}>
              {cmpLoading ? "比對中…" : "執行比較"}
            </button>
            {cmpData?.billB ? (
              <button
                type="button"
                onClick={() => {
                  downloadExcelFile(`compare-${cmpData.billA.header.invoiceNo}-vs-${cmpData.billB!.header.invoiceNo}.xlsx`, [
                    ["狀態", "條碼 SKU", "貨品名稱", "單A數量", "單B數量", "數量差", "單A單價", "單B單價", "單A金額", "單B金額", "金額差"],
                    ...cmpData.lineDiffs.map((d) => [
                      d.diffKind,
                      d.sku,
                      d.name,
                      d.qtyA,
                      d.qtyB,
                      d.qtyDelta,
                      d.priceA.toFixed(2),
                      d.priceB.toFixed(2),
                      d.totalA.toFixed(2),
                      d.totalB.toFixed(2),
                      d.totalDelta.toFixed(2),
                    ]),
                  ]);
                }}
                className={reportBtn}
              >
                匯出比較 Excel
              </button>
            ) : null}
          </form>

          <div className="legacy-report-scroll min-h-0 flex-1 overflow-auto bg-white">
            <ReportPaper
              reportTitle="單據比較及修改歷程對照 (Office3.1 Compare Bill)"
              legacyCode="fmCompareResult"
              subtitle={
                cmpData
                  ? cmpData.billB
                    ? `比較相關單：${cmpData.billA.header.invoiceNo} vs ${cmpData.billB.header.invoiceNo}`
                    : `單據歷程與同客相關單：${cmpData.billA.header.invoiceNo}`
                  : "請輸入單號 A（及可選單號 B）執行比較"
              }
              shopLabel={shopLabel}
            >
              {cmpData ? (
                <div className="space-y-4">
                  {/* Side-by-side headers */}
                  <div className={`grid gap-3 ${cmpData.billB ? "md:grid-cols-2" : "md:grid-cols-1"}`}>
                    {[
                      { label: "基準單 A", b: cmpData.billA },
                      ...(cmpData.billB ? [{ label: "對比單 B", b: cmpData.billB }] : []),
                    ].map(({ label, b }) => (
                      <div key={label} className="border border-[#7f9db9] bg-[#f8fbff] p-3 text-[12px]">
                        <div className="flex items-center justify-between border-b border-[#aca899] pb-1 font-bold">
                          <span>
                            {label} · <span className="font-mono">{b.header.invoiceNo}</span> ({b.header.docType})
                          </span>
                          <Link
                            href={`/invoices/${encodeURIComponent(b.header.invoiceNo)}/print`}
                            className="print-hide text-[11px] font-normal text-[#1d4ed8] underline"
                          >
                            開啟列印頁
                          </Link>
                        </div>
                        <div className="mt-2 grid grid-cols-2 gap-1 text-[11px]">
                          <div>日期：{b.header.businessDate}</div>
                          <div>狀態：{b.header.status} / {b.header.paymentStatus}</div>
                          <div>客戶：{b.header.customerName} {b.header.customerLegacyId ? `(${b.header.customerLegacyId})` : ""}</div>
                          <div>職員：{b.header.staffName || "-"}</div>
                          <div>折前：{fmtAmt(b.header.grossAmountHkd)} · 折扣：{fmtAmt(b.header.discountAmountHkd)}</div>
                          <div className="font-bold">
                            淨額：HK${fmtAmt(b.header.netAmountHkd)} · 已付：{fmtAmt(b.header.paidAmountHkd)} · 尚欠：{fmtAmt(b.header.balanceDueHkd)}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Line-by-line comparison when Bill B is selected */}
                  {cmpData.billB && cmpData.headerDiff ? (
                    <div>
                      <div className="mb-1 flex flex-wrap items-center justify-between text-[12px] font-bold">
                        <span>貨品明細差異對照 (B − A)</span>
                        <span className="font-mono">
                          淨額差異：{cmpData.headerDiff.netDeltaHkd >= 0 ? "+" : ""}
                          {fmtAmt(cmpData.headerDiff.netDeltaHkd)} · 已付差異：{cmpData.headerDiff.paidDeltaHkd >= 0 ? "+" : ""}
                          {fmtAmt(cmpData.headerDiff.paidDeltaHkd)}
                        </span>
                      </div>
                      <table className={reportTable}>
                        <thead>
                          <tr className={reportHeader}>
                            <th className="px-2 py-1 font-bold">比對狀態</th>
                            <th className="px-2 py-1 font-bold">SKU</th>
                            <th className="px-2 py-1 font-bold">貨品名稱</th>
                            <th className="px-2 py-1 text-right font-bold">單A數量</th>
                            <th className="px-2 py-1 text-right font-bold">單B數量</th>
                            <th className="px-2 py-1 text-right font-bold">數量差</th>
                            <th className="px-2 py-1 text-right font-bold">單A金額</th>
                            <th className="px-2 py-1 text-right font-bold">單B金額</th>
                            <th className="px-2 py-1 text-right font-bold">金額差</th>
                          </tr>
                        </thead>
                        <tbody>
                          {cmpData.lineDiffs.map((d) => (
                            <tr
                              key={d.sku}
                              className={
                                d.diffKind === "MATCH"
                                  ? "bg-white"
                                  : d.diffKind === "ONLY_A"
                                    ? "bg-[#fff1f2]"
                                    : d.diffKind === "ONLY_B"
                                      ? "bg-[#ecfdf5]"
                                      : "bg-[#fffbeb]"
                              }
                            >
                              <td className={`${reportCell} font-mono text-[10px] font-bold`}>
                                {d.diffKind === "MATCH"
                                  ? "相同"
                                  : d.diffKind === "ONLY_A"
                                    ? "僅單A有"
                                    : d.diffKind === "ONLY_B"
                                      ? "僅單B有"
                                      : "有變更"}
                              </td>
                              <td className={`${reportCell} font-mono`}>{d.sku}</td>
                              <td className={reportCell}>{d.name}</td>
                              <td className={`${reportCell} text-right font-mono`}>{fmtQty(d.qtyA)}</td>
                              <td className={`${reportCell} text-right font-mono`}>{fmtQty(d.qtyB)}</td>
                              <td className={`${reportCell} text-right font-mono font-bold`}>{d.qtyDelta >= 0 ? `+${fmtQty(d.qtyDelta)}` : fmtQty(d.qtyDelta)}</td>
                              <td className={`${reportCell} text-right font-mono`}>{fmtAmt(d.totalA)}</td>
                              <td className={`${reportCell} text-right font-mono`}>{fmtAmt(d.totalB)}</td>
                              <td className={`${reportCell} text-right font-mono font-bold`}>
                                {d.totalDelta >= 0 ? `+${fmtAmt(d.totalDelta)}` : fmtAmt(d.totalDelta)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : null}

                  {/* Related bills of the same customer (quick click to load as Bill B) */}
                  {cmpData.billA.relatedBills.length > 0 ? (
                    <div className="print-hide border border-[#aca899] bg-[#fafafa] p-3">
                      <div className="mb-1.5 text-[12px] font-bold">
                        同客戶相關單據 (點擊直接作為對比單 B)
                      </div>
                      <div className="flex flex-wrap gap-1.5 text-[11px]">
                        {cmpData.billA.relatedBills.map((rb) => (
                          <button
                            key={rb.invoiceNo}
                            type="button"
                            onClick={() => {
                              setCmpB(rb.invoiceNo);
                              void loadCompareBills(cmpData.billA.header.invoiceNo, rb.invoiceNo);
                            }}
                            className={`border px-2 py-1 font-mono ${
                              cmpB === rb.invoiceNo
                                ? "border-[#1d3f72] bg-[#1d3f72] text-white"
                                : "border-[#7f9db9] bg-white hover:bg-[#e8eef5]"
                            }`}
                          >
                            {rb.invoiceNo} · {rb.businessDate} · HK${fmtAmt(rb.netAmountHkd)} ({rb.docType})
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : null}

                  {/* Same-bill audit trail & payments */}
                  <div className="grid gap-4 md:grid-cols-2">
                    <div>
                      <div className="mb-1 text-[12px] font-bold">單據 A 收款紀錄 ({cmpData.billA.payments.length})</div>
                      <table className={reportTable}>
                        <thead>
                          <tr className={reportHeader}>
                            <th className="px-2 py-1 font-bold">日期</th>
                            <th className="px-2 py-1 font-bold">方式</th>
                            <th className="px-2 py-1 text-right font-bold">金額</th>
                            <th className="px-2 py-1 font-bold">參考/狀態</th>
                          </tr>
                        </thead>
                        <tbody>
                          {cmpData.billA.payments.map((p) => (
                            <tr key={p.id} className={p.voided ? "bg-[#fff1f2] line-through" : "bg-white"}>
                              <td className={`${reportCell} font-mono`}>{p.businessDate}</td>
                              <td className={`${reportCell} font-mono`}>{p.tenderCode}</td>
                              <td className={`${reportCell} text-right font-mono`}>{fmtAmt(p.amountHkd)}</td>
                              <td className={reportCell}>{p.referenceNo || (p.voided ? "VOIDED" : "-")}</td>
                            </tr>
                          ))}
                          {cmpData.billA.payments.length === 0 ? (
                            <tr><td colSpan={4} className="p-3 text-center text-[#666]">無收款紀錄</td></tr>
                          ) : null}
                        </tbody>
                      </table>
                    </div>

                    <div>
                      <div className="mb-1 text-[12px] font-bold">單據 A 更改審計紀錄 (MaintLog · {cmpData.billA.audits.length})</div>
                      <table className={reportTable}>
                        <thead>
                          <tr className={reportHeader}>
                            <th className="px-2 py-1 font-bold">時間</th>
                            <th className="px-2 py-1 font-bold">操作</th>
                            <th className="px-2 py-1 font-bold">職員</th>
                            <th className="px-2 py-1 font-bold">摘要</th>
                          </tr>
                        </thead>
                        <tbody>
                          {cmpData.billA.audits.map((a) => (
                            <tr key={a.id} className="bg-white">
                              <td className={`${reportCell} font-mono text-[10px]`}>{a.createdAtIso.slice(0, 16).replace("T", " ")}</td>
                              <td className={`${reportCell} font-mono text-[10px] font-semibold`}>{a.action}</td>
                              <td className={reportCell}>{a.staffName || "-"}</td>
                              <td className={`${reportCell} max-w-[220px] truncate font-mono text-[10px]`}>
                                {a.details ? JSON.stringify(a.details) : "-"}
                              </td>
                            </tr>
                          ))}
                          {cmpData.billA.audits.length === 0 ? (
                            <tr><td colSpan={4} className="p-3 text-center text-[#666]">暫無審計修改紀錄</td></tr>
                          ) : null}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="p-8 text-center text-[12px] text-[#666]">
                  請於上方輸入單號 A（如 `R99...` 或 `INV-...`）進行單據歷程檢視或兩單對比。
                </div>
              )}
            </ReportPaper>
          </div>
        </>
      ) : null}

      {/* ================================================================= */}
      {/* SUB-TAB 3: fmCost — Verify Cost & FIFO Valuation                  */}
      {/* ================================================================= */}
      {subTab === "cost_fifo" ? (
        <>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void loadCostOrFifo();
            }}
            className="print-hide flex flex-wrap items-center gap-2 border-b border-[#aca899] bg-[#f0f0f0] p-2 text-[12px]"
          >
            <div className="flex gap-1">
              <button
                type="button"
                onClick={() => {
                  setCostMode("verify");
                  if (!verifyData) void loadCostOrFifo("verify");
                }}
                className={`border border-[#7f9db9] px-2.5 py-1 ${
                  costMode === "verify" ? "bg-[#316ac5] font-bold text-white" : "bg-white text-black"
                }`}
              >
                核對成本異常 (Verify Cost)
              </button>
              <button
                type="button"
                onClick={() => {
                  setCostMode("fifo");
                  if (!fifoData) void loadCostOrFifo("fifo");
                }}
                className={`border border-[#7f9db9] px-2.5 py-1 ${
                  costMode === "fifo" ? "bg-[#316ac5] font-bold text-white" : "bg-white text-black"
                }`}
              >
                FIFO 先進先出成本估值 (Calculate FIFO)
              </button>
            </div>
            <select value={costCat} onChange={(e) => setCostCat(e.target.value)} className={reportInput}>
              <option value="">全部分類</option>
              {categories.map((c) => (
                <option key={c.legacyC1} value={String(c.legacyC1)}>
                  {c.legacyC1} - {c.nameZh || c.nameEn}
                </option>
              ))}
            </select>
            <AutoSuggestInput
              theme="legacy"
              type="search"
              suggestKind="product"
              historyKey="office31_cost_q"
              value={costQ}
              onChange={(e) => setCostQ(e.target.value)}
              onValueSelect={(val) => {
                setCostQ(val);
                void loadCostOrFifo(undefined, val);
              }}
              placeholder="搜尋 SKU / UBC / 貨品"
              className={`${reportInput} w-40`}
            />
            {costMode === "verify" ? (
              <label>
                入價偏差門檻 %
                <input
                  type="number"
                  min={5}
                  max={200}
                  value={costDriftPct}
                  onChange={(e) => setCostDriftPct(e.target.value)}
                  className={`${reportInput} ml-1 w-16 text-right`}
                />
              </label>
            ) : (
              <>
                <label>
                  存貨價值於 (As At)
                  <input
                    type="date"
                    value={fifoAsOfDate}
                    onChange={(e) => setFifoAsOfDate(e.target.value)}
                    className={`${reportInput} ml-1`}
                  />
                </label>
                <label className="flex items-center gap-1">
                  <input type="checkbox" checked={fifoPositiveOnly} onChange={(e) => setFifoPositiveOnly(e.target.checked)} />
                  僅有存貨(&gt;0)
                </label>
              </>
            )}
            <div className="ml-auto flex gap-1.5">
              <button type="submit" disabled={costLoading} className={reportBtn}>
                {costLoading ? "計算中…" : "重新計算"}
              </button>
              <button
                type="button"
                disabled={costMode === "verify" ? !verifyData : !fifoData}
                onClick={() => {
                  if (costMode === "verify" && verifyData) {
                    downloadExcelFile(`office31-verify-cost-${today}.xlsx`, [
                      ["SKU", "UBC", "貨品名稱", "主分類", "現存量", "累計銷量", "售價", "平均成本", "最新入貨價", "毛利率%", "嚴重性", "異常項目", "詳細說明"],
                      ...verifyData.findings.map((f) => [
                        f.sku,
                        f.ubc,
                        f.name,
                        f.categoryName,
                        f.onHandQty,
                        f.soldQty,
                        f.sellPriceHkd.toFixed(2),
                        f.avgCostHkd.toFixed(2),
                        f.lastCostHkd.toFixed(2),
                        f.marginPct.toFixed(1),
                        f.severity,
                        f.issueLabelZh,
                        f.details,
                      ]),
                    ]);
                  } else if (costMode === "fifo" && fifoData) {
                    downloadExcelFile(`office31-fifo-valuation-${fifoData.asOfDate}.xlsx`, [
                      ["SKU", "UBC", "貨品名稱", "主分類", "結算存貨量", "平均成本", "平均成本總值", "FIFO單位成本", "FIFO存貨總值", "差異(FIFO-均)", "批次數", "最新批次日", "來源"],
                      ...fifoData.rows.map((r) => [
                        r.sku,
                        r.ubc,
                        r.name,
                        r.categoryName,
                        r.asOfQty,
                        r.avgCostHkd.toFixed(2),
                        r.avgValueHkd.toFixed(2),
                        r.fifoUnitCostHkd.toFixed(2),
                        r.fifoValueHkd.toFixed(2),
                        r.varianceFifoVsAvgHkd.toFixed(2),
                        r.fifoLayerCount,
                        r.newestLayerDate ?? "",
                        r.costSource,
                      ]),
                    ]);
                  }
                }}
                className={reportBtn}
              >
                匯出 Excel
              </button>
            </div>
          </form>

          <div className="legacy-report-scroll min-h-0 flex-1 overflow-auto bg-white">
            {costMode === "verify" ? (
              <ReportPaper
                reportTitle="貨品成本異常核對報告 (Office3.1 Verify Cost)"
                legacyCode="fmCost · Verify Cost"
                subtitle={`掃描貨品: ${verifyData?.scannedProducts ?? 0} 項 · 異常: ${verifyData?.totalFindings ?? 0} 項`}
                shopLabel={shopLabel}
                recordCount={verifyData?.findings.length}
              >
                {verifyData ? (
                  <div className="space-y-3">
                    <div className="grid grid-cols-2 gap-2 text-[11px] sm:grid-cols-5">
                      <div className="border border-[#aca899] bg-[#fff5f5] p-2">
                        <div className="text-[#900]">成本高於售價 (負毛利)</div>
                        <div className="font-mono text-[15px] font-bold text-[#c00000]">{verifyData.byCode.COST_EXCEEDS_PRICE ?? 0}</div>
                      </div>
                      <div className="border border-[#aca899] bg-[#fff5f5] p-2">
                        <div className="text-[#900]">有存貨但成本為零</div>
                        <div className="font-mono text-[15px] font-bold text-[#c00000]">{verifyData.byCode.ZERO_COST_WITH_STOCK ?? 0}</div>
                      </div>
                      <div className="border border-[#aca899] bg-[#fffbea] p-2">
                        <div className="text-[#7a4f00]">有銷售但成本為零</div>
                        <div className="font-mono text-[15px] font-bold text-[#b45309]">{verifyData.byCode.ZERO_COST_WITH_SALES ?? 0}</div>
                      </div>
                      <div className="border border-[#aca899] bg-[#fffbea] p-2">
                        <div className="text-[#7a4f00]">均價與入價偏差 &gt;{costDriftPct}%</div>
                        <div className="font-mono text-[15px] font-bold text-[#b45309]">{verifyData.byCode.COST_DRIFT ?? 0}</div>
                      </div>
                      <div className="border border-[#aca899] bg-white p-2">
                        <div className="text-[#555]">負數成本</div>
                        <div className="font-mono text-[15px] font-bold">{verifyData.byCode.NEGATIVE_COST ?? 0}</div>
                      </div>
                    </div>

                    <table className={reportTable}>
                      <thead>
                        <tr className={reportHeader}>
                          <th className="px-2 py-1 font-bold">SKU</th>
                          <th className="px-2 py-1 font-bold">貨品名稱</th>
                          <th className="px-2 py-1 font-bold">主分類</th>
                          <th className="px-2 py-1 text-right font-bold">現存量</th>
                          <th className="px-2 py-1 text-right font-bold">零售價</th>
                          <th className="px-2 py-1 text-right font-bold">平均成本</th>
                          <th className="px-2 py-1 text-right font-bold">最新入價</th>
                          <th className="px-2 py-1 text-right font-bold">毛利率%</th>
                          <th className="px-2 py-1 font-bold">異常原因</th>
                          <th className="px-2 py-1 font-bold">說明</th>
                        </tr>
                      </thead>
                      <tbody>
                        {verifyData.findings.map((f, i) => (
                          <tr key={`${f.productId}-${i}`} className={i % 2 ? "bg-[#f4f7fa]" : "bg-white"}>
                            <td className={`${reportCell} font-mono`}>{f.sku}</td>
                            <td className={reportCell}>{f.name}</td>
                            <td className={reportCell}>{f.categoryName}</td>
                            <td className={`${reportCell} text-right font-mono`}>{fmtQty(f.onHandQty)}</td>
                            <td className={`${reportCell} text-right font-mono`}>{fmtAmt(f.sellPriceHkd)}</td>
                            <td className={`${reportCell} text-right font-mono font-semibold`}>{fmtAmt(f.avgCostHkd)}</td>
                            <td className={`${reportCell} text-right font-mono`}>{fmtAmt(f.lastCostHkd)}</td>
                            <td className={`${reportCell} text-right font-mono ${f.marginPct < 0 ? "font-bold text-[#c00000]" : ""}`}>
                              {fmtPct(f.marginPct)}
                            </td>
                            <td className={`${reportCell} font-semibold`}>{f.issueLabelZh}</td>
                            <td className={reportCell}>{f.details}</td>
                          </tr>
                        ))}
                        {verifyData.findings.length === 0 ? (
                          <tr><td colSpan={10} className="p-8 text-center font-semibold text-[#0a7a2f]">所有貨品成本核對正常。</td></tr>
                        ) : null}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="p-6 text-center text-[12px]">讀取中…</div>
                )}
              </ReportPaper>
            ) : (
              <ReportPaper
                reportTitle="FIFO 先進先出成本與平均成本比較估值 (Office3.1 Calculate FIFO Cost)"
                legacyCode="fmCost · FIFO vs AvgCost"
                subtitle={`結算基準日 (Stock Value as at): ${fifoData?.asOfDate ?? fifoAsOfDate}`}
                shopLabel={shopLabel}
                recordCount={fifoData?.rows.length}
              >
                {fifoData ? (
                  <div className="space-y-3">
                    <div className="grid grid-cols-2 gap-2 text-[12px] sm:grid-cols-4">
                      <div className="border border-[#aca899] bg-[#f8fafc] p-2">
                        <div className="text-[10px] text-[#555]">平均成本總存貨值 (Avg)</div>
                        <div className="font-mono text-[15px] font-bold">HK${fmtAmt(fifoData.totals.avgValueHkd)}</div>
                      </div>
                      <div className="border border-[#aca899] bg-[#eff6ff] p-2">
                        <div className="text-[10px] text-[#1e40af]">FIFO 存貨總值 (FIFO)</div>
                        <div className="font-mono text-[15px] font-bold text-[#1e40af]">HK${fmtAmt(fifoData.totals.fifoValueHkd)}</div>
                      </div>
                      <div className="border border-[#aca899] bg-white p-2">
                        <div className="text-[10px] text-[#555]">估值差異 (FIFO − Avg)</div>
                        <div className={`font-mono text-[15px] font-bold ${fifoData.totals.varianceHkd !== 0 ? "text-[#b45309]" : ""}`}>
                          {fifoData.totals.varianceHkd >= 0 ? "+" : ""}HK${fmtAmt(fifoData.totals.varianceHkd)}
                        </div>
                      </div>
                      <div className="border border-[#aca899] bg-white p-2">
                        <div className="text-[10px] text-[#555]">具完整入貨批次 SKU / 總 SKU</div>
                        <div className="font-mono text-[15px] font-bold">
                          {fifoData.totals.fifoCoveredSkus} / {fifoData.totals.skuCount}
                        </div>
                      </div>
                    </div>

                    <table className={reportTable}>
                      <thead>
                        <tr className={reportHeader}>
                          <th className="px-2 py-1 font-bold">SKU</th>
                          <th className="px-2 py-1 font-bold">貨品名稱</th>
                          <th className="px-2 py-1 font-bold">主分類</th>
                          <th className="px-2 py-1 text-right font-bold">基準日存量</th>
                          <th className="px-2 py-1 text-right font-bold">平均成本</th>
                          <th className="px-2 py-1 text-right font-bold">平均估值</th>
                          <th className="px-2 py-1 text-right font-bold">FIFO 單價</th>
                          <th className="px-2 py-1 text-right font-bold">FIFO 估值</th>
                          <th className="px-2 py-1 text-right font-bold">差異 (FIFO-均)</th>
                          <th className="px-2 py-1 font-bold">批次/來源</th>
                        </tr>
                      </thead>
                      <tbody>
                        {fifoData.rows.map((r, i) => (
                          <tr key={r.productId} className={i % 2 ? "bg-[#f4f7fa]" : "bg-white"}>
                            <td className={`${reportCell} font-mono`}>{r.sku}</td>
                            <td className={reportCell}>{r.name}</td>
                            <td className={reportCell}>{r.categoryName}</td>
                            <td className={`${reportCell} text-right font-mono`}>{fmtQty(r.asOfQty)}</td>
                            <td className={`${reportCell} text-right font-mono`}>{fmtAmt(r.avgCostHkd)}</td>
                            <td className={`${reportCell} text-right font-mono`}>{fmtAmt(r.avgValueHkd)}</td>
                            <td className={`${reportCell} text-right font-mono font-semibold text-[#1e40af]`}>{fmtAmt(r.fifoUnitCostHkd)}</td>
                            <td className={`${reportCell} text-right font-mono font-semibold text-[#1e40af]`}>{fmtAmt(r.fifoValueHkd)}</td>
                            <td className={`${reportCell} text-right font-mono ${Math.abs(r.varianceFifoVsAvgHkd) > 0.01 ? "font-bold text-[#b45309]" : ""}`}>
                              {r.varianceFifoVsAvgHkd >= 0 ? `+${fmtAmt(r.varianceFifoVsAvgHkd)}` : fmtAmt(r.varianceFifoVsAvgHkd)}
                            </td>
                            <td className={`${reportCell} font-mono text-[10px]`}>
                              {r.costSource === "FIFO_LAYERS"
                                ? `FIFO(${r.fifoLayerCount}批 · ${r.newestLayerDate})`
                                : r.costSource === "PARTIAL_FALLBACK"
                                  ? `部分FIFO(${r.fifoLayerCount}批)+均價`
                                  : "沿用平均成本"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot>
                        <tr className={reportTotalRow}>
                          <td className={reportCell} colSpan={3}>總計 ({fifoData.totals.skuCount} 項 SKU)</td>
                          <td className={`${reportCell} text-right font-mono`}>{fmtQty(fifoData.totals.totalQty)}</td>
                          <td className={reportCell} />
                          <td className={`${reportCell} text-right font-mono`}>{fmtAmt(fifoData.totals.avgValueHkd)}</td>
                          <td className={reportCell} />
                          <td className={`${reportCell} text-right font-mono`}>{fmtAmt(fifoData.totals.fifoValueHkd)}</td>
                          <td className={`${reportCell} text-right font-mono`}>{fmtAmt(fifoData.totals.varianceHkd)}</td>
                          <td className={reportCell} />
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                ) : (
                  <div className="p-6 text-center text-[12px]">讀取中…</div>
                )}
              </ReportPaper>
            )}
          </div>
        </>
      ) : null}

      {/* ================================================================= */}
      {/* SUB-TAB 4: Customer Accumulated Sales, Auto Grade & Birthday      */}
      {/* ================================================================= */}
      {subTab === "customer_grades" ? (
        <>
          <div className="print-hide space-y-1.5 border-b border-[#aca899] bg-[#f0f0f0] p-2 text-[12px]">
            <div className="flex flex-wrap items-center gap-2">
              <label>
                消費由
                <input type="date" value={cgFrom} onChange={(e) => setCgFrom(e.target.value)} className={`${reportInput} ml-1`} />
              </label>
              <label>
                至
                <input type="date" value={cgTo} onChange={(e) => setCgTo(e.target.value)} className={`${reportInput} ml-1`} />
              </label>
              <select value={cgBirthMonth} onChange={(e) => setCgBirthMonth(e.target.value)} className={reportInput}>
                <option value="">全部生日月份</option>
                {Array.from({ length: 12 }, (_, idx) => idx + 1).map((m) => (
                  <option key={m} value={String(m)}>
                    {m} 月壽星
                  </option>
                ))}
              </select>
              <select value={cgGradeId} onChange={(e) => setCgGradeId(e.target.value)} className={reportInput}>
                <option value="">全部客戶級別</option>
                {(cgData?.grades ?? []).map((g) => (
                  <option key={g.id} value={String(g.id)}>
                    {g.nameZh || g.nameEn} ({(g.defaultDiscountRate * 100).toFixed(0)}%)
                  </option>
                ))}
              </select>
              <input
                type="search"
                value={cgQ}
                onChange={(e) => setCgQ(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void loadCustomerGrades();
                  }
                }}
                placeholder="客戶編號 / 姓名 / 電話"
                className={`${reportInput} w-40`}
              />
              <label className="flex items-center gap-1">
                <input type="checkbox" checked={cgOnlyAr} onChange={(e) => setCgOnlyAr(e.target.checked)} />
                僅有結欠(AR)
              </label>
              <label className="flex items-center gap-1">
                <input type="checkbox" checked={cgOnlyUpgrades} onChange={(e) => setCgOnlyUpgrades(e.target.checked)} />
                僅可自動升級
              </label>
              <div className="ml-auto flex gap-1.5">
                <button type="button" disabled={cgLoading} onClick={() => void loadCustomerGrades()} className={reportBtn}>
                  {cgLoading ? "重計中…" : "重新計算累計消費"}
                </button>
                <button
                  type="button"
                  disabled={!cgData}
                  onClick={() => {
                    if (!cgData) return;
                    downloadExcelFile(`office31-customer-grades-${today}.xlsx`, [
                      ["客戶編號", "姓名", "電話", "電郵", "生日", "現有級別", "建議升級", "積分", "單數", "累計消費$", "單均消費$", "尚欠結餘(AR)$", "最後交易日"],
                      ...cgData.rows.map((r) => [
                        r.legacyId,
                        r.nameZh || r.nameEn,
                        r.phone,
                        r.email,
                        r.birthdayText,
                        r.currentGradeName,
                        r.recommendedGradeName,
                        r.pointsBalance,
                        r.billCount,
                        r.accumulatedSalesHkd.toFixed(2),
                        r.avgPerBillHkd.toFixed(2),
                        r.arBalanceHkd.toFixed(2),
                        r.lastTxDate ?? "",
                      ]),
                    ]);
                  }}
                  className={reportBtn}
                >
                  匯出 Excel
                </button>
              </div>
            </div>

            {/* Auto-Grade Spend Threshold Rules */}
            {cgData && cgData.grades.length > 0 ? (
              <div className="flex flex-wrap items-center gap-2 border-t border-[#d4d0c8] pt-1.5 text-[11px]">
                <span className="font-bold text-[#1d3f72]">自動升級門檻 (HK$ 累計消費滿)：</span>
                {cgData.grades.map((g) => (
                  <label key={g.id} className="inline-flex items-center gap-1 rounded border border-[#7f9db9] bg-white px-2 py-0.5">
                    <span>{g.nameZh || g.nameEn}:</span>
                    <input
                      type="number"
                      min={0}
                      placeholder="不設"
                      value={cgThresholds[g.id] ?? ""}
                      onChange={(e) => setCgThresholds((prev) => ({ ...prev, [g.id]: e.target.value }))}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          void loadCustomerGrades();
                        }
                      }}
                      className="w-20 border-b border-[#7f9db9] px-1 text-right font-mono outline-none"
                    />
                  </label>
                ))}
                <button
                  type="button"
                  disabled={cgLoading}
                  onClick={() => void loadCustomerGrades()}
                  className="border border-[#1d3f72] bg-[#e8eef5] px-2.5 py-0.5 font-bold text-[#1d3f72] hover:bg-[#dbe6f5]"
                >
                  預覽自動升級名單
                </button>
                {cgData.rows.some((r) => r.recommendedGradeId !== null) ? (
                  <button
                    type="button"
                    disabled={cgApplying}
                    onClick={() => void applyAutoGrades()}
                    className="border border-[#0a7a2f] bg-[#0a7a2f] px-3 py-0.5 font-bold text-white hover:bg-[#086325] disabled:opacity-40"
                  >
                    {cgApplying
                      ? "套用中…"
                      : `套用升級 (${cgData.rows.filter((r) => r.recommendedGradeId !== null).length} 位 · L5)`}
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>

          <div className="legacy-report-scroll min-h-0 flex-1 overflow-auto bg-white">
            <ReportPaper
              reportTitle="會員累計消費重計、自動級別升級及結欠分析 (Office3.1 Accumulated Sales & Auto Grade)"
              legacyCode="Office3.1 · Auto Grade / Member Balance"
              subtitle={`統計期間: ${cgFrom || "全部歷史"} 至 ${cgTo || "今日"}${cgBirthMonth ? ` · ${cgBirthMonth}月壽星` : ""}`}
              shopLabel={shopLabel}
              recordCount={cgData?.rows.length}
            >
              {cgData ? (
                <div className="space-y-3">
                  {/* Grade breakdown summary */}
                  <div className="flex flex-wrap gap-2 text-[11px]">
                    {cgData.gradeSummary.map((gs) => (
                      <div key={gs.gradeName} className="border border-[#aca899] bg-[#f8fafc] px-3 py-1.5">
                        <div className="font-bold">{gs.gradeName} ({gs.customerCount} 人)</div>
                        <div className="font-mono text-[#333]">
                          累計: HK${fmtAmt(gs.totalSpendHkd)} · AR: HK${fmtAmt(gs.totalArHkd)}
                        </div>
                      </div>
                    ))}
                  </div>

                  <table className={reportTable}>
                    <thead>
                      <tr className={reportHeader}>
                        <th className="px-2 py-1 font-bold">客戶編號</th>
                        <th className="px-2 py-1 font-bold">客戶姓名</th>
                        <th className="px-2 py-1 font-bold">電話</th>
                        <th className="px-2 py-1 font-bold">生日</th>
                        <th className="px-2 py-1 font-bold">現有級別</th>
                        <th className="px-2 py-1 font-bold">建議自動升級</th>
                        <th className="px-2 py-1 text-right font-bold">積分</th>
                        <th className="px-2 py-1 text-right font-bold">單數</th>
                        <th className="px-2 py-1 text-right font-bold">累計消費$</th>
                        <th className="px-2 py-1 text-right font-bold">單均消費$</th>
                        <th className="px-2 py-1 text-right font-bold">尚欠結餘$</th>
                        <th className="px-2 py-1 font-bold">最後交易</th>
                      </tr>
                    </thead>
                    <tbody>
                      {cgData.rows.map((r, i) => (
                        <tr
                          key={r.customerId}
                          className={
                            r.recommendedGradeId
                              ? "bg-[#ecfdf5]"
                              : i % 2
                                ? "bg-[#f4f7fa]"
                                : "bg-white"
                          }
                        >
                          <td className={`${reportCell} font-mono`}>{r.legacyId}</td>
                          <td className={reportCell}>{r.nameZh || r.nameEn}</td>
                          <td className={`${reportCell} font-mono`}>{r.phone || "-"}</td>
                          <td className={`${reportCell} font-mono`}>{r.birthdayText || "-"}</td>
                          <td className={reportCell}>{r.currentGradeName}</td>
                          <td className={`${reportCell} font-bold text-[#0a7a2f]`}>
                            {r.recommendedGradeName ? `→ ${r.recommendedGradeName}` : "-"}
                          </td>
                          <td className={`${reportCell} text-right font-mono`}>{r.pointsBalance.toLocaleString()}</td>
                          <td className={`${reportCell} text-right font-mono`}>{r.billCount}</td>
                          <td className={`${reportCell} text-right font-mono font-semibold`}>{fmtAmt(r.accumulatedSalesHkd)}</td>
                          <td className={`${reportCell} text-right font-mono`}>{fmtAmt(r.avgPerBillHkd)}</td>
                          <td className={`${reportCell} text-right font-mono ${r.arBalanceHkd > 0 ? "font-bold text-[#c00000]" : ""}`}>
                            {fmtAmt(r.arBalanceHkd)}
                          </td>
                          <td className={`${reportCell} font-mono`}>{r.lastTxDate ?? "-"}</td>
                        </tr>
                      ))}
                      {cgData.rows.length === 0 ? (
                        <tr><td colSpan={12} className="p-8 text-center text-[#666]">沒有符合篩選條件的客戶紀錄</td></tr>
                      ) : null}
                    </tbody>
                    <tfoot>
                      <tr className={reportTotalRow}>
                        <td className={reportCell} colSpan={7}>
                          合計 ({cgData.totals.totalCustomers} 位客戶 · 可升級 {cgData.totals.upgradeCandidatesCount} 位)
                        </td>
                        <td className={reportCell} />
                        <td className={`${reportCell} text-right font-mono`}>{fmtAmt(cgData.totals.totalAccumulatedSalesHkd)}</td>
                        <td className={reportCell} />
                        <td className={`${reportCell} text-right font-mono`}>{fmtAmt(cgData.totals.totalArBalanceHkd)}</td>
                        <td className={reportCell} />
                      </tr>
                    </tfoot>
                  </table>
                </div>
              ) : (
                <div className="p-6 text-center text-[12px]">讀取中…</div>
              )}
            </ReportPaper>
          </div>
        </>
      ) : null}
    </div>
  );
}
