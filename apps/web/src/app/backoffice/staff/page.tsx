"use client";

import { useCallback, useEffect, useState } from "react";

interface StaffAdminRow {
  id: number;
  legacyId: string;
  displayName: string;
  phone: string;
  cardNo: string;
  roleId: number;
  roleCode: string;
  roleName: string;
  roleLevel: number;
  shopId: number;
  shopCode: string;
  shopNameZh: string;
  shopNameEn: string;
  hasPin: boolean;
  active: boolean;
  createdAtIso: string;
}

interface RoleOpt {
  id: number;
  code: string;
  name: string;
  legacyAuthorityLevel: number;
}

interface ShopOpt {
  id: number;
  legacySn: number;
  code: string;
  nameZh: string;
  nameEn: string;
  active: boolean;
}

export default function StaffBackOfficePage() {
  const [items, setItems] = useState<StaffAdminRow[]>([]);
  const [roles, setRoles] = useState<RoleOpt[]>([]);
  const [shops, setShops] = useState<ShopOpt[]>([]);
  const [q, setQ] = useState("");
  const [includeInactive, setIncludeInactive] = useState(true);
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState("");
  const [msgIsError, setMsgIsError] = useState(false);
  const [busy, setBusy] = useState(false);

  // Form state
  const [editingId, setEditingId] = useState<number | undefined>(undefined);
  const [legacyId, setLegacyId] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [roleLevel, setRoleLevel] = useState("1");
  const [shopId, setShopId] = useState("");
  const [phone, setPhone] = useState("");
  const [cardNo, setCardNo] = useState("");
  const [active, setActive] = useState(true);
  const [newPassword, setNewPassword] = useState("");
  const [newPin, setNewPin] = useState("");

  const showToast = (text: string, isErr = false) => {
    setMsg(text);
    setMsgIsError(isErr);
  };

  const loadStaff = useCallback(async (query: string, showAll: boolean) => {
    setLoading(true);
    try {
      const sp = new URLSearchParams({ admin: "1" });
      if (query.trim()) sp.set("q", query.trim());
      if (showAll) sp.set("includeInactive", "1");
      const res = await fetch(`/api/staff?${sp.toString()}`);
      const data = (await res.json()) as {
        items?: StaffAdminRow[];
        roles?: RoleOpt[];
        shops?: ShopOpt[];
        error?: string;
      };
      if (!res.ok) {
        showToast(data.error ?? "未能讀取職員資料 (需要 L4+ 權限)", true);
        return;
      }
      setItems(data.items ?? []);
      setRoles(data.roles ?? []);
      setShops(data.shops ?? []);
      setShopId((prev) => prev || String(data.shops?.[0]?.id ?? ""));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStaff(q, includeInactive);
  }, [q, includeInactive, loadStaff]);

  function resetForm() {
    setEditingId(undefined);
    setLegacyId("");
    setDisplayName("");
    setRoleLevel("1");
    setShopId(String(shops[0]?.id ?? ""));
    setPhone("");
    setCardNo("");
    setActive(true);
    setNewPassword("");
    setNewPin("");
  }

  function selectRow(row: StaffAdminRow) {
    setEditingId(row.id);
    setLegacyId(row.legacyId);
    setDisplayName(row.displayName);
    setRoleLevel(String(row.roleLevel));
    setShopId(String(row.shopId));
    setPhone(row.phone);
    setCardNo(row.cardNo);
    setActive(row.active);
    setNewPassword("");
    setNewPin("");
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!legacyId.trim() || !displayName.trim() || !shopId) return;
    setBusy(true);
    setMsg("");
    try {
      const res = await fetch("/api/staff", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: editingId,
          legacyId: legacyId.trim(),
          displayName: displayName.trim(),
          roleLevel: Number(roleLevel),
          shopId: Number(shopId),
          phone: phone.trim(),
          cardNo: cardNo.trim(),
          active,
          newPassword: newPassword.trim() || undefined,
          newPin: newPin.trim() || undefined,
        }),
      });
      const data = (await res.json()) as { ok?: boolean; id?: number; created?: boolean; error?: string };
      if (!res.ok) {
        showToast(data.error ?? "儲存職員失敗 (需要 L5 管理員權限)", true);
        return;
      }
      showToast(data.created ? `已新增職員 ${legacyId.trim()}` : `已更新職員 ${legacyId.trim()}`);
      setNewPassword("");
      setNewPin("");
      if (data.id) setEditingId(data.id);
      await loadStaff(q, includeInactive);
    } finally {
      setBusy(false);
    }
  }

  async function handleDeactivate(row: StaffAdminRow) {
    setBusy(true);
    try {
      const res = await fetch(`/api/staff?id=${row.id}`, { method: "DELETE" });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok) {
        showToast(data.error ?? "停用職員失敗 (需要 L5 管理員權限)", true);
        return;
      }
      showToast(`已停用職員 ${row.legacyId} (${row.displayName})`);
      if (editingId === row.id) setActive(false);
      await loadStaff(q, includeInactive);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-5 py-3 shadow-xs">
        <div>
          <h1 className="text-lg font-bold text-slate-900">職員管理 (BOSMaint 10801 Staff)</h1>
          <p className="text-xs text-slate-500">
            管理職員編號、權限級別 (L1–L5)、所屬分店、聯絡電話、職員卡號及登入密碼 / 6 位收銀 PIN。
          </p>
        </div>
        <button
          type="button"
          onClick={resetForm}
          className="rounded-lg border border-indigo-300 bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-100"
        >
          + 新增職員
        </button>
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

      <div className="grid gap-5 lg:grid-cols-12">
        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-medium text-slate-600">
              共 {items.length} 位職員 {loading ? "· 載入中..." : ""}
            </div>
            <div className="flex items-center gap-2 text-xs">
              <label className="flex items-center gap-1 text-slate-600">
                <input
                  type="checkbox"
                  checked={includeInactive}
                  onChange={(e) => setIncludeInactive(e.target.checked)}
                />
                顯示已停用
              </label>
              <input
                type="search"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="搜尋編號 / 名稱 / 電話 / 卡號"
                className="w-56 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
              />
            </div>
          </div>

          <div className="mt-3 max-h-[540px] overflow-auto">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-white">
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2 pr-2">編號</th>
                  <th className="py-2 pr-2">顯示名稱</th>
                  <th className="py-2 pr-2">權限</th>
                  <th className="py-2 pr-2">分店</th>
                  <th className="py-2 pr-2">電話</th>
                  <th className="py-2 pr-2">PIN</th>
                  <th className="py-2 pr-2">狀態</th>
                  <th className="py-2 text-right">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {items.map((row) => (
                  <tr
                    key={row.id}
                    onClick={() => selectRow(row)}
                    className={`cursor-pointer ${
                      editingId === row.id ? "bg-indigo-50" : "hover:bg-slate-50"
                    } ${row.active ? "" : "opacity-55"}`}
                  >
                    <td className="py-2 pr-2 font-mono font-semibold">{row.legacyId}</td>
                    <td className="py-2 pr-2 font-medium">{row.displayName}</td>
                    <td className="py-2 pr-2">
                      <span className="whitespace-nowrap rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px]">
                        L{row.roleLevel} · {row.roleName}
                      </span>
                    </td>
                    <td className="py-2 pr-2 whitespace-nowrap">{row.shopNameEn || row.shopNameZh}</td>
                    <td className="py-2 pr-2 font-mono text-slate-600">{row.phone || "-"}</td>
                    <td className="py-2 pr-2 text-slate-600">{row.hasPin ? "已設" : "-"}</td>
                    <td className="py-2 pr-2">
                      <span
                        className={`whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                          row.active
                            ? "bg-emerald-50 text-emerald-700"
                            : "bg-slate-200 text-slate-600"
                        }`}
                      >
                        {row.active ? "啟用" : "停用"}
                      </span>
                    </td>
                    <td className="py-2 text-right" onClick={(e) => e.stopPropagation()}>
                      {row.active ? (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleDeactivate(row)}
                          className="rounded border border-rose-200 bg-rose-50 px-2 py-0.5 text-[10px] font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-40"
                        >
                          停用
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs lg:col-span-5">
          <h2 className="text-sm font-bold text-slate-900">
            {editingId ? `修改職員 · ${legacyId}` : "新增職員 (L5 Admin)"}
          </h2>
          <form onSubmit={(e) => void handleSave(e)} className="mt-3 space-y-3 text-xs">
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block font-medium text-slate-600">員工編號 (ID) *</label>
                <input
                  name="staffLegacyId"
                  value={legacyId}
                  onChange={(e) => setLegacyId(e.target.value)}
                  required
                  placeholder="e.g. 5003"
                  className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 font-mono"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-600">顯示名稱 *</label>
                <input
                  name="staffDisplayName"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  required
                  placeholder="Name / 名稱"
                  className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block font-medium text-slate-600">權限級別 (Role)</label>
                <select
                  name="staffRoleLevel"
                  value={roleLevel}
                  onChange={(e) => setRoleLevel(e.target.value)}
                  className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5"
                >
                  {roles.map((r) => (
                    <option key={r.id} value={String(r.legacyAuthorityLevel)}>
                      L{r.legacyAuthorityLevel} · {r.name}
                    </option>
                  ))}
                  {roles.length === 0 ? (
                    <>
                      <option value="1">L1 · Cashier</option>
                      <option value="2">L2 · Senior Cashier</option>
                      <option value="3">L3 · Supervisor</option>
                      <option value="4">L4 · Manager</option>
                      <option value="5">L5 · Admin</option>
                    </>
                  ) : null}
                </select>
              </div>
              <div>
                <label className="block font-medium text-slate-600">所屬分店 (Shop)</label>
                <select
                  name="staffShopId"
                  value={shopId}
                  onChange={(e) => setShopId(e.target.value)}
                  className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5"
                >
                  {shops.map((s) => (
                    <option key={s.id} value={String(s.id)}>
                      {s.legacySn} · {s.nameEn || s.nameZh}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block font-medium text-slate-600">聯絡電話</label>
                <input
                  name="staffPhone"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 font-mono"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-600">職員卡號 (Card No.)</label>
                <input
                  name="staffCardNo"
                  value={cardNo}
                  onChange={(e) => setCardNo(e.target.value)}
                  className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 font-mono"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
              <div>
                <label className="block font-medium text-slate-600">
                  重設密碼 {editingId ? "(留空不變)" : "(選填)"}
                </label>
                <input
                  type="password"
                  name="staffNewPassword"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="新登入密碼"
                  className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-600">
                  重設 6 位 PIN {editingId ? "(留空不變)" : "(選填)"}
                </label>
                <input
                  type="password"
                  inputMode="numeric"
                  maxLength={6}
                  name="staffNewPin"
                  value={newPin}
                  onChange={(e) => setNewPin(e.target.value.replace(/\D/g, "").slice(0, 6))}
                  placeholder="6 位數字"
                  className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 font-mono"
                />
              </div>
            </div>

            <label className="flex items-center gap-2 text-slate-700">
              <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
              帳號啟用 (Active)
            </label>

            <button
              type="submit"
              disabled={busy}
              className="w-full rounded-lg bg-slate-900 py-2.5 font-semibold text-white hover:bg-slate-800 disabled:opacity-40"
            >
              {editingId ? "儲存職員修改" : "建立新職員"}
            </button>
          </form>
        </section>
      </div>
    </div>
  );
}
