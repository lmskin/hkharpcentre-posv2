"use client";

import { useEffect, useRef, useState } from "react";
import { AutoSuggestInput } from "@/components/AutoSuggestInput";

interface CustomerRow {
  id: number;
  legacyId: string;
  gradeId: number | null;
  gradeName: string;
  cardNo: string;
  nameZh: string;
  nameEn: string;
  phone: string;
  email: string;
  address?: string;
  pointsBalance: number;
}

interface CustomerGrade {
  id: number;
  legacyCode: number;
  nameZh: string;
  nameEn: string;
}

interface PointLedgerRow {
  id: number;
  deltaPoints: number;
  reason: string;
  createdAt: string;
}

interface SpecialPriceRow {
  id: number;
  customerId: number;
  productId: number;
  sku: string;
  ubc: string;
  productNameZh: string;
  productNameEn: string;
  regularPriceHkd: number;
  pricingMode: "PRICE" | "DISCOUNT";
  specialPriceHkd: number | null;
  discountRate: number | null;
  remarks: string;
}

const PAGE_SIZE = 50;

export default function CustomersBackOfficePage() {
  const [customers, setCustomers] = useState<CustomerRow[]>([]);
  const [grades, setGrades] = useState<CustomerGrade[]>([]);
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [loadedPage, setLoadedPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [pageCount, setPageCount] = useState(1);
  const reqSeqRef = useRef(0);

  const [editingId, setEditingId] = useState<number | undefined>(undefined);
  const [legacyId, setLegacyId] = useState("");
  const [gradeId, setGradeId] = useState<string>("");
  const [cardNo, setCardNo] = useState("");
  const [nameZh, setNameZh] = useState("");
  const [nameEn, setNameEn] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [address, setAddress] = useState("");
  const [ledger, setLedger] = useState<PointLedgerRow[]>([]);
  const [specialPrices, setSpecialPrices] = useState<SpecialPriceRow[]>([]);
  const [spSku, setSpSku] = useState("");
  const [spMode, setSpMode] = useState<"PRICE" | "DISCOUNT">("PRICE");
  const [spValue, setSpValue] = useState("");
  const [spRemarks, setSpRemarks] = useState("");
  const [spBusy, setSpBusy] = useState(false);
  const [adjDelta, setAdjDelta] = useState("");
  const [adjReason, setAdjReason] = useState("");
  const [adjBusy, setAdjBusy] = useState(false);
  const [msg, setMsg] = useState("");

  async function loadCustomers(query: string, targetPage: number) {
    const seq = ++reqSeqRef.current;
    const res = await fetch(
      `/api/customers?q=${encodeURIComponent(query)}&page=${targetPage}&pageSize=${PAGE_SIZE}`,
    );
    if (res.ok) {
      const data = (await res.json()) as {
        customers: CustomerRow[];
        grades?: CustomerGrade[];
        total: number;
        page: number;
        pageCount: number;
      };
      if (seq !== reqSeqRef.current) return;
      setCustomers(data.customers);
      setTotal(data.total);
      setLoadedPage(data.page);
      setPageCount(data.pageCount);
      if (data.grades) setGrades(data.grades);
    }
  }

  useEffect(() => {
    void loadCustomers(q, page);
  }, [q, page]);

  async function selectCustomer(c: CustomerRow) {
    setEditingId(c.id);
    setLegacyId(c.legacyId);
    setGradeId(c.gradeId ? String(c.gradeId) : "");
    setCardNo(c.cardNo ?? "");
    setNameZh(c.nameZh);
    setNameEn(c.nameEn);
    setPhone(c.phone);
    setEmail(c.email);
    setAddress(c.address ?? "");
    const [res, spRes] = await Promise.all([
      fetch(`/api/customers?customerId=${c.id}`),
      fetch(`/api/customer-special-prices?customerId=${c.id}`),
    ]);
    if (res.ok) {
      const data = (await res.json()) as { ledger: PointLedgerRow[] };
      setLedger(data.ledger ?? []);
    }
    if (spRes.ok) {
      const spData = (await spRes.json()) as { items?: SpecialPriceRow[] };
      setSpecialPrices(spData.items ?? []);
    } else {
      setSpecialPrices([]);
    }
  }

  function resetForm() {
    setEditingId(undefined);
    setLegacyId("");
    setGradeId("");
    setCardNo("");
    setNameZh("");
    setNameEn("");
    setPhone("");
    setEmail("");
    setAddress("");
    setLedger([]);
    setSpecialPrices([]);
    setSpSku("");
    setSpValue("");
    setSpRemarks("");
  }

  async function saveSpecialPrice() {
    if (!editingId) return;
    const sku = spSku.trim();
    const val = Number(spValue);
    if (!sku || !Number.isFinite(val) || val < 0) {
      setMsg("Please enter a valid SKU and special price / discount %.");
      return;
    }
    setSpBusy(true);
    setMsg("");
    try {
      const res = await fetch("/api/customer-special-prices", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "special_price",
          customerId: editingId,
          sku,
          pricingMode: spMode,
          specialPriceHkd: spMode === "PRICE" ? val : null,
          discountPct: spMode === "DISCOUNT" ? Math.min(100, val) : null,
          remarks: spRemarks.trim(),
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setMsg(data.error ?? "Failed to save customer special price");
        return;
      }
      const spRes = await fetch(`/api/customer-special-prices?customerId=${editingId}`);
      if (spRes.ok) {
        const spData = (await spRes.json()) as { items?: SpecialPriceRow[] };
        setSpecialPrices(spData.items ?? []);
      }
      setSpSku("");
      setSpValue("");
      setSpRemarks("");
      setMsg(`Saved customer special offer for ${sku}`);
    } finally {
      setSpBusy(false);
    }
  }

  async function deleteSpecialPrice(id: number) {
    if (!editingId) return;
    setSpBusy(true);
    try {
      const res = await fetch(`/api/customer-special-prices?id=${id}`, { method: "DELETE" });
      if (res.ok) {
        setSpecialPrices((prev) => prev.filter((r) => r.id !== id));
        setMsg("Deleted customer special price");
      }
    } finally {
      setSpBusy(false);
    }
  }

  async function handleAdjustPoints() {
    if (!editingId) return;
    const delta = Math.round(Number(adjDelta));
    if (!Number.isFinite(delta) || delta === 0) {
      setMsg("請輸入非零整數積分變動值 (例如 +100 或 -50)");
      return;
    }
    const reason = adjReason.trim() || "後台手動積分調整 (XC=54)";
    setAdjBusy(true);
    setMsg("");
    try {
      const res = await fetch("/api/customers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "adjust_points",
          customerId: editingId,
          deltaPoints: delta,
          reason,
        }),
      });
      const data = (await res.json()) as { newPointsBalance?: number; error?: string };
      if (!res.ok) {
        setMsg(data.error ?? "積分調整失敗 (需要 L4+ 權限)");
        return;
      }
      setAdjDelta("");
      setAdjReason("");
      setMsg(`已完成積分調整 (${delta > 0 ? `+${delta}` : delta})，最新結餘：${data.newPointsBalance ?? ""}`);
      const lRes = await fetch(`/api/customers?customerId=${editingId}`);
      if (lRes.ok) {
        const lData = (await lRes.json()) as { ledger: PointLedgerRow[] };
        setLedger(lData.ledger ?? []);
      }
      await loadCustomers(q, page);
    } finally {
      setAdjBusy(false);
    }
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setMsg("");
    const res = await fetch("/api/customers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: editingId,
        legacyId: legacyId.trim() || undefined,
        gradeId: gradeId ? Number(gradeId) : null,
        cardNo: cardNo.trim(),
        nameZh,
        nameEn,
        phone,
        email,
        address,
      }),
    });
    const data = (await res.json()) as { legacyId?: string; error?: string };
    if (!res.ok) {
      setMsg(data.error ?? "Save failed (requires staff login)");
      return;
    }
    setMsg(editingId ? `Updated customer ${data.legacyId}` : `Saved customer ${data.legacyId}`);
    resetForm();
    await loadCustomers(q, page);
  }

  return (
    <div className="grid gap-6 lg:grid-cols-12">
      <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs lg:col-span-8">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h1 className="text-lg font-bold text-slate-900">CRM Customers &amp; Bonus Points</h1>
            <div className="text-xs text-slate-500">
              Total {total.toLocaleString()} members · Page {loadedPage}/{pageCount}
            </div>
          </div>
          <AutoSuggestInput
            theme="modern"
            type="search"
            name="customerSearch"
            autoComplete="on"
            suggestKind="customer"
            historyKey="bo_cust_search"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setPage(1);
            }}
            placeholder="Search ID, card #, name, or phone..."
            className="w-64 rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
          />
        </div>
        <div className="mt-4 max-h-[540px] overflow-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500">
                <th className="py-2">Member ID</th>
                <th className="py-2">Card No.</th>
                <th className="py-2">Grade</th>
                <th className="py-2">Name</th>
                <th className="py-2 text-right">BPT1 Points</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {customers.map((c) => (
                <tr
                  key={c.id}
                  onClick={() => void selectCustomer(c)}
                  className={`cursor-pointer ${editingId === c.id ? "bg-indigo-50" : "hover:bg-slate-50"}`}
                >
                  <td className="py-2 font-mono">{c.legacyId}</td>
                  <td className="py-2 font-mono text-slate-500">{c.cardNo || "-"}</td>
                  <td className="py-2 text-slate-600">{c.gradeName || "-"}</td>
                  <td className="py-2">{c.nameEn || c.nameZh}</td>
                  <td className="py-2 text-right font-mono font-semibold text-indigo-700">{c.pointsBalance}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="mt-3 flex items-center justify-between border-t border-slate-100 pt-3 text-xs">
          <span className="text-slate-500">
            Page {loadedPage} of {pageCount} ({total} members)
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="rounded border border-slate-300 px-3 py-1 disabled:opacity-40 hover:bg-slate-50"
            >
              Prev
            </button>
            <button
              type="button"
              disabled={page >= pageCount}
              onClick={() => setPage((p) => Math.min(pageCount, p + 1))}
              className="rounded border border-slate-300 px-3 py-1 disabled:opacity-40 hover:bg-slate-50"
            >
              Next
            </button>
          </div>
        </div>
      </section>

      <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-xs lg:col-span-4">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-bold text-slate-900">{editingId ? `Edit Member ${legacyId}` : "Register Member"}</h2>
          {editingId ? (
            <button type="button" onClick={resetForm} className="text-xs text-indigo-600 hover:underline">
              New Member
            </button>
          ) : null}
        </div>
        <form onSubmit={(e) => void handleCreate(e)} className="space-y-3 text-xs">
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block font-medium text-slate-600">Grade</label>
              <select
                value={gradeId}
                onChange={(e) => setGradeId(e.target.value)}
                className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5"
              >
                <option value="">Default / Unassigned</option>
                {grades.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.nameZh || g.nameEn}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block font-medium text-slate-600">Member Card No.</label>
              <AutoSuggestInput
                theme="modern"
                name="customerCardNo"
                autoComplete="on"
                suggestKind="customer"
                valueField="cardNo"
                suggestions={["RWC-", "VIP-", "HC-"]}
                historyKey="bo_cust_card"
                value={cardNo}
                onChange={(e) => setCardNo(e.target.value)}
                placeholder="e.g. RWC-0001"
                className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 font-mono"
              />
            </div>
          </div>
          <div>
            <label className="block font-medium text-slate-600">Chinese Name</label>
            <AutoSuggestInput
              theme="modern"
              name="customerNameZh"
              autoComplete="name"
              suggestKind="customer"
              valueField="nameZh"
              historyKey="bo_cust_namezh"
              value={nameZh}
              onChange={(e) => setNameZh(e.target.value)}
              className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5"
              required
            />
          </div>
          <div>
            <label className="block font-medium text-slate-600">English Name</label>
            <AutoSuggestInput
              theme="modern"
              name="customerNameEn"
              autoComplete="name"
              suggestKind="customer"
              valueField="nameEn"
              historyKey="bo_cust_nameen"
              value={nameEn}
              onChange={(e) => setNameEn(e.target.value)}
              className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5"
            />
          </div>
          <div>
            <label className="block font-medium text-slate-600">Phone</label>
            <AutoSuggestInput
              theme="modern"
              type="tel"
              name="customerPhone"
              autoComplete="tel"
              suggestKind="customer"
              valueField="phone"
              historyKey="bo_cust_phone"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5"
            />
          </div>
          <div>
            <label className="block font-medium text-slate-600">Email</label>
            <AutoSuggestInput
              theme="modern"
              type="email"
              name="customerEmail"
              autoComplete="email"
              emailDomainSuggest
              suggestKind="customer"
              valueField="email"
              historyKey="bo_cust_email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5"
            />
          </div>
          <div>
            <label className="block font-medium text-slate-600">Address (送貨地址)</label>
            <textarea
              name="customerAddress"
              rows={2}
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="Delivery / sign-off address..."
              className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5"
            />
          </div>
          <button
            type="submit"
            className="w-full rounded-lg bg-slate-900 py-2 font-semibold text-white hover:bg-slate-800"
          >
            {editingId ? "Update Customer" : "Save Customer"}
          </button>
          {msg ? <div className="rounded bg-slate-50 p-2 text-slate-800">{msg}</div> : null}
        </form>

        {editingId ? (
          <div className="border-t border-slate-200 pt-3 space-y-3">
            <div>
              <div className="text-xs font-bold text-slate-700">
                Customer Special Product Prices (客戶專屬特別價錢)
              </div>
              <div className="mt-2 space-y-1.5 rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-[11px]">
                <div className="flex gap-1.5">
                  <AutoSuggestInput
                    theme="modern"
                    name="boCustSpecialSku"
                    autoComplete="off"
                    suggestKind="product"
                    valueField="sku"
                    historyKey="bo_cust_special_sku"
                    value={spSku}
                    onChange={(e) => setSpSku(e.target.value)}
                    placeholder="SKU / Barcode (e.g. HCSPN003)"
                    className="min-w-0 flex-1 rounded border border-slate-300 bg-white px-2 py-1 font-mono"
                  />
                  <select
                    aria-label="Special pricing mode"
                    value={spMode}
                    onChange={(e) => setSpMode(e.target.value as "PRICE" | "DISCOUNT")}
                    className="rounded border border-slate-300 bg-white px-1.5 py-1"
                  >
                    <option value="PRICE">Fixed HK$</option>
                    <option value="DISCOUNT">Discount %</option>
                  </select>
                </div>
                <div className="flex gap-1.5">
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={spValue}
                    onChange={(e) => setSpValue(e.target.value)}
                    placeholder={spMode === "PRICE" ? "Special price HK$" : "Discount %"}
                    className="w-32 rounded border border-slate-300 bg-white px-2 py-1 font-mono"
                  />
                  <input
                    type="text"
                    value={spRemarks}
                    onChange={(e) => setSpRemarks(e.target.value)}
                    placeholder="Remark"
                    className="min-w-0 flex-1 rounded border border-slate-300 bg-white px-2 py-1"
                  />
                  <button
                    type="button"
                    disabled={spBusy}
                    onClick={() => void saveSpecialPrice()}
                    className="rounded bg-indigo-600 px-2.5 py-1 font-semibold text-white hover:bg-indigo-700 disabled:opacity-40"
                  >
                    Save
                  </button>
                </div>
              </div>
              <div className="mt-2 max-h-36 space-y-1 overflow-auto text-[11px]">
                {specialPrices.length === 0 ? (
                  <div className="text-slate-400">No customer-specific special product prices.</div>
                ) : (
                  specialPrices.map((sp) => (
                    <div
                      key={sp.id}
                      className="flex items-center justify-between gap-2 rounded border border-slate-200 bg-amber-50/50 px-2 py-1"
                    >
                      <div className="min-w-0 flex-1 truncate">
                        <span className="font-mono font-bold text-slate-900">{sp.sku}</span>{" "}
                        <span className="text-slate-600">{sp.productNameZh || sp.productNameEn}</span>
                        <div className="font-mono text-[10px] text-amber-800">
                          {sp.pricingMode === "PRICE" && sp.specialPriceHkd !== null
                            ? `HK$${sp.specialPriceHkd.toFixed(2)} (Reg HK$${sp.regularPriceHkd.toFixed(2)})`
                            : `${((sp.discountRate ?? 0) * 100).toFixed(1)}% off`}
                          {sp.remarks ? ` · ${sp.remarks}` : ""}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setSpSku(sp.sku);
                          setSpMode(sp.pricingMode);
                          setSpValue(
                            sp.pricingMode === "PRICE"
                              ? String(sp.specialPriceHkd ?? "")
                              : String(Number(((sp.discountRate ?? 0) * 100).toFixed(2))),
                          );
                          setSpRemarks(sp.remarks);
                        }}
                        className="rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[10px] hover:bg-slate-50"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => void deleteSpecialPrice(sp.id)}
                        className="rounded border border-rose-300 bg-rose-50 px-1.5 py-0.5 text-[10px] text-rose-700 hover:bg-rose-100"
                      >
                        Del
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>

            <div className="border-t border-slate-200 pt-3">
              <div className="text-xs font-bold text-slate-700">積分調整 (XC=54 Point Adjustment)</div>
              <div className="mt-2 flex gap-1.5 rounded-lg border border-slate-200 bg-slate-50 p-2 text-[11px]">
                <input
                  type="number"
                  step="1"
                  aria-label="積分變動"
                  value={adjDelta}
                  onChange={(e) => setAdjDelta(e.target.value)}
                  placeholder="+100 / -50"
                  className="w-24 rounded border border-slate-300 bg-white px-2 py-1 font-mono"
                />
                <input
                  type="text"
                  aria-label="調整原因"
                  value={adjReason}
                  onChange={(e) => setAdjReason(e.target.value)}
                  placeholder="調整原因"
                  className="min-w-0 flex-1 rounded border border-slate-300 bg-white px-2 py-1"
                />
                <button
                  type="button"
                  disabled={adjBusy}
                  onClick={() => void handleAdjustPoints()}
                  className="whitespace-nowrap rounded bg-emerald-600 px-2.5 py-1 font-semibold text-white hover:bg-emerald-700 disabled:opacity-40"
                >
                  確認調整
                </button>
              </div>
            </div>

            <div className="border-t border-slate-200 pt-3">
              <div className="text-xs font-bold text-slate-700">Recent Point Ledger</div>
              <div className="mt-2 max-h-40 space-y-1 overflow-auto text-[11px]">
                {ledger.length === 0 ? (
                  <div className="text-slate-400">No point movements recorded.</div>
                ) : (
                  ledger.map((row) => (
                    <div key={row.id} className="flex justify-between gap-2 border-b border-slate-100 pb-1">
                      <span className="truncate text-slate-600">{row.reason}</span>
                      <span className={`font-mono font-semibold ${row.deltaPoints >= 0 ? "text-emerald-700" : "text-rose-700"}`}>
                        {row.deltaPoints >= 0 ? `+${row.deltaPoints}` : row.deltaPoints}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        ) : null}
      </section>
    </div>
  );
}
