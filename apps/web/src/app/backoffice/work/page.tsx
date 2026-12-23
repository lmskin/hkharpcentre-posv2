"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { formatHkd } from "@hkharp/domain/money";

type WorkFolder = "in_progress" | "outbox" | "inbox" | "complete" | "templates";

interface WorkRow {
  id: number;
  invoiceNo: string;
  docType: string;
  status: string;
  paymentStatus: string;
  businessDate: string;
  netAmountHkd: number;
  balanceDueHkd: number;
  notes: string;
  customerName: string;
  customerPhone: string;
  staffName: string;
  deliveryStatus: string | null;
  scheduledDate: string | null;
  deliveryAddress: string;
}

interface WorkTemplate {
  id: string;
  name: string;
  docType: string;
  supplierLegacyId?: string;
  reference?: string;
  lines: Array<{ sku: string; nameZh: string; quantity: number; unitPriceHkd: number }>;
  updatedAtIso: string;
}

interface WorkCounts {
  inProgressCount: number;
  outboxCount: number;
  inboxCount: number;
  completeCount: number;
  templateCount: number;
}

const FOLDER_TABS: Array<{ key: WorkFolder; label: string; countKey: keyof WorkCounts }> = [
  { key: "in_progress", label: "進行中 (In Progress)", countKey: "inProgressCount" },
  { key: "outbox", label: "寄件箱 (Outbox)", countKey: "outboxCount" },
  { key: "inbox", label: "收件箱 (Inbox)", countKey: "inboxCount" },
  { key: "complete", label: "完成 (Complete)", countKey: "completeCount" },
  { key: "templates", label: "模板 (Templates)", countKey: "templateCount" },
];

const OFFICE_DOC_TYPE_OPTS = [
  { value: "GOODS_RECEIPT", label: "到貨 (GOODS_RECEIPT)" },
  { value: "PURCHASE_RETURN", label: "退廠 (PURCHASE_RETURN)" },
  { value: "STOCK_TRANSFER_OUT", label: "調出 (STOCK_TRANSFER_OUT)" },
  { value: "STOCK_TRANSFER_IN", label: "調入 (STOCK_TRANSFER_IN)" },
  { value: "WRITE_OFF", label: "報銷 (WRITE_OFF)" },
  { value: "STOCK_ADJUSTMENT", label: "調整 (STOCK_ADJUSTMENT)" },
];

