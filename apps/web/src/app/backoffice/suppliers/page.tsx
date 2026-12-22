"use client";

import { useEffect, useRef, useState } from "react";
import { AutoSuggestInput } from "@/components/AutoSuggestInput";
import { downloadExcelFile } from "@/components/reports/ReportShell";
import { parseExcelXlsxBytes } from "@/lib/excel-export";

interface SupplierRow {
  id: number;
  legacyId: string;
  nameZh: string;
  nameEn: string;
  phone: string;
  phone2?: string;
  contactName?: string;
  email?: string;
  address?: string;
  remarks?: string;
  active: boolean;
}

export default function SuppliersBackOfficePage() {
  const [suppliers, setSuppliers] = useState<SupplierRow[]>([]);
  const [total, setTotal] = useState(0);
  const [q, setQ] = useState("");
  const reqSeqRef = useRef(0);
  const importRef = useRef<HTMLInputElement>(null);
  const [editingId, setEditingId] = useState<number | undefined>(undefined);
  const [legacyId, setLegacyId] = useState("");
  const [nameZh, setNameZh] = useState("");
  const [nameEn, setNameEn] = useState("");
  const [phone, setPhone] = useState("");
  const [phone2, setPhone2] = useState("");
  const [contactName, setContactName] = useState("");
  const [email, setEmail] = useState("");
  const [address, setAddress] = useState("");
  const [remarks, setRemarks] = useState("");
  const [active, setActive] = useState(true);
  const [msg, setMsg] = useState("");

  async function loadSuppliers(query: string) {
    const seq = ++reqSeqRef.current;
    const res = await fetch(`/api/suppliers?q=${encodeURIComponent(query)}&limit=200`);
    if (res.ok) {
      const data = (await res.json()) as { suppliers: SupplierRow[]; total: number };
      if (seq !== reqSeqRef.current) return;
      setSuppliers(data.suppliers);
      setTotal(data.total);
    }
  }

  useEffect(() => {
    void loadSuppliers(q);
  }, [q]);

  function resetForm() {
    setEditingId(undefined);
    setLegacyId("");
    setNameZh("");
    setNameEn("");
    setPhone("");
    setPhone2("");
    setContactName("");
    setEmail("");
    setAddress("");
    setRemarks("");
    setActive(true);
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setMsg("");
    const res = await fetch("/api/suppliers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: editingId,
        legacyId: legacyId.trim() || undefined,
        nameZh,
        nameEn,
        phone,
        phone2,
        contactName,
        email,
        address,
        remarks,
        active,
      }),
    });
    const data = (await res.json()) as { legacyId?: string; error?: string };
    if (!res.ok) {
      setMsg(data.error ?? "Save failed (requires L4+ login)");
      return;
    }
    setMsg(editingId ? `Updated supplier ${data.legacyId}` : `Saved supplier ${data.legacyId}`);
    resetForm();
    await loadSuppliers(q);
  }

  function exportExcel() {
    downloadExcelFile("suppliers-master.xlsx", [
      ["Code", "NameZh", "NameEn", "ContactName", "Phone", "Phone2", "Email", "Address", "Remarks", "Active"],
      ...suppliers.map((s) => [
        s.legacyId,
        s.nameZh,
        s.nameEn,
        s.contactName ?? "",
        s.phone,
        s.phone2 ?? "",
        s.email ?? "",
        s.address ?? "",
        s.remarks ?? "",
        s.active ? "Yes" : "No",
      ]),
    ]);
  }

  async function handleImportExcel(file: File | null) {
    if (!file) return;
    try {
      const buf = await file.arrayBuffer();
      const rows = await parseExcelXlsxBytes(buf);
      if (rows.length < 2) return setMsg("Excel 檔案資料不足");
      const payloadRows = rows.slice(1).map((r) => ({
        legacyId: r[0] ?? "",
        nameZh: r[1] ?? "",
        nameEn: r[2] ?? "",
        contactName: r[3] ?? "",
        phone: r[4] ?? "",
        phone2: r[5] ?? "",
        email: r[6] ?? "",
        address: r[7] ?? "",
        remarks: r[8] ?? "",
      })).filter((r) => r.legacyId && r.nameZh);
      const res = await fetch("/api/erun-maint", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "bulk_import_suppliers", rows: payloadRows }),
      });
      const data = (await res.json()) as { imported?: number; skipped?: number; error?: string };
      if (!res.ok) return setMsg(data.error ?? "匯入供應商失敗 (需 L4+)");
      setMsg(`已匯入供應商 Excel：成功 ${data.imported ?? 0} 筆，略過 ${data.skipped ?? 0} 筆`);
      await loadSuppliers(q);
    } finally {
      if (importRef.current) importRef.current.value = "";
    }
  }

  return (
    <div className="grid gap-6 lg:grid-cols-12">
      <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs lg:col-span-8">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 className="text-lg font-bold text-slate-900">Suppliers Master (StaffCounterparty TP=&apos;1&apos;)</h1>
            <div className="text-xs text-slate-500">Total {total} suppliers</div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <input ref={importRef} type="file" accept=".xlsx,.txt,.tsv" className="hidden" onChange={(e) => void handleImportExcel(e.target.files?.[0] ?? null)} />
            <button type="button" onClick={exportExcel} className="rounded border border-emerald-300 bg-emerald-50 px-2.5 py-1 font-semibold text-emerald-800 hover:bg-emerald-100">
              匯出供應商 Excel
            </button>
            <button type="button" onClick={() => importRef.current?.click()} className="rounded border border-indigo-300 bg-indigo-50 px-2.5 py-1 font-semibold text-indigo-800 hover:bg-indigo-100">
              匯入供應商 Excel
            </button>
            <AutoSuggestInput
              theme="modern"
              type="search"
              name="supplierSearch"
              autoComplete="on"
              suggestKind="supplier"
              historyKey="bo_sup_search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search code, name, contact, phone..."
              className="w-56 rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
            />
          </div>
        </div>
        <div className="mt-4 max-h-[540px] overflow-auto">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 bg-white">
              <tr className="border-b border-slate-200 text-slate-500">
                <th className="py-2 pr-2">Code</th>
                <th className="py-2 pr-2">Name</th>
                <th className="py-2 pr-2">Contact (MC)</th>
                <th className="py-2 pr-2">Phone</th>
                <th className="py-2 pr-2">Tel 2 / Fax (TL2)</th>
                <th className="py-2">Active</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {suppliers.map((s) => (
                <tr
                  key={s.id}
                  onClick={() => {
                    setEditingId(s.id);
                    setLegacyId(s.legacyId);
                    setNameZh(s.nameZh);
                    setNameEn(s.nameEn);
                    setPhone(s.phone);
                    setPhone2(s.phone2 ?? "");
                    setContactName(s.contactName ?? "");
                    setEmail(s.email ?? "");
                    setAddress(s.address ?? "");
                    setRemarks(s.remarks ?? "");
                    setActive(s.active);
                  }}
                  className={`cursor-pointer ${editingId === s.id ? "bg-indigo-50" : "hover:bg-slate-50"}`}
                >
                  <td className="py-2 pr-2 font-mono font-semibold">{s.legacyId}</td>
                  <td className="py-2 pr-2">
                    <div>{s.nameZh}</div>
                    {s.nameEn && s.nameEn !== s.nameZh ? <div className="text-[10px] text-slate-500">{s.nameEn}</div> : null}
                  </td>
                  <td className="py-2 pr-2 text-slate-700">{s.contactName || "-"}</td>
                  <td className="py-2 pr-2 font-mono text-slate-600">{s.phone || "-"}</td>
                  <td className="py-2 pr-2 font-mono text-slate-500">{s.phone2 || "-"}</td>
                  <td className="py-2">{s.active ? "Yes" : "No"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs lg:col-span-4">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-bold text-slate-900">
            {editingId ? `Edit Supplier ${legacyId}` : "Create / Update Supplier (L4+)"}
          </h2>
          {editingId ? (
            <button type="button" onClick={resetForm} className="text-xs text-indigo-600 hover:underline">
              New Supplier
            </button>
          ) : null}
        </div>
        <form onSubmit={(e) => void handleSave(e)} className="mt-4 space-y-2.5 text-xs">
          <div>
            <label className="block font-medium text-slate-600">Supplier Code (optional)</label>
            <AutoSuggestInput
              theme="modern"
              name="supplierLegacyId"
              autoComplete="on"
              suggestKind="supplier"
              valueField="legacyId"
              historyKey="bo_sup_code"
              value={legacyId}
              onChange={(e) => setLegacyId(e.target.value)}
              placeholder="Auto SUP... if blank"
              className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 font-mono"
            />
          </div>
          <div>
            <label className="block font-medium text-slate-600">Chinese Name</label>
            <AutoSuggestInput
              theme="modern"
              name="supplierNameZh"
              autoComplete="organization"
              suggestKind="supplier"
              valueField="nameZh"
              historyKey="bo_sup_namezh"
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
              name="supplierNameEn"
              autoComplete="organization"
              suggestKind="supplier"
              valueField="nameEn"
              historyKey="bo_sup_nameen"
              value={nameEn}
              onChange={(e) => setNameEn(e.target.value)}
              className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5"
            />
          </div>
          <div>
            <label className="block font-medium text-slate-600">Contact Person (聯絡人 MC)</label>
            <input name="supplierContactName" value={contactName} onChange={(e) => setContactName(e.target.value)} className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5" />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block font-medium text-slate-600">Phone</label>
              <AutoSuggestInput
                theme="modern"
                type="tel"
                name="supplierPhone"
                autoComplete="tel"
                suggestKind="supplier"
                valueField="phone"
                historyKey="bo_sup_phone"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 font-mono"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-600">Tel 2 / Fax (TL2)</label>
              <input name="supplierPhone2" value={phone2} onChange={(e) => setPhone2(e.target.value)} className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 font-mono" />
            </div>
          </div>
          <div>
            <label className="block font-medium text-slate-600">Email</label>
            <input type="email" name="supplierEmail" value={email} onChange={(e) => setEmail(e.target.value)} className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5" />
          </div>
          <div>
            <label className="block font-medium text-slate-600">Address</label>
            <input name="supplierAddress" value={address} onChange={(e) => setAddress(e.target.value)} className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5" />
          </div>
          <div>
            <label className="block font-medium text-slate-600">Remarks</label>
            <input name="supplierRemarks" value={remarks} onChange={(e) => setRemarks(e.target.value)} className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5" />
          </div>
          <label className="flex items-center gap-2 text-slate-700">
            <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
            Active (啟用中)
          </label>
          <button
            type="submit"
            className="w-full rounded-lg bg-slate-900 py-2 font-semibold text-white hover:bg-slate-800"
          >
            {editingId ? "Update Supplier" : "Save Supplier"}
          </button>
          {msg ? <div className="rounded bg-slate-50 p-2 text-slate-800">{msg}</div> : null}
        </form>
      </section>
    </div>
  );
}
