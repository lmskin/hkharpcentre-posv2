"use client";

import { useCallback, useEffect, useState } from "react";

interface AttachmentItem {
  id: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  caption: string;
  uploadedBy: string;
  uploadedAtIso: string;
  url: string;
}

export function BillAttachmentsModal({
  invoiceNo,
  onClose,
}: {
  invoiceNo: string;
  onClose: () => void;
}) {
  const [items, setItems] = useState<AttachmentItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [caption, setCaption] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [managerPin, setManagerPin] = useState("");
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  const loadList = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/bills/${encodeURIComponent(invoiceNo)}/attachments`);
      const data = (await res.json()) as { attachments?: AttachmentItem[]; error?: string };
      if (!res.ok) throw new Error(data.error ?? "未能讀取單據附件");
      setItems(data.attachments ?? []);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "未能讀取單據附件");
    } finally {
      setLoading(false);
    }
  }, [invoiceNo]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  async function handleUpload(e: React.FormEvent) {
    e.preventDefault();
    if (!file) return;
    setUploading(true);
    setErr("");
    setMsg("");
    try {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("caption", caption.trim());
      const res = await fetch(`/api/bills/${encodeURIComponent(invoiceNo)}/attachments`, {
        method: "POST",
        body: fd,
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok) throw new Error(data.error ?? "上載失敗");
      setFile(null);
      setCaption("");
      setMsg("已上載單據附件影像。");
      await loadList();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "上載失敗");
    } finally {
      setUploading(false);
    }
  }

  async function handleDelete(id: string) {
    if (!window.confirm("確定刪除此單據附件？")) return;
    setErr("");
    setMsg("");
    const pinSuffix = managerPin.trim() ? `&managerPin=${encodeURIComponent(managerPin.trim())}` : "";
    const res = await fetch(
      `/api/bills/${encodeURIComponent(invoiceNo)}/attachments?file=${encodeURIComponent(id)}${pinSuffix}`,
      { method: "DELETE" },
    );
    const data = (await res.json()) as { error?: string };
    if (!res.ok) {
      setErr(data.error ?? "刪除失敗 (需要 L4+ 或輸入經理 PIN)");
      return;
    }
    setMsg("已刪除附件。");
    await loadList();
  }

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/45 p-4 print:hidden"
      role="dialog"
      aria-modal="true"
      aria-label="單據附件影像"
    >
      <div className="flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-slate-300 bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 bg-slate-900 px-4 py-2.5 text-white">
          <div className="text-sm font-bold">
            單據附件影像 (fmBillImage) · <span className="font-mono">{invoiceNo}</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded px-2 py-0.5 text-xs hover:bg-white/15"
          >
            關閉 ✕
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-auto p-4 text-xs">
          <form onSubmit={(e) => void handleUpload(e)} className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2">
            <div className="font-semibold text-slate-800">
              上載入數紙 / 支票影本 / 客戶簽收單 (PNG, JPG, WebP, GIF, PDF · 上限 10 MB)
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif,application/pdf"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                className="text-xs"
              />
              <input
                type="text"
                value={caption}
                onChange={(e) => setCaption(e.target.value)}
                placeholder="備註 (例：銀行入數紙 / 簽收單)"
                className="flex-1 rounded border border-slate-300 bg-white px-2.5 py-1.5"
              />
              <input
                type="password"
                value={managerPin}
                onChange={(e) => setManagerPin(e.target.value)}
                placeholder="刪除用經理 PIN (選填)"
                className="w-36 rounded border border-slate-300 bg-white px-2 py-1.5 font-mono"
              />
              <button
                type="submit"
                disabled={!file || uploading}
                className="rounded-lg bg-indigo-600 px-4 py-1.5 font-semibold text-white hover:bg-indigo-700 disabled:opacity-40"
              >
                {uploading ? "上載中…" : "上載附件"}
              </button>
            </div>
            {err ? <div className="font-semibold text-rose-700">{err}</div> : null}
            {msg ? <div className="font-semibold text-emerald-700">{msg}</div> : null}
          </form>

          {loading ? (
            <div className="py-6 text-center text-slate-500">讀取附件列表中…</div>
          ) : items.length === 0 ? (
            <div className="rounded-lg border border-dashed border-slate-300 py-8 text-center text-slate-500">
              此單據暫無附件影像。
            </div>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2">
              {items.map((item) => {
                const isImg = item.mimeType.startsWith("image/");
                return (
                  <div key={item.id} className="flex flex-col rounded-lg border border-slate-200 bg-white p-2.5 shadow-xs">
                    <div className="mb-2 flex h-44 items-center justify-center overflow-hidden rounded bg-slate-100">
                      {isImg ? (
                        <a href={item.url} target="_blank" rel="noreferrer" className="block h-full w-full">
                          <img
                            src={item.url}
                            alt={item.caption || item.originalName}
                            className="h-full w-full object-contain"
                          />
                        </a>
                      ) : (
                        <a
                          href={item.url}
                          target="_blank"
                          rel="noreferrer"
                          className="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 font-semibold text-indigo-700 hover:bg-indigo-100"
                        >
                          開啟 PDF 檔案 ↗
                        </a>
                      )}
                    </div>
                    <div className="truncate font-semibold text-slate-900" title={item.originalName}>
                      {item.originalName}
                    </div>
                    {item.caption ? <div className="text-slate-600">{item.caption}</div> : null}
                    <div className="mt-1 flex items-center justify-between text-[11px] text-slate-400">
                      <span>
                        {(item.sizeBytes / 1024).toFixed(1)} KB · {item.uploadedBy}
                      </span>
                      <div className="flex gap-2">
                        <a href={item.url} target="_blank" rel="noreferrer" className="text-indigo-600 hover:underline">
                          開啟
                        </a>
                        <button
                          type="button"
                          onClick={() => void handleDelete(item.id)}
                          className="text-rose-600 hover:underline"
                        >
                          刪除
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