export default function BosWorkFoldersPage() {
  const [folder, setFolder] = useState<WorkFolder>("in_progress");
  const [q, setQ] = useState("");
  const [counts, setCounts] = useState<WorkCounts>({
    inProgressCount: 0,
    outboxCount: 0,
    inboxCount: 0,
    completeCount: 0,
    templateCount: 0,
  });
  const [rows, setRows] = useState<WorkRow[]>([]);
  const [templates, setTemplates] = useState<WorkTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [msgIsError, setMsgIsError] = useState(false);

  // Template editor state
  const [tplId, setTplId] = useState<string | undefined>(undefined);
  const [tplName, setTplName] = useState("");
  const [tplDocType, setTplDocType] = useState("GOODS_RECEIPT");
  const [tplRef, setTplRef] = useState("");
  const [tplLinesText, setTplLinesText] = useState("");

  const showToast = (text: string, isErr = false) => {
    setMsg(text);
    setMsgIsError(isErr);
  };

  const loadFolder = useCallback(async (f: WorkFolder, query: string) => {
    setLoading(true);
    try {
      const sp = new URLSearchParams({ section: "work", folder: f });
      if (query.trim()) sp.set("q", query.trim());
      const res = await fetch(`/api/bos-admin?${sp.toString()}`);
      const data = (await res.json()) as {
        counts?: WorkCounts;
        rows?: WorkRow[];
        templates?: WorkTemplate[];
        error?: string;
      };
      if (!res.ok) {
        showToast(data.error ?? "未能讀取工作夾", true);
        return;
      }
      if (data.counts) setCounts(data.counts);
      setRows(data.rows ?? []);
      setTemplates(data.templates ?? []);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "未能讀取工作夾", true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadFolder(folder, q);
  }, [folder, q, loadFolder]);

  async function handleConfirmDelivery(invoiceNo: string) {
    setBusy(true);
    try {
      const res = await fetch(`/api/bills/${encodeURIComponent(invoiceNo)}/delivery`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "receive" }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        showToast(data.error ?? "確認送貨失敗", true);
        return;
      }
      showToast(`已確認送貨完成：${invoiceNo}`);
      await loadFolder(folder, q);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "確認送貨失敗", true);
    } finally {
      setBusy(false);
    }
  }

  function parseTemplateLines(raw: string): Array<{ sku: string; nameZh: string; quantity: number; unitPriceHkd: number }> {
    return raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const parts = line.split(/[,\t]/).map((s) => s.trim());
        return {
          sku: parts[0] ?? "",
          nameZh: parts[1] || parts[0] || "",
          quantity: Number(parts[2] ?? 1) || 1,
          unitPriceHkd: Number(parts[3] ?? 0) || 0,
        };
      })
      .filter((l) => l.sku);
  }

  async function handleSaveTemplate(e: React.FormEvent) {
    e.preventDefault();
    const lines = parseTemplateLines(tplLinesText);
    if (!tplName.trim() || lines.length === 0) {
      showToast("請輸入模板名稱及最少一行貨品 (格式：SKU, 名稱, 數量, 單價)", true);
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/bos-admin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "upsert_work_template",
          id: tplId,
          name: tplName.trim(),
          docType: tplDocType,
          reference: tplRef.trim(),
          lines,
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        showToast(data.error ?? "儲存模板失敗 (需 L4+)", true);
        return;
      }
      showToast(`已儲存模板：${tplName.trim()}`);
      setTplId(undefined);
      setTplName("");
      setTplRef("");
      setTplLinesText("");
      await loadFolder("templates", q);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "儲存模板失敗", true);
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteTemplate(id: string) {
    setBusy(true);
    try {
      const res = await fetch("/api/bos-admin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "delete_work_template", id }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        showToast(data.error ?? "刪除模板失敗", true);
        return;
      }
      showToast("已刪除模板");
      await loadFolder("templates", q);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "刪除模板失敗", true);
    } finally {
      setBusy(false);
    }
  }

  async function handleApplyTemplate(tpl: WorkTemplate) {
    setBusy(true);
    try {
      const res = await fetch("/api/office-txn", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          clientIdempotencyKey: `tpl-${tpl.id || "work"}-${Date.now()}`,
          docType: tpl.docType,
          supplierLegacyId: tpl.supplierLegacyId || undefined,
          reference: tpl.reference ?? "",
          notes: `模板套用: ${tpl.name}${tpl.reference ? ` (${tpl.reference})` : ""}`,
          lines: tpl.lines.map((l) => ({
            sku: l.sku,
            nameZh: l.nameZh || l.sku,
            quantity: l.quantity,
            unitPriceHkd: l.unitPriceHkd,
          })),
        }),
      });
      const data = (await res.json()) as { invoiceNo?: string; error?: string };
      if (!res.ok) {
        showToast(data.error ?? "套用模板過帳失敗 (需 L4+ 及有效 SKU)", true);
        return;
      }
      showToast(`已套用模板「${tpl.name}」並產生單據：${data.invoiceNo ?? ""}`);
      await loadFolder("complete", q);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "套用模板過帳失敗", true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-5 py-3 shadow-xs">
        <div>
          <h1 className="text-lg font-bold text-slate-900">BOS 工作夾 (Work Folders · 10101–10106)</h1>
          <p className="text-xs text-slate-500">
            檢視留單 / 待辦單據、寄件箱 (調貨/應收未付)、收件箱 (待送貨/問題單)、已完成後台單據及可重用模板。
          </p>
        </div>
        <div className="flex items-center gap-2 text-xs">
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="搜尋單號 / 客戶 / 電話 / 備註"
            className="w-60 rounded-lg border border-slate-300 px-2.5 py-1.5"
          />
          <Link
            href="/backoffice/other-transactions"
            className="rounded-lg bg-slate-900 px-3 py-1.5 font-semibold text-white hover:bg-slate-800"
          >
            新增其他交易
          </Link>
        </div>
      </div>

      {msg ? (
        <div
          className={`rounded-lg border px-3 py-2 text-xs font-medium ${
            msgIsError
              ? "border-red-300 bg-red-50 text-red-800"
              : "border-emerald-300 bg-emerald-50 text-emerald-800"
          }`}
        >
          {msg}
        </div>
      ) : null}

      <div className="flex flex-wrap gap-1.5 rounded-xl border border-slate-200 bg-white p-2 shadow-xs">
        {FOLDER_TABS.map((t) => {
          const active = folder === t.key;
          return (
            <button
              key={t.key}
              type="button"
              onClick={() => setFolder(t.key)}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                active
                  ? "bg-slate-900 text-white"
                  : "bg-slate-100 text-slate-700 hover:bg-slate-200"
              }`}
            >
              {t.label}
              <span
                className={`ml-1.5 rounded-full px-1.5 py-0.5 font-mono text-[10px] ${
                  active ? "bg-white/20 text-white" : "bg-white text-slate-600"
                }`}
              >
                {counts[t.countKey]}
              </span>
            </button>
          );
        })}
      </div>

      {folder === "templates" ? (
        <div className="grid gap-5 lg:grid-cols-12">
          <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs lg:col-span-7">
            <h2 className="text-sm font-bold text-slate-900">單據模板列表 ({templates.length})</h2>
            <div className="mt-3 space-y-2 text-xs">
              {templates.map((tpl) => (
                <div
                  key={tpl.id}
                  className="rounded-lg border border-slate-200 bg-slate-50 p-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="font-bold text-slate-900">{tpl.name}</span>
                      <span className="ml-2 rounded bg-indigo-50 px-1.5 py-0.5 font-mono text-[10px] text-indigo-700">
                        {tpl.docType}
                      </span>
                      {tpl.reference ? (
                        <span className="ml-2 text-slate-500">{tpl.reference}</span>
                      ) : null}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleApplyTemplate(tpl)}
                        className="rounded bg-emerald-600 px-2.5 py-1 font-semibold text-white hover:bg-emerald-700 disabled:opacity-40"
                      >
                        一鍵套用過帳
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setTplId(tpl.id);
                          setTplName(tpl.name);
                          setTplDocType(tpl.docType);
                          setTplRef(tpl.reference ?? "");
                          setTplLinesText(
                            tpl.lines.map((l) => `${l.sku}, ${l.nameZh}, ${l.quantity}, ${l.unitPriceHkd}`).join("\n"),
                          );
                        }}
                        className="rounded border border-slate-300 bg-white px-2 py-1 hover:bg-slate-100"
                      >
                        編輯
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleDeleteTemplate(tpl.id)}
                        className="rounded border border-rose-200 bg-rose-50 px-2 py-1 text-rose-700 hover:bg-rose-100"
                      >
                        刪除
                      </button>
                    </div>
                  </div>
                  <div className="mt-2 font-mono text-[11px] text-slate-600">
                    {tpl.lines.map((l, idx) => (
                      <div key={idx}>
                        {l.sku} · {l.nameZh} × {l.quantity} @ {formatHkd(l.unitPriceHkd)}
                      </div>
                    ))}
                  </div>
                </div>
              ))}
              {templates.length === 0 ? (
                <div className="rounded-lg border border-dashed border-slate-300 p-8 text-center text-slate-500">
                  尚未建立任何交易模板，可於右側新增。
                </div>
              ) : null}
            </div>
          </section>

          <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs lg:col-span-5">
            <h2 className="text-sm font-bold text-slate-900">
              {tplId ? "修改模板" : "新增交易模板 (L4+)"}
            </h2>
            <form onSubmit={(e) => void handleSaveTemplate(e)} className="mt-3 space-y-3 text-xs">
              <div>
                <label className="block font-medium text-slate-600">模板名稱 *</label>
                <input
                  value={tplName}
                  onChange={(e) => setTplName(e.target.value)}
                  required
                  placeholder="e.g. Bow Brand 每月常規補貨"
                  className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-600">單據類型</label>
                <select
                  value={tplDocType}
                  onChange={(e) => setTplDocType(e.target.value)}
                  className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5"
                >
                  {OFFICE_DOC_TYPE_OPTS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-medium text-slate-600">參考 / 備註</label>
                <input
                  value={tplRef}
                  onChange={(e) => setTplRef(e.target.value)}
                  placeholder="Supplier / memo note"
                  className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-600">
                  貨品明細 (每行一項：SKU, 名稱, 數量, 單價) *
                </label>
                <textarea
                  rows={5}
                  value={tplLinesText}
                  onChange={(e) => setTplLinesText(e.target.value)}
                  placeholder={"HCLH51, Lever Gut String, 2, 180\nHCSPN003, Pedal Nylon, 5, 65"}
                  className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 font-mono"
                />
              </div>
              <div className="flex gap-2">
                <button
                  type="submit"
                  disabled={busy}
                  className="flex-1 rounded-lg bg-slate-900 py-2 font-semibold text-white hover:bg-slate-800 disabled:opacity-40"
                >
                  儲存模板
                </button>
                {tplId ? (
                  <button
                    type="button"
                    onClick={() => {
                      setTplId(undefined);
                      setTplName("");
                      setTplRef("");
                      setTplLinesText("");
                    }}
                    className="rounded-lg border border-slate-300 px-3 py-2 hover:bg-slate-50"
                  >
                    取消
                  </button>
                ) : null}
              </div>
            </form>
          </section>
        </div>
      ) : (
        <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
          <div className="overflow-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2 pr-2">單號</th>
                  <th className="py-2 pr-2">類型</th>
                  <th className="py-2 pr-2">日期</th>
                  <th className="py-2 pr-2">客戶 / 電話</th>
                  <th className="py-2 pr-2">狀態</th>
                  <th className="py-2 pr-2 text-right">金額</th>
                  <th className="py-2 pr-2 text-right">餘額</th>
                  <th className="py-2 pr-2">備註 / 地址</th>
                  <th className="py-2 text-right">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((r) => (
                  <tr key={`${r.id}-${r.invoiceNo}`} className="hover:bg-slate-50">
                    <td className="py-2 pr-2 font-mono font-semibold">{r.invoiceNo}</td>
                    <td className="py-2 pr-2 whitespace-nowrap font-mono text-[11px]">{r.docType}</td>
                    <td className="py-2 pr-2 whitespace-nowrap font-mono">{r.businessDate}</td>
                    <td className="py-2 pr-2">
                      <div>{r.customerName || "-"}</div>
                      {r.customerPhone ? (
                        <div className="font-mono text-[10px] text-slate-500">{r.customerPhone}</div>
                      ) : null}
                    </td>
                    <td className="py-2 pr-2">
                      <span className="whitespace-nowrap rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium">
                        {r.deliveryStatus ? `${r.status} / ${r.deliveryStatus}` : r.status}
                      </span>
                    </td>
                    <td className="py-2 pr-2 text-right font-mono">{formatHkd(r.netAmountHkd)}</td>
                    <td className="py-2 pr-2 text-right font-mono text-rose-700">
                      {r.balanceDueHkd > 0 ? formatHkd(r.balanceDueHkd) : "-"}
                    </td>
                    <td className="max-w-[240px] truncate py-2 pr-2 text-slate-600">
                      {r.deliveryAddress || r.notes || "-"}
                    </td>
                    <td className="py-2 text-right whitespace-nowrap">
                      <div className="flex justify-end gap-1">
                        {folder === "inbox" && r.deliveryStatus !== "delivered" ? (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleConfirmDelivery(r.invoiceNo)}
                            className="rounded bg-emerald-600 px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-emerald-700"
                          >
                            確認送達
                          </button>
                        ) : null}
                        <Link
                          href={`/invoices/${encodeURIComponent(r.invoiceNo)}/print`}
                          className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[10px] hover:bg-slate-100"
                        >
                          列印
                        </Link>
                      </div>
                    </td>
                  </tr>
                ))}
                {!loading && rows.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="p-8 text-center text-slate-400">
                      此工作夾暫無單據
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
