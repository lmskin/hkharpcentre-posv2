"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { applyPromotionRules, type PromotionRule } from "@hkharp/domain/promotion-engine";
import { formatHkd } from "@hkharp/domain/money";
import { downloadExcelFile } from "@/components/reports/ReportShell";

type PromoTab = "rules" | "coupons";

interface CouponItem {
  sno: string;
  code: string;
  title: string;
  faceValueHkd: number;
  minSpendHkd: number;
  expiryDate: string;
  status: "available" | "issued" | "redeemed" | "voided";
  createdAtIso: string;
}

const ACTION_TYPES = [
  { value: "PERCENT_OFF", label: "折扣百分比 (PERCENT_OFF)" },
  { value: "FIXED_PRICE", label: "固定特價 (FIXED_PRICE)" },
  { value: "AMOUNT_OFF", label: "滿額直減 (AMOUNT_OFF)" },
  { value: "MIX_MATCH", label: "組合優惠 (MIX_MATCH)" },
] as const;

export default function PromotionsBackOfficePage() {
  const [tab, setTab] = useState<PromoTab>("rules");
  const [rules, setRules] = useState<PromotionRule[]>([]);
  const [coupons, setCoupons] = useState<CouponItem[]>([]);
  const [msg, setMsg] = useState("");
  const [msgIsErr, setMsgIsErr] = useState(false);
  const [busy, setBusy] = useState(false);

  // Rule form state
  const [editingId, setEditingId] = useState<number | null>(null);
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [priority, setPriority] = useState("10");
  const [stackable, setStackable] = useState(true);
  const [validFromIso, setValidFromIso] = useState("");
  const [validToIso, setValidToIso] = useState("");
  const [targetSkusText, setTargetSkusText] = useState("");
  const [targetC1Text, setTargetC1Text] = useState("");
  const [minQty, setMinQty] = useState("");
  const [minSubtotal, setMinSubtotal] = useState("");
  const [actionType, setActionType] = useState<"PERCENT_OFF" | "FIXED_PRICE" | "AMOUNT_OFF" | "MIX_MATCH">("PERCENT_OFF");
  const [actionValue, setActionValue] = useState("10");
  const [bundleQty, setBundleQty] = useState("3");

  // Live simulator
  const [simSku, setSimSku] = useState("210810");
  const [simC1, setSimC1] = useState("1");
  const [simQty, setSimQty] = useState("2");
  const [simPrice, setSimPrice] = useState("100");

  // Coupon generator state
  const [cpnPrefix, setCpnPrefix] = useState("HARP");
  const [cpnCount, setCpnCount] = useState("5");
  const [cpnTitle, setCpnTitle] = useState("門市現金優惠券");
  const [cpnFace, setCpnFace] = useState("50");
  const [cpnMinSpend, setCpnMinSpend] = useState("300");
  const [cpnExpiry, setCpnExpiry] = useState("2027-12-31");
  const [cpnStatusFilter, setCpnStatusFilter] = useState("all");

  const flash = (text: string, isErr = false) => {
    setMsg(text);
    setMsgIsErr(isErr);
  };

  const loadData = useCallback(async () => {
    const res = await fetch("/api/erun-maint?section=config");
    if (!res.ok) return flash("未能讀取折扣公式與優惠券設定", true);
    const data = (await res.json()) as { promotionRules?: PromotionRule[]; coupons?: CouponItem[] };
    setRules(Array.isArray(data.promotionRules) ? data.promotionRules : []);
    setCoupons(Array.isArray(data.coupons) ? data.coupons : []);
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  function resetRuleForm() {
    setEditingId(null);
    setCode("");
    setName("");
    setPriority("10");
    setStackable(true);
    setValidFromIso("");
    setValidToIso("");
    setTargetSkusText("");
    setTargetC1Text("");
    setMinQty("");
    setMinSubtotal("");
    setActionType("PERCENT_OFF");
    setActionValue("10");
    setBundleQty("3");
  }

  function selectRule(r: PromotionRule) {
    setEditingId(r.id);
    setCode(r.code);
    setName(r.name);
    setPriority(String(r.priority));
    setStackable(r.stackable);
    setValidFromIso(r.validFromIso ? r.validFromIso.slice(0, 10) : "");
    setValidToIso(r.validToIso ? r.validToIso.slice(0, 10) : "");
    setTargetSkusText((r.targetSkus ?? []).join(", "));
    setTargetC1Text((r.targetCategoryC1 ?? []).join(", "));
    setMinQty(r.minimumQuantity !== undefined ? String(r.minimumQuantity) : "");
    setMinSubtotal(r.minimumSubtotalHkd !== undefined ? String(r.minimumSubtotalHkd) : "");
    setActionType(r.action.type);
    if (r.action.type === "PERCENT_OFF") setActionValue(String(r.action.percent));
    else if (r.action.type === "FIXED_PRICE") setActionValue(String(r.action.unitPriceHkd));
    else if (r.action.type === "AMOUNT_OFF") setActionValue(String(r.action.amountHkd));
    else {
      setBundleQty(String(r.action.requiredQuantity));
      setActionValue(String(r.action.bundlePriceHkd));
    }
  }

  async function persistRules(nextRules: PromotionRule[], okMsg: string) {
    setBusy(true);
    try {
      const res = await fetch("/api/erun-maint", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "save_promotion_rules", rules: nextRules }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) return flash(data.error ?? "儲存折扣公式失敗 (需要 L4+)", true);
      setRules(nextRules);
      flash(okMsg, false);
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveRule(e: React.FormEvent) {
    e.preventDefault();
    const cleanCode = code.trim().toUpperCase();
    const cleanName = name.trim();
    if (!cleanCode || !cleanName) return flash("請輸入編碼及名稱", true);
    const parsedSkus = targetSkusText.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean);
    const parsedC1 = targetC1Text
      .split(/[,\s]+/)
      .map((s) => s.trim())
      .filter((s) => /^\d+$/.test(s))
      .map(Number);

    const valNum = Math.max(0, Number(actionValue || 0));
    const action: PromotionRule["action"] =
      actionType === "PERCENT_OFF"
        ? { type: "PERCENT_OFF", percent: Math.min(100, valNum) }
        : actionType === "FIXED_PRICE"
          ? { type: "FIXED_PRICE", unitPriceHkd: valNum }
          : actionType === "AMOUNT_OFF"
            ? { type: "AMOUNT_OFF", amountHkd: valNum }
            : {
                type: "MIX_MATCH",
                requiredQuantity: Math.max(1, Math.round(Number(bundleQty || 2))),
                bundlePriceHkd: valNum,
              };

    const id = editingId ?? (rules.reduce((m, r) => Math.max(m, r.id), 0) + 1);
    const entry: PromotionRule = {
      id,
      code: cleanCode,
      name: cleanName,
      priority: Math.max(0, Math.round(Number(priority || 10))),
      stackable,
      validFromIso: validFromIso ? `${validFromIso}T00:00:00+08:00` : undefined,
      validToIso: validToIso ? `${validToIso}T23:59:59+08:00` : undefined,
      targetSkus: parsedSkus.length > 0 ? parsedSkus : undefined,
      targetCategoryC1: parsedC1.length > 0 ? parsedC1 : undefined,
      minimumQuantity: minQty.trim() ? Number(minQty) : undefined,
      minimumSubtotalHkd: minSubtotal.trim() ? Number(minSubtotal) : undefined,
      action,
    };
    const nextRules = editingId ? rules.map((r) => (r.id === id ? entry : r)) : [...rules, entry];
    await persistRules(nextRules, editingId ? `已更新折扣公式 ${cleanCode}` : `已新增折扣公式 ${cleanCode}`);
    resetRuleForm();
  }

  const simResult = useMemo(() => {
    const qty = Math.max(0, Number(simQty || 0));
    const price = Math.max(0, Number(simPrice || 0));
    const c1 = Number(simC1 || 0);
    return applyPromotionRules([{ sku: simSku.trim(), categoryC1: c1, quantity: qty, unitPriceHkd: price }], rules);
  }, [rules, simSku, simC1, simQty, simPrice]);

  const filteredCoupons = useMemo(
    () => (cpnStatusFilter === "all" ? coupons : coupons.filter((c) => c.status === cpnStatusFilter)),
    [coupons, cpnStatusFilter],
  );

  async function handleGenerateCoupons(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await fetch("/api/erun-maint", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "generate_coupons",
          prefix: cpnPrefix,
          count: Math.max(1, Math.min(200, Number(cpnCount || 1))),
          title: cpnTitle,
          faceValueHkd: Math.max(0, Number(cpnFace || 0)),
          minSpendHkd: Math.max(0, Number(cpnMinSpend || 0)),
          expiryDate: cpnExpiry,
        }),
      });
      const data = (await res.json()) as { coupons?: CouponItem[]; generated?: CouponItem[]; error?: string };
      if (!res.ok) return flash(data.error ?? "產生優惠券失敗 (需要 L4+)", true);
      setCoupons(data.coupons ?? []);
      flash(`已產生 ${data.generated?.length ?? 0} 張優惠券`);
    } finally {
      setBusy(false);
    }
  }

  async function handleCouponStatus(codeVal: string, status: CouponItem["status"]) {
    setBusy(true);
    try {
      const res = await fetch("/api/erun-maint", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "update_coupon_status", code: codeVal, status }),
      });
      const data = (await res.json()) as { coupons?: CouponItem[]; error?: string };
      if (!res.ok) return flash(data.error ?? "更新優惠券狀態失敗", true);
      setCoupons(data.coupons ?? []);
      flash(`優惠券 ${codeVal} 狀態已更新為 ${status}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-5 py-3 shadow-xs">
        <div>
          <h1 className="text-lg font-bold text-slate-900">折扣公式 &amp; 優惠券管理 (eRunMaint frmMixMatch / frmCoupon)</h1>
          <p className="text-xs text-slate-500">
            公式會直接同步至 POS 收銀系統自動套用（`promotion_rules`）。
          </p>
        </div>
        <div className="flex gap-1 rounded-lg bg-slate-100 p-0.5 text-xs">
          <button
            type="button"
            onClick={() => setTab("rules")}
            className={`rounded-md px-3 py-1 font-semibold ${tab === "rules" ? "bg-slate-900 text-white" : "text-slate-700 hover:bg-slate-200"}`}
          >
            1. 折扣公式設定 (frmMixMatch)
          </button>
          <button
            type="button"
            onClick={() => setTab("coupons")}
            className={`rounded-md px-3 py-1 font-semibold ${tab === "coupons" ? "bg-slate-900 text-white" : "text-slate-700 hover:bg-slate-200"}`}
          >
            2. 優惠券管理 (frmCoupon)
          </button>
        </div>
      </div>

      {msg ? (
        <div className={`rounded-lg border px-3 py-2 text-xs font-medium ${msgIsErr ? "border-red-300 bg-red-50 text-red-800" : "border-emerald-300 bg-emerald-50 text-emerald-800"}`}>
          {msg}
        </div>
      ) : null}

      {tab === "rules" ? (
        <div className="grid gap-5 lg:grid-cols-12">
          <section className="space-y-4 lg:col-span-7">
            <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-bold text-slate-900">現役折扣公式 ({rules.length})</h2>
                <button
                  type="button"
                  onClick={() =>
                    downloadExcelFile("mixmatch-rules.xlsx", [
                      ["ID", "編碼", "名稱", "優先次序", "可疊加", "類別", "參數", "適用SKU", "適用C1", "最低數量", "最低消費", "開始日期", "結束日期"],
                      ...rules.map((r) => [
                        r.id,
                        r.code,
                        r.name,
                        r.priority,
                        r.stackable ? "Yes" : "No",
                        r.action.type,
                        JSON.stringify(r.action),
                        (r.targetSkus ?? []).join(","),
                        (r.targetCategoryC1 ?? []).join(","),
                        r.minimumQuantity ?? "",
                        r.minimumSubtotalHkd ?? "",
                        r.validFromIso ?? "",
                        r.validToIso ?? "",
                      ]),
                    ])
                  }
                  className="rounded border border-emerald-300 bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-800 hover:bg-emerald-100"
                >
                  匯出公式設定 Excel
                </button>
              </div>
              <div className="mt-3 max-h-96 overflow-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500">
                      <th className="py-1.5 pr-2">編碼</th>
                      <th className="py-1.5 pr-2">名稱</th>
                      <th className="py-1.5 pr-2">優先</th>
                      <th className="py-1.5 pr-2">優惠內容</th>
                      <th className="py-1.5 text-right">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {rules.map((r) => (
                      <tr key={r.id} onClick={() => selectRule(r)} className={`cursor-pointer ${editingId === r.id ? "bg-indigo-50" : "hover:bg-slate-50"}`}>
                        <td className="py-1.5 pr-2 font-mono font-semibold">{r.code}</td>
                        <td className="py-1.5 pr-2">{r.name}</td>
                        <td className="py-1.5 pr-2 font-mono">{r.priority}{r.stackable ? "" : " (獨佔)"}</td>
                        <td className="py-1.5 pr-2 font-mono text-[11px] text-slate-700">
                          {r.action.type === "PERCENT_OFF" && `${r.action.percent}% OFF`}
                          {r.action.type === "FIXED_PRICE" && `Fixed ${formatHkd(r.action.unitPriceHkd)}`}
                          {r.action.type === "AMOUNT_OFF" && `-${formatHkd(r.action.amountHkd)}`}
                          {r.action.type === "MIX_MATCH" && `${r.action.requiredQuantity} 件 ${formatHkd(r.action.bundlePriceHkd)}`}
                        </td>
                        <td className="py-1.5 text-right" onClick={(e) => e.stopPropagation()}>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void persistRules(rules.filter((x) => x.id !== r.id), `已刪除公式 ${r.code}`)}
                            className="rounded border border-rose-200 bg-rose-50 px-2 py-0.5 text-[10px] font-semibold text-rose-700"
                          >
                            刪除
                          </button>
                        </td>
                      </tr>
                    ))}
                    {rules.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="p-6 text-center text-slate-400">
                          尚未設定折扣公式，可於右側新增並立即同步至收銀機。
                        </td>
                      </tr>
                    ) : null}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs text-xs">
              <div className="font-bold text-slate-900">即時試算模擬器 (Live Test Cart)</div>
              <div className="mt-2 grid grid-cols-4 gap-2">
                <input value={simSku} onChange={(e) => setSimSku(e.target.value)} placeholder="SKU" className="rounded border border-slate-300 px-2 py-1 font-mono" />
                <input type="number" value={simC1} onChange={(e) => setSimC1(e.target.value)} placeholder="C1" className="rounded border border-slate-300 px-2 py-1 font-mono" />
                <input type="number" min="1" value={simQty} onChange={(e) => setSimQty(e.target.value)} placeholder="Qty" className="rounded border border-slate-300 px-2 py-1 font-mono" />
                <input type="number" min="0" value={simPrice} onChange={(e) => setSimPrice(e.target.value)} placeholder="Unit $" className="rounded border border-slate-300 px-2 py-1 font-mono" />
              </div>
              <div className="mt-2 flex flex-wrap items-center justify-between rounded bg-slate-50 px-3 py-2 font-mono">
                <span>套用公式：{simResult.applied.map((a) => `${a.code} (-${formatHkd(a.discountHkd)})`).join(", ") || "無"}</span>
                <span className="font-bold text-emerald-700">折後實付：{formatHkd(simResult.netAmountHkd)}</span>
              </div>
            </div>
          </section>

          <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs lg:col-span-5">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold text-slate-900">{editingId ? `修改公式 #${editingId}` : "新增折扣公式 (L4+)"}</h2>
              <button
                type="button"
                onClick={() => setCode(`MM${String(Date.now()).slice(-6)}`)}
                className="rounded border border-indigo-300 bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold text-indigo-700"
              >
                產新編碼
              </button>
            </div>
            <form onSubmit={(e) => void handleSaveRule(e)} className="mt-3 space-y-2.5 text-xs">
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-medium text-slate-600">編碼 (Code) *</label>
                  <input value={code} onChange={(e) => setCode(e.target.value)} required placeholder="e.g. STR3FOR250" className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1.5 font-mono" />
                </div>
                <div>
                  <label className="block font-medium text-slate-600">優先次序 (小先計)</label>
                  <input type="number" value={priority} onChange={(e) => setPriority(e.target.value)} className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1.5 font-mono" />
                </div>
              </div>
              <div>
                <label className="block font-medium text-slate-600">公式名稱 *</label>
                <input value={name} onChange={(e) => setName(e.target.value)} required placeholder="e.g. 豎琴弦 3 條優惠價" className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1.5" />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-medium text-slate-600">優惠類別</label>
                  <select value={actionType} onChange={(e) => setActionType(e.target.value as typeof actionType)} className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1.5">
                    {ACTION_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-slate-600">
                    {actionType === "PERCENT_OFF" ? "折扣 %" : actionType === "MIX_MATCH" ? "組合價 HK$" : "金額 HK$"}
                  </label>
                  <input type="number" step="0.01" min="0" value={actionValue} onChange={(e) => setActionValue(e.target.value)} className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1.5 font-mono" />
                </div>
              </div>
              {actionType === "MIX_MATCH" ? (
                <div>
                  <label className="block font-medium text-slate-600">組合所需數量</label>
                  <input type="number" min="1" value={bundleQty} onChange={(e) => setBundleQty(e.target.value)} className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1.5 font-mono" />
                </div>
              ) : null}
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-medium text-slate-600">適用 SKU (逗號分隔)</label>
                  <input value={targetSkusText} onChange={(e) => setTargetSkusText(e.target.value)} placeholder="留空表示全部" className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1.5 font-mono" />
                </div>
                <div>
                  <label className="block font-medium text-slate-600">適用主分類 C1 (逗號分隔)</label>
                  <input value={targetC1Text} onChange={(e) => setTargetC1Text(e.target.value)} placeholder="e.g. 1, 7, 8" className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1.5 font-mono" />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-medium text-slate-600">最低數量</label>
                  <input type="number" min="0" value={minQty} onChange={(e) => setMinQty(e.target.value)} className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1.5 font-mono" />
                </div>
                <div>
                  <label className="block font-medium text-slate-600">最低消費 HK$</label>
                  <input type="number" min="0" step="0.01" value={minSubtotal} onChange={(e) => setMinSubtotal(e.target.value)} className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1.5 font-mono" />
                </div>
                <div>
                  <label className="block font-medium text-slate-600">生效日期 (由)</label>
                  <input type="date" value={validFromIso} onChange={(e) => setValidFromIso(e.target.value)} className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1.5" />
                </div>
                <div>
                  <label className="block font-medium text-slate-600">結束日期 (至)</label>
                  <input type="date" value={validToIso} onChange={(e) => setValidToIso(e.target.value)} className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1.5" />
                </div>
              </div>
              <label className="flex items-center gap-2 text-slate-700">
                <input type="checkbox" checked={stackable} onChange={(e) => setStackable(e.target.checked)} />
                允許與其他公式疊加使用 (Stackable)
              </label>
              <div className="flex gap-2">
                <button type="submit" disabled={busy} className="flex-1 rounded-lg bg-slate-900 py-2 font-semibold text-white hover:bg-slate-800 disabled:opacity-40">
                  儲存公式
                </button>
                {editingId ? <button type="button" onClick={resetRuleForm} className="rounded-lg border border-slate-300 px-3 py-2">取消</button> : null}
              </div>
            </form>
          </section>
        </div>
      ) : (
        <div className="grid gap-5 lg:grid-cols-12">
          <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs lg:col-span-8">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-slate-900">優惠券清單 ({filteredCoupons.length})</h2>
              <div className="flex gap-2 text-xs">
                <select value={cpnStatusFilter} onChange={(e) => setCpnStatusFilter(e.target.value)} className="rounded border border-slate-300 px-2 py-1">
                  <option value="all">全部狀態</option>
                  <option value="available">可用 (available)</option>
                  <option value="issued">已派發 (issued)</option>
                  <option value="redeemed">已使用 (redeemed)</option>
                  <option value="voided">已作廢 (voided)</option>
                </select>
                <button
                  type="button"
                  onClick={() =>
                    downloadExcelFile("coupons-list.xlsx", [
                      ["序號", "券碼", "標題", "面值HK$", "最低消費HK$", "到期日", "狀態"],
                      ...filteredCoupons.map((c) => [c.sno, c.code, c.title, c.faceValueHkd, c.minSpendHkd, c.expiryDate, c.status]),
                    ])
                  }
                  className="rounded border border-emerald-300 bg-emerald-50 px-3 py-1 font-semibold text-emerald-800"
                >
                  匯出優惠券 Excel
                </button>
              </div>
            </div>
            <div className="mt-3 max-h-96 overflow-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-1.5 pr-2">序號</th>
                    <th className="py-1.5 pr-2">券碼</th>
                    <th className="py-1.5 pr-2">名稱</th>
                    <th className="py-1.5 pr-2 text-right">面值</th>
                    <th className="py-1.5 pr-2">到期日</th>
                    <th className="py-1.5 pr-2">狀態</th>
                    <th className="py-1.5 text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredCoupons.map((c) => (
                    <tr key={c.code} className="hover:bg-slate-50">
                      <td className="py-1.5 pr-2 font-mono">{c.sno}</td>
                      <td className="py-1.5 pr-2 font-mono font-semibold">{c.code}</td>
                      <td className="py-1.5 pr-2">{c.title}</td>
                      <td className="py-1.5 pr-2 text-right font-mono">{formatHkd(c.faceValueHkd)}</td>
                      <td className="py-1.5 pr-2 font-mono">{c.expiryDate}</td>
                      <td className="py-1.5 pr-2">
                        <span className="whitespace-nowrap rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold">{c.status}</span>
                      </td>
                      <td className="py-1.5 text-right whitespace-nowrap">
                        {c.status === "available" || c.status === "issued" ? (
                          <>
                            <button type="button" onClick={() => void handleCouponStatus(c.code, "redeemed")} className="mr-1 rounded bg-emerald-600 px-2 py-0.5 text-[10px] text-white">核銷</button>
                            <button type="button" onClick={() => void handleCouponStatus(c.code, "voided")} className="rounded border border-rose-200 bg-rose-50 px-2 py-0.5 text-[10px] text-rose-700">作廢</button>
                          </>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                  {filteredCoupons.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="p-6 text-center text-slate-400">
                        暫無符合條件的優惠券
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          </section>

          <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs lg:col-span-4">
            <h2 className="text-sm font-bold text-slate-900">批量產生優惠券 (Generate Batch)</h2>
            <form onSubmit={(e) => void handleGenerateCoupons(e)} className="mt-3 space-y-2.5 text-xs">
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-medium text-slate-600">前綴 (Prefix)</label>
                  <input value={cpnPrefix} onChange={(e) => setCpnPrefix(e.target.value)} className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1.5 font-mono" />
                </div>
                <div>
                  <label className="block font-medium text-slate-600">產生張數 (1–200)</label>
                  <input type="number" min="1" max="200" value={cpnCount} onChange={(e) => setCpnCount(e.target.value)} className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1.5 font-mono" />
                </div>
              </div>
              <div>
                <label className="block font-medium text-slate-600">優惠券標題</label>
                <input value={cpnTitle} onChange={(e) => setCpnTitle(e.target.value)} className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1.5" />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-medium text-slate-600">面值 HK$</label>
                  <input type="number" min="0" step="0.01" value={cpnFace} onChange={(e) => setCpnFace(e.target.value)} className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1.5 font-mono" />
                </div>
                <div>
                  <label className="block font-medium text-slate-600">最低消費 HK$</label>
                  <input type="number" min="0" step="0.01" value={cpnMinSpend} onChange={(e) => setCpnMinSpend(e.target.value)} className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1.5 font-mono" />
                </div>
              </div>
              <div>
                <label className="block font-medium text-slate-600">到期日</label>
                <input type="date" value={cpnExpiry} onChange={(e) => setCpnExpiry(e.target.value)} required className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1.5" />
              </div>
              <button type="submit" disabled={busy} className="w-full rounded-lg bg-slate-900 py-2 font-semibold text-white hover:bg-slate-800 disabled:opacity-40">
                批量產生優惠券
              </button>
            </form>
          </section>
        </div>
      )}
    </div>
  );
}
