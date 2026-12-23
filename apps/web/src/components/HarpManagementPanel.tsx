"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type {
  HarpInventoryRecord,
  HarpInventoryStatus,
  HarpRentalLocationStatus,
  HarpRentalRecord,
} from "@hkharp/db";
import { AutoSuggestInput } from "@/components/AutoSuggestInput";
import { downloadExcelFile } from "@/lib/excel-export";

type PanelTab = "list" | "rental";

interface HarpProductOpt {
  id: number;
  barcode: string;
  ubc: string;
  nameZh: string;
  nameEn: string;
  colorName: string;
  sellPriceHkd: number;
}

const INVENTORY_STATUS_META: Record<
  HarpInventoryStatus,
  { label: string; short: string; rowClass: string; badgeClass: string }
> = {
  IN_STOCK: {
    label: "現貨可售 (倉/中心)",
    short: "現貨可售",
    rowClass: "bg-white text-[#c00000]",
    badgeClass: "border-[#c00000] bg-white text-[#c00000]",
  },
  IN_TRANSIT_UNRESERVED: {
    label: "準備到港 (未有客訂)",
    short: "未到港(未訂)",
    rowClass: "bg-[#d9ead3] text-[#c00000]",
    badgeClass: "border-[#38761d] bg-[#d9ead3] text-[#c00000]",
  },
  PREORDER_IN_TRANSIT: {
    label: "客人已訂 (未到港)",
    short: "已訂(未到港)",
    rowClass: "bg-[#d9ead3] text-[#1155cc]",
    badgeClass: "border-[#1155cc] bg-[#d9ead3] text-[#1155cc]",
  },
  SOLD_PENDING_DELIVERY: {
    label: "已售待送 (已買未送)",
    short: "已售待送",
    rowClass: "bg-white text-[#e67e00]",
    badgeClass: "border-[#e67e00] bg-[#fff4e5] text-[#c45b00]",
  },
  COMPLETED: {
    label: "已完成 (已送/已售)",
    short: "已完成",
    rowClass: "bg-white text-black",
    badgeClass: "border-[#808080] bg-[#f4f4f4] text-black",
  },
};

const RENTAL_STATUS_META: Record<
  HarpRentalLocationStatus,
  { label: string; badgeClass: string }
> = {
  ON_RENTAL: { label: "已租出 (On Rental)", badgeClass: "border-[#1d4ed8] bg-[#dbeafe] text-[#1e40af]" },
  CENTRE: { label: "中心現琴 (Centre)", badgeClass: "border-[#15803d] bg-[#dcfce7] text-[#166534]" },
  WAREHOUSE: { label: "存倉 (Warehouse)", badgeClass: "border-[#7c3aed] bg-[#ede9fe] text-[#5b21b6]" },
  SOLD_SELLING: { label: "已售 / 代售 (SOLD)", badgeClass: "border-[#9ca3af] bg-[#f3f4f6] text-[#374151]" },
  WAITING_LIST: { label: "輪候名單 (Waiting)", badgeClass: "border-[#b45309] bg-[#fef3c7] text-[#92400e]" },
};

const INPUT_CLS = "border border-[#7f9db9] bg-white px-2 py-1 text-[12px] text-black";
const BTN_CLS =
  "border border-[#7f9db9] bg-[#f0f0f0] px-2.5 py-1 text-[12px] text-black hover:bg-[#e5e1d5] disabled:opacity-40";

function inferRentalDueSoon(dueDate: string | null): boolean {
  if (!dueDate) return false;
  const dueMs = new Date(`${dueDate}T00:00:00+08:00`).getTime();
  if (!Number.isFinite(dueMs)) return false;
  const diffDays = (dueMs - Date.now()) / 86_400_000;
  return diffDays <= 14;
}

export function HarpManagementPanel({
  embedded = false,
  initialTab = "list",
  onClose,
  onSelectHarpForCart,
}: {
  embedded?: boolean;
  initialTab?: PanelTab;
  onClose?: () => void;
  onSelectHarpForCart?: (harp: {
    sku: string;
    ubc: string;
    model: string;
    color: string;
    serialNo: string;
    sellingPriceHkd: number | null;
  }) => void;
}) {
  const [tab, setTab] = useState<PanelTab>(initialTab);
  const [invStatus, setInvStatus] = useState<string>("IN_STOCK");
  const manualInvStatusRef = useRef(false);
  const invSeqRef = useRef(0);
  const rentalSeqRef = useRef(0);
  const [invOnlySh, setInvOnlySh] = useState(false);
  const [invQuery, setInvQuery] = useState("");
  const [invItems, setInvItems] = useState<HarpInventoryRecord[]>([]);
  const [invTotal, setInvTotal] = useState(0);
  const [invCounts, setInvCounts] = useState<Record<string, number>>({});

  const [rentalStatus, setRentalStatus] = useState<string>("ALL");
  const [rentalQuery, setRentalQuery] = useState("");
  const [rentalItems, setRentalItems] = useState<HarpRentalRecord[]>([]);
  const [rentalCounts, setRentalCounts] = useState<Record<string, number>>({});

  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");

  // Harplist product options for picker
  const [harpCatalog, setHarpCatalog] = useState<HarpProductOpt[]>([]);

  // Modal state for Adding / Editing Harplist entry
  const [invModal, setInvModal] = useState<{
    mode: "batch" | "single";
    id?: number;
    sku: string;
    brand: string;
    model: string;
    color: string;
    serialNo: string;
    serialListText: string;
    inventoryStatus: HarpInventoryStatus;
    location: string;
    isSecondhand: boolean;
    poNo: string;
    ovNo: string;
    hInvoiceNo: string;
    dInvoiceNo: string;
    arrivalTime: string;
    customerName: string;
    customerTel: string;
    teacherName: string;
    deliveryAddress: string;
    shippingStatus: string;
    paymentRemark: string;
    sellingPriceText: string;
    remarks: string;
  } | null>(null);

  // Modal state for Adding / Editing Harp Rental entry
  const [rentalModal, setRentalModal] = useState<{
    id?: number;
    locationStatus: HarpRentalLocationStatus;
    sku: string;
    model: string;
    harpType: string;
    serialNo: string;
    color: string;
    customerName: string;
    contact: string;
    dueDateText: string;
    dueDate: string;
    highlightFlag: string;
    followUpRemark: string;
    monthlyRentText: string;
    buyoutPriceText: string;
  } | null>(null);

  const loadHarplist = useCallback(async () => {
    const seq = ++invSeqRef.current;
    setLoading(true);
    try {
      const sp = new URLSearchParams({
        tab: "list",
        status: invStatus,
        q: invQuery.trim(),
        limit: "250",
      });
      if (invOnlySh) sp.set("onlySecondhand", "1");
      const res = await fetch(`/api/harps?${sp.toString()}`);
      if (seq !== invSeqRef.current) return;
      if (!res.ok) throw new Error("未能讀取豎琴清單");
      const data = (await res.json()) as {
        items: HarpInventoryRecord[];
        total: number;
        statusCounts: Record<string, number>;
      };
      if (seq !== invSeqRef.current) return;
      setInvItems(data.items ?? []);
      setInvTotal(data.total ?? 0);
      setInvCounts(data.statusCounts ?? {});
    } catch (err) {
      if (seq === invSeqRef.current) {
        setMsg(err instanceof Error ? err.message : "未能讀取豎琴清單");
      }
    } finally {
      if (seq === invSeqRef.current) setLoading(false);
    }
  }, [invStatus, invOnlySh, invQuery]);

  const loadRentals = useCallback(async () => {
    const seq = ++rentalSeqRef.current;
    setLoading(true);
    try {
      const sp = new URLSearchParams({
        tab: "rental",
        status: rentalStatus,
        q: rentalQuery.trim(),
      });
      const res = await fetch(`/api/harps?${sp.toString()}`);
      if (seq !== rentalSeqRef.current) return;
      if (!res.ok) throw new Error("未能讀取已出租豎琴表");
      const data = (await res.json()) as {
        items: HarpRentalRecord[];
        statusCounts: Record<string, number>;
      };
      if (seq !== rentalSeqRef.current) return;
      setRentalItems(data.items ?? []);
      setRentalCounts(data.statusCounts ?? {});
    } catch (err) {
      if (seq === rentalSeqRef.current) {
        setMsg(err instanceof Error ? err.message : "未能讀取已出租豎琴表");
      }
    } finally {
      if (seq === rentalSeqRef.current) setLoading(false);
    }
  }, [rentalStatus, rentalQuery]);

  useEffect(() => {
    if (tab === "list") void loadHarplist();
    else void loadRentals();
  }, [tab, loadHarplist, loadRentals]);

  useEffect(() => {
    fetch("/api/products?categoryC1=3&page=1&pageSize=400")
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { items?: Array<Record<string, unknown>> } | null) => {
        if (!Array.isArray(data?.items)) return;
        setHarpCatalog(
          data.items.map((p) => ({
            id: Number(p.id),
            barcode: String(p.sku ?? p.barcode ?? ""),
            ubc: String(p.ubc ?? ""),
            nameZh: String(p.nameZh ?? ""),
            nameEn: String(p.nameEn ?? ""),
            colorName: String(p.colorName ?? ""),
            sellPriceHkd: Number(p.unitPriceHkd ?? p.sellPrice ?? 0),
          })),
        );
      })
      .catch(() => {});
  }, []);

  function openNewHarplistModal(mode: "batch" | "single") {
    setInvModal({
      mode,
      sku: "",
      brand: "Salvi",
      model: "",
      color: "",
      serialNo: "",
      serialListText: "",
      inventoryStatus: "IN_STOCK",
      location: "Centre",
      isSecondhand: false,
      poNo: "",
      ovNo: "",
      hInvoiceNo: "",
      dInvoiceNo: "",
      arrivalTime: "",
      customerName: "",
      customerTel: "",
      teacherName: "",
      deliveryAddress: "",
      shippingStatus: "",
      paymentRemark: "",
      sellingPriceText: "",
      remarks: "",
    });
  }

  function openEditHarplistModal(row: HarpInventoryRecord) {
    setInvModal({
      mode: "single",
      id: row.id,
      sku: row.sku,
      brand: row.brand,
      model: row.model,
      color: row.color,
      serialNo: row.serialNo,
      serialListText: "",
      inventoryStatus: row.inventoryStatus,
      location: row.location,
      isSecondhand: row.isSecondhand,
      poNo: row.poNo,
      ovNo: row.ovNo,
      hInvoiceNo: row.hInvoiceNo,
      dInvoiceNo: row.dInvoiceNo,
      arrivalTime: row.arrivalTime,
      customerName: row.customerName,
      customerTel: row.customerTel,
      teacherName: row.teacherName,
      deliveryAddress: row.deliveryAddress,
      shippingStatus: row.shippingStatus,
      paymentRemark: row.paymentRemark,
      sellingPriceText: row.sellingPriceHkd !== null ? String(row.sellingPriceHkd) : "",
      remarks: row.remarks,
    });
  }

  async function saveInventoryModal() {
    if (!invModal) return;
    setBusy(true);
    setMsg("");
    try {
      if (invModal.mode === "batch") {
        const sns = invModal.serialListText
          .split(/[\n,;，、]+/)
          .map((s) => s.trim())
          .filter(Boolean);
        if (!invModal.sku.trim()) throw new Error("請選擇貨品編碼 (SKU)");
        if (sns.length === 0) throw new Error("請輸入最少一個琴身序號 (S/N)");
        const res = await fetch("/api/harps", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            kind: "inventory_batch_arrival",
            sku: invModal.sku.trim(),
            serialNumbers: sns,
            inventoryStatus: invModal.inventoryStatus,
            poNo: invModal.poNo.trim(),
            location: invModal.location.trim(),
            remarks: invModal.remarks.trim(),
          }),
        });
        const data = (await res.json()) as { ok?: boolean; items?: unknown[]; error?: string };
        if (!res.ok) throw new Error(data.error ?? "批量新增失敗");
        setMsg(`已登記 ${data.items?.length ?? sns.length} 部豎琴 S/N（${invModal.sku}）`);
      } else {
        if (!invModal.model.trim()) throw new Error("請填寫豎琴型號 Model");
        const priceNum = Number(invModal.sellingPriceText);
        const res = await fetch("/api/harps", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            kind: "inventory_upsert",
            id: invModal.id,
            sku: invModal.sku.trim(),
            brand: invModal.brand.trim(),
            model: invModal.model.trim(),
            color: invModal.color.trim(),
            serialNo: invModal.serialNo.trim(),
            inventoryStatus: invModal.inventoryStatus,
            location: invModal.location.trim(),
            isSecondhand: invModal.isSecondhand,
            poNo: invModal.poNo.trim(),
            ovNo: invModal.ovNo.trim(),
            hInvoiceNo: invModal.hInvoiceNo.trim(),
            dInvoiceNo: invModal.dInvoiceNo.trim(),
            arrivalTime: invModal.arrivalTime.trim(),
            customerName: invModal.customerName.trim(),
            customerTel: invModal.customerTel.trim(),
            teacherName: invModal.teacherName.trim(),
            deliveryAddress: invModal.deliveryAddress.trim(),
            shippingStatus: invModal.shippingStatus.trim(),
            paymentRemark: invModal.paymentRemark.trim(),
            sellingPriceHkd:
              invModal.sellingPriceText.trim() !== "" && Number.isFinite(priceNum) ? priceNum : null,
            remarks: invModal.remarks.trim(),
          }),
        });
        const data = (await res.json()) as { error?: string };
        if (!res.ok) throw new Error(data.error ?? "儲存豎琴紀錄失敗");
        setMsg(invModal.id ? `已更新豎琴 ${invModal.model} ${invModal.serialNo}` : `已新增豎琴 ${invModal.model}`);
      }
      setInvModal(null);
      await loadHarplist();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "儲存失敗");
    } finally {
      setBusy(false);
    }
  }

  async function deleteInvRow(id: number) {
    if (!window.confirm("確定刪除此豎琴紀錄？")) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/harps?kind=inventory&id=${id}`, { method: "DELETE" });
      if (!res.ok) throw new Error("刪除失敗");
      setMsg("已刪除豎琴紀錄");
      await loadHarplist();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "刪除失敗");
    } finally {
      setBusy(false);
    }
  }

  function openNewRentalModal() {
    setRentalModal({
      locationStatus: "ON_RENTAL",
      sku: "",
      model: "",
      harpType: "Lever",
      serialNo: "",
      color: "",
      customerName: "",
      contact: "",
      dueDateText: "",
      dueDate: "",
      highlightFlag: "",
      followUpRemark: "",
      monthlyRentText: "",
      buyoutPriceText: "",
    });
  }

  function openEditRentalModal(r: HarpRentalRecord) {
    setRentalModal({
      id: r.id,
      locationStatus: r.locationStatus,
      sku: r.sku,
      model: r.model,
      harpType: r.harpType,
      serialNo: r.serialNo,
      color: r.color,
      customerName: r.customerName,
      contact: r.contact,
      dueDateText: r.dueDateText,
      dueDate: r.dueDate ?? "",
      highlightFlag: r.highlightFlag,
      followUpRemark: r.followUpRemark,
      monthlyRentText: r.monthlyRentHkd !== null ? String(r.monthlyRentHkd) : "",
      buyoutPriceText: r.buyoutPriceHkd !== null ? String(r.buyoutPriceHkd) : "",
    });
  }

  async function saveRentalModal() {
    if (!rentalModal) return;
    if (!rentalModal.model.trim()) {
      setMsg("請填寫豎琴型號 Model");
      return;
    }
    setBusy(true);
    setMsg("");
    try {
      const rentNum = Number(rentalModal.monthlyRentText);
      const boNum = Number(rentalModal.buyoutPriceText);
      const res = await fetch("/api/harps", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "rental_upsert",
          id: rentalModal.id,
          locationStatus: rentalModal.locationStatus,
          sku: rentalModal.sku.trim(),
          model: rentalModal.model.trim(),
          harpType: rentalModal.harpType.trim(),
          serialNo: rentalModal.serialNo.trim(),
          color: rentalModal.color.trim(),
          customerName: rentalModal.customerName.trim(),
          contact: rentalModal.contact.trim(),
          dueDateText: (rentalModal.dueDateText || rentalModal.dueDate).trim(),
          dueDate: rentalModal.dueDate.trim() || null,
          highlightFlag: rentalModal.highlightFlag,
          followUpRemark: rentalModal.followUpRemark.trim(),
          monthlyRentHkd:
            rentalModal.monthlyRentText.trim() !== "" && Number.isFinite(rentNum) ? rentNum : null,
          buyoutPriceHkd:
            rentalModal.buyoutPriceText.trim() !== "" && Number.isFinite(boNum) ? boNum : null,
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? "儲存出租/存琴紀錄失敗");
      setMsg(rentalModal.id ? `已更新租琴紀錄 ${rentalModal.model}` : `已新增租琴紀錄 ${rentalModal.model}`);
      setRentalModal(null);
      await loadRentals();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "儲存失敗");
    } finally {
      setBusy(false);
    }
  }

  async function quickMoveRental(row: HarpRentalRecord, nextStatus: HarpRentalLocationStatus) {
    setBusy(true);
    try {
      const res = await fetch("/api/harps", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "rental_upsert",
          id: row.id,
          locationStatus: nextStatus,
          sku: row.sku,
          model: row.model,
          harpType: row.harpType,
          serialNo: row.serialNo,
          color: row.color,
          customerName:
            nextStatus === "CENTRE"
              ? "Centre"
              : nextStatus === "WAREHOUSE"
                ? "Warehouse"
                : row.customerName,
          contact: row.contact,
          dueDateText: row.dueDateText,
          dueDate: row.dueDate,
          highlightFlag: row.highlightFlag,
          followUpRemark: row.followUpRemark,
        }),
      });
      if (!res.ok) throw new Error("更新狀態失敗");
      setMsg(`已調動 ${row.model} (${row.serialNo}) 至 ${RENTAL_STATUS_META[nextStatus].label}`);
      await loadRentals();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "更新狀態失敗");
    } finally {
      setBusy(false);
    }
  }

  async function deleteRentalRow(id: number) {
    if (!window.confirm("確定刪除此租琴/存琴紀錄？")) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/harps?kind=rental&id=${id}`, { method: "DELETE" });
      if (!res.ok) throw new Error("刪除失敗");
      setMsg("已刪除租琴紀錄");
      await loadRentals();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "刪除失敗");
    } finally {
      setBusy(false);
    }
  }

  function exportExcel() {
    if (tab === "list") {
      downloadExcelFile("harp-inventory-list.xlsx", [
        [
          "狀態",
          "Product Code (SKU)",
          "UBC",
          "Brand",
          "Model",
          "S/N",
          "Colour",
          "位置",
          "二手",
          "Customer",
          "Tel",
          "H.Invoice",
          "PO / OV",
          "貨期/到貨",
          "Teacher",
          "Shipping",
          "款項",
          "備註",
        ],
        ...invItems.map((r) => [
          INVENTORY_STATUS_META[r.inventoryStatus]?.label ?? r.inventoryStatus,
          r.sku,
          r.ubc,
          r.brand,
          r.model,
          r.serialNo,
          r.color,
          r.location,
          r.isSecondhand ? "Y" : "",
          r.customerName,
          r.customerTel,
          r.hInvoiceNo,
          r.poNo || r.ovNo,
          r.arrivalTime,
          r.teacherName,
          r.shippingStatus,
          r.paymentRemark,
          r.remarks,
        ]),
      ]);
      return;
    }

    downloadExcelFile("harp-rental-record.xlsx", [
      ["位置/狀態", "Model", "Type", "S/N (Number)", "Colour", "Customer", "Contact", "Due-date", "Follow-up / Remark"],
      ...rentalItems.map((r) => [
        RENTAL_STATUS_META[r.locationStatus]?.label ?? r.locationStatus,
        r.model,
        r.harpType,
        r.serialNo,
        r.color,
        r.customerName,
        r.contact,
        r.dueDateText || r.dueDate || "",
        r.followUpRemark,
      ]),
    ]);
  }

  const content = (
    <div className="flex h-full min-h-0 flex-col border border-[#808080] bg-[#f0f0f0] text-[12px] text-black">
      {/* Header & Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#aca899] bg-[#e8eef5] px-3 py-1.5">
        <div className="flex items-center gap-2">
          <span className="text-[13px] font-bold text-[#0a246a]">
            豎琴管理中心 · Harplist &amp; Harp Rental
          </span>
          <div className="flex gap-1">
            <button
              type="button"
              onClick={() => setTab("list")}
              className={`border px-3 py-1 font-bold ${
                tab === "list"
                  ? "border-[#0a246a] bg-[#316ac5] text-white"
                  : "border-[#7f9db9] bg-white text-black hover:bg-[#f0f0f0]"
              }`}
            >
              現有豎琴清單 Harplist ({invCounts.ALL ?? 0})
            </button>
            <button
              type="button"
              onClick={() => setTab("rental")}
              className={`border px-3 py-1 font-bold ${
                tab === "rental"
                  ? "border-[#0a246a] bg-[#316ac5] text-white"
                  : "border-[#7f9db9] bg-white text-black hover:bg-[#f0f0f0]"
              }`}
            >
              已出租豎琴表 Harp Rental ({rentalCounts.ALL ?? 0})
            </button>
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={exportExcel}
            className="border border-[#1d6f42] bg-[#e6f4ea] px-2.5 py-1 font-bold text-[#135c33] hover:bg-[#d2ebd9]"
          >
            匯出 Excel (.xlsx)
          </button>
          {onClose ? (
            <button
              type="button"
              onClick={onClose}
              className="border border-[#7f9db9] bg-[#e1dfff] px-4 py-1 font-bold text-black hover:bg-[#d0ccff]"
            >
              離開
            </button>
          ) : null}
        </div>
      </div>

      {msg ? (
        <div className="border-b border-[#aca899] bg-[#ffffe1] px-3 py-1 font-bold text-[#0a246a]">
          {msg}
        </div>
      ) : null}

      {tab === "list" ? (
        <>
          {/* Filter Bar */}
          <div className="flex flex-wrap items-center gap-1.5 border-b border-[#aca899] bg-[#f4f4f2] p-2">
            {(
              [
                ["ALL", `全部 (${invCounts.ALL ?? 0})`, "border-[#7f9db9] bg-white text-black"],
                [
                  "IN_STOCK",
                  `現貨可售 (${invCounts.IN_STOCK ?? 0})`,
                  "border-[#c00000] bg-white text-[#c00000]",
                ],
                [
                  "PREORDER_IN_TRANSIT",
                  `客人已訂・未到港 (${invCounts.PREORDER_IN_TRANSIT ?? 0})`,
                  "border-[#1155cc] bg-[#d9ead3] text-[#1155cc]",
                ],
                [
                  "IN_TRANSIT_UNRESERVED",
                  `未有客訂・未到港 (${invCounts.IN_TRANSIT_UNRESERVED ?? 0})`,
                  "border-[#38761d] bg-[#d9ead3] text-[#c00000]",
                ],
                [
                  "SOLD_PENDING_DELIVERY",
                  `已售待送 (${invCounts.SOLD_PENDING_DELIVERY ?? 0})`,
                  "border-[#e67e00] bg-[#fff4e5] text-[#c45b00]",
                ],
                [
                  "COMPLETED",
                  `已完成 (${invCounts.COMPLETED ?? 0})`,
                  "border-[#808080] bg-[#f4f4f4] text-black",
                ],
              ] as const
            ).map(([st, lbl, cls]) => (
              <button
                key={st}
                type="button"
                onClick={() => {
                  manualInvStatusRef.current = true;
                  setInvStatus(st);
                }}
                className={`border px-2 py-0.5 text-[11px] font-bold ${
                  invStatus === st ? "ring-2 ring-[#316ac5] " + cls : cls
                }`}
              >
                {lbl}
              </button>
            ))}

            <label className="ml-1 flex items-center gap-1 text-[11px]">
              <input
                type="checkbox"
                checked={invOnlySh}
                onChange={(e) => setInvOnlySh(e.target.checked)}
              />
              只看二手琴
            </label>

            <input
              type="search"
              value={invQuery}
              onChange={(e) => {
                const nextQ = e.target.value;
                setInvQuery(nextQ);
                if (!manualInvStatusRef.current) {
                  setInvStatus(nextQ.trim() ? "ALL" : "IN_STOCK");
                }
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void loadHarplist();
                }
              }}
              placeholder="搜尋 Model / S/N / 貨碼 / 客戶 / 單號"
              className={`${INPUT_CLS} ml-auto w-60`}
            />

            <button
              type="button"
              onClick={() => openNewHarplistModal("batch")}
              className="border border-[#0a246a] bg-[#dbeafe] px-2.5 py-1 font-bold text-[#0a246a] hover:bg-white"
            >
              + 批量登記 S/N (到貨)
            </button>
            <button
              type="button"
              onClick={() => openNewHarplistModal("single")}
              className={BTN_CLS}
            >
              + 新增單部豎琴
            </button>
          </div>

          <div className="border-b border-[#d4d0c8] bg-white px-3 py-1 text-[11px] text-[#444]">
            狀態圖例：
            <span className="ml-2 font-bold text-[#c00000]">白底紅字＝倉/中心現貨可零售</span> ·
            <span className="ml-2 bg-[#d9ead3] px-1 font-bold text-[#1155cc]">綠底藍字＝客戶已訂未到港</span> ·
            <span className="ml-2 bg-[#d9ead3] px-1 font-bold text-[#c00000]">綠底紅字＝未到港無客訂</span> ·
            <span className="ml-2 font-bold text-[#e67e00]">橙字＝已買待送</span> ·
            <span className="ml-2 font-bold text-black">黑字＝已完成</span>
            <span className="ml-3 text-[#666]">（顯示 {invItems.length} / 共 {invTotal} 筆）</span>
          </div>

          {/* Harplist Table */}
          <div className="min-h-0 flex-1 overflow-auto bg-white">
            <table className="w-full border-collapse text-[11px]">
              <thead className="sticky top-0 z-10 bg-[#ece9d8] text-black shadow-[0_1px_0_#808080]">
                <tr>
                  <th className="border-r border-[#aca899] px-2 py-1 text-left">狀態</th>
                  <th className="border-r border-[#aca899] px-2 py-1 text-left">SKU / 貨碼</th>
                  <th className="border-r border-[#aca899] px-2 py-1 text-left">Brand</th>
                  <th className="border-r border-[#aca899] px-2 py-1 text-left">Model</th>
                  <th className="border-r border-[#aca899] px-2 py-1 text-left">S/N</th>
                  <th className="border-r border-[#aca899] px-2 py-1 text-left">Colour</th>
                  <th className="border-r border-[#aca899] px-2 py-1 text-left">Customer / Tel</th>
                  <th className="border-r border-[#aca899] px-2 py-1 text-left">H.Invoice / PO</th>
                  <th className="border-r border-[#aca899] px-2 py-1 text-left">位置 / 款項 / 備註</th>
                  <th className="px-2 py-1 text-center">操作</th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr>
                    <td colSpan={10} className="py-10 text-center text-[#555]">
                      載入豎琴清單中…
                    </td>
                  </tr>
                ) : invItems.length === 0 ? (
                  <tr>
                    <td colSpan={10} className="py-10 text-center text-[#555]">
                      <div>找不到符合條件的豎琴紀錄</div>
                      {invStatus !== "ALL" && invQuery.trim() !== "" ? (
                        <button
                          type="button"
                          onClick={() => setInvStatus("ALL")}
                          className="mt-2 border border-[#7f9db9] bg-white px-3 py-1 text-[11px] font-bold text-[#0a246a] hover:bg-[#eef4ff]"
                        >
                          切換至「全部狀態」搜尋「{invQuery.trim()}」
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ) : (
                  invItems.map((row) => {
                    const meta = INVENTORY_STATUS_META[row.inventoryStatus] ?? INVENTORY_STATUS_META.COMPLETED;
                    return (
                      <tr key={row.id} className={`border-b border-[#d4d0c8] ${meta.rowClass}`}>
                        <td className="border-r border-[#d4d0c8] px-2 py-1">
                          <span className={`inline-block border px-1.5 py-0.5 text-[10px] font-bold ${meta.badgeClass}`}>
                            {meta.short}
                          </span>
                        </td>
                        <td className="border-r border-[#d4d0c8] px-2 py-1 font-mono">
                          <div>{row.sku || "-"}</div>
                          {row.ubc && row.ubc !== row.sku ? (
                            <div className="text-[10px] opacity-75">{row.ubc}</div>
                          ) : null}
                        </td>
                        <td className="border-r border-[#d4d0c8] px-2 py-1">{row.brand}</td>
                        <td className="border-r border-[#d4d0c8] px-2 py-1 font-semibold">
                          {row.model}
                          {row.isSecondhand ? (
                            <span className="ml-1 rounded bg-[#fef3c7] px-1 text-[10px] text-[#92400e]">二手</span>
                          ) : null}
                        </td>
                        <td className="border-r border-[#d4d0c8] px-2 py-1 font-mono font-bold">
                          {row.serialNo || "-"}
                        </td>
                        <td className="border-r border-[#d4d0c8] px-2 py-1">{row.color || "-"}</td>
                        <td className="border-r border-[#d4d0c8] px-2 py-1">
                          <div>{row.customerName || "-"}</div>
                          {row.customerTel ? <div className="font-mono text-[10px]">{row.customerTel}</div> : null}
                        </td>
                        <td className="border-r border-[#d4d0c8] px-2 py-1 font-mono text-[10px]">
                          {row.hInvoiceNo ? <div>H:{row.hInvoiceNo}</div> : null}
                          {row.poNo ? <div>PO:{row.poNo}</div> : null}
                          {row.ovNo ? <div>OV:{row.ovNo}</div> : null}
                        </td>
                        <td className="border-r border-[#d4d0c8] px-2 py-1 text-[10px]">
                          <div>{[row.location, row.paymentRemark, row.shippingStatus].filter(Boolean).join(" · ")}</div>
                          {row.remarks ? <div className="opacity-80">{row.remarks}</div> : null}
                        </td>
                        <td className="px-2 py-1 text-center whitespace-nowrap">
                          <div className="flex items-center justify-center gap-1">
                            {onSelectHarpForCart &&
                            (row.inventoryStatus === "IN_STOCK" || row.inventoryStatus === "PREORDER_IN_TRANSIT") &&
                            row.sku ? (
                              <button
                                type="button"
                                onClick={() =>
                                  onSelectHarpForCart({
                                    sku: row.sku,
                                    ubc: row.ubc,
                                    model: row.model,
                                    color: row.color,
                                    serialNo: row.serialNo,
                                    sellingPriceHkd: row.sellingPriceHkd,
                                  })
                                }
                                className="border border-[#0a246a] bg-[#dbeafe] px-1.5 py-0.5 text-[10px] font-bold text-[#0a246a] hover:bg-white"
                              >
                                加入收銀單
                              </button>
                            ) : null}
                            <button
                              type="button"
                              onClick={() => openEditHarplistModal(row)}
                              className="border border-[#7f9db9] bg-white px-1.5 py-0.5 text-[10px] text-black hover:bg-[#e5e1d5]"
                            >
                              修改
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void deleteInvRow(row.id)}
                              className="border border-[#dc2626] bg-[#fff0f0] px-1.5 py-0.5 text-[10px] text-[#991b1b] hover:bg-white"
                            >
                              刪除
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </>
      ) : (
        <>
          {/* Harp Rental Filter Bar */}
          <div className="flex flex-wrap items-center gap-1.5 border-b border-[#aca899] bg-[#f4f4f2] p-2">
            {(
              [
                ["ALL", `全部 (${rentalCounts.ALL ?? 0})`],
                ["ON_RENTAL", `已租出 (${rentalCounts.ON_RENTAL ?? 0})`],
                ["CENTRE", `中心現琴 (${rentalCounts.CENTRE ?? 0})`],
                ["WAREHOUSE", `存倉 (${rentalCounts.WAREHOUSE ?? 0})`],
                ["WAITING_LIST", `輪候 (${rentalCounts.WAITING_LIST ?? 0})`],
                ["SOLD_SELLING", `已售/代售 (${rentalCounts.SOLD_SELLING ?? 0})`],
              ] as const
            ).map(([st, lbl]) => (
              <button
                key={st}
                type="button"
                onClick={() => setRentalStatus(st)}
                className={`border px-2.5 py-0.5 text-[11px] font-bold ${
                  rentalStatus === st
                    ? "border-[#0a246a] bg-[#316ac5] text-white"
                    : "border-[#7f9db9] bg-white text-black hover:bg-[#e5e1d5]"
                }`}
              >
                {lbl}
              </button>
            ))}

            <input
              type="search"
              value={rentalQuery}
              onChange={(e) => setRentalQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void loadRentals();
                }
              }}
              placeholder="搜尋 Model / S/N / 客戶 / 電話 / 備註"
              className={`${INPUT_CLS} ml-auto w-60`}
            />

            <button
              type="button"
              onClick={openNewRentalModal}
              className="border border-[#0a246a] bg-[#dbeafe] px-2.5 py-1 font-bold text-[#0a246a] hover:bg-white"
            >
              + 新增租琴/存琴紀錄
            </button>
          </div>

          <div className="min-h-0 flex-1 overflow-auto bg-white">
            <table className="w-full border-collapse text-[11px]">
              <thead className="sticky top-0 z-10 bg-[#ece9d8] text-black shadow-[0_1px_0_#808080]">
                <tr>
                  <th className="border-r border-[#aca899] px-2 py-1 text-left">位置 / 狀態</th>
                  <th className="border-r border-[#aca899] px-2 py-1 text-left">Model</th>
                  <th className="border-r border-[#aca899] px-2 py-1 text-left">Type</th>
                  <th className="border-r border-[#aca899] px-2 py-1 text-left">Number (S/N)</th>
                  <th className="border-r border-[#aca899] px-2 py-1 text-left">Colour</th>
                  <th className="border-r border-[#aca899] px-2 py-1 text-left">Customer</th>
                  <th className="border-r border-[#aca899] px-2 py-1 text-left">Contact</th>
                  <th className="border-r border-[#aca899] px-2 py-1 text-left">Due-date</th>
                  <th className="border-r border-[#aca899] px-2 py-1 text-left">Follow-up / Remark</th>
                  <th className="px-2 py-1 text-center">操作 / 調動</th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr>
                    <td colSpan={10} className="py-10 text-center text-[#555]">
                      載入已出租豎琴表中…
                    </td>
                  </tr>
                ) : rentalItems.length === 0 ? (
                  <tr>
                    <td colSpan={10} className="py-10 text-center text-[#555]">
                      找不到符合條件的租琴 / 存琴紀錄
                    </td>
                  </tr>
                ) : (
                  rentalItems.map((r, idx) => {
                    const meta = RENTAL_STATUS_META[r.locationStatus] ?? RENTAL_STATUS_META.ON_RENTAL;
                    const highlightYellow =
                      r.highlightFlag === "yellow" ||
                      (r.locationStatus === "ON_RENTAL" && inferRentalDueSoon(r.dueDate));
                    return (
                      <tr
                        key={r.id}
                        className={`border-b border-[#d4d0c8] ${idx % 2 ? "bg-[#f8fafc]" : "bg-white"}`}
                      >
                        <td className="border-r border-[#d4d0c8] px-2 py-1">
                          <span className={`inline-block border px-1.5 py-0.5 text-[10px] font-bold ${meta.badgeClass}`}>
                            {meta.label}
                          </span>
                        </td>
                        <td className="border-r border-[#d4d0c8] px-2 py-1 font-semibold">{r.model}</td>
                        <td className="border-r border-[#d4d0c8] px-2 py-1">{r.harpType}</td>
                        <td className="border-r border-[#d4d0c8] px-2 py-1 font-mono font-bold">
                          {r.serialNo || "-"}
                        </td>
                        <td className="border-r border-[#d4d0c8] px-2 py-1">{r.color || "-"}</td>
                        <td className="border-r border-[#d4d0c8] px-2 py-1">{r.customerName || "-"}</td>
                        <td className="border-r border-[#d4d0c8] px-2 py-1 font-mono">{r.contact || "-"}</td>
                        <td
                          className={`border-r border-[#d4d0c8] px-2 py-1 font-mono ${
                            highlightYellow ? "bg-[#ffff66] font-bold text-black" : ""
                          }`}
                        >
                          {r.dueDateText || r.dueDate || "-"}
                        </td>
                        <td
                          className={`border-r border-[#d4d0c8] px-2 py-1 whitespace-pre-wrap ${
                            highlightYellow ? "bg-[#ffff99]" : ""
                          }`}
                        >
                          {r.followUpRemark || "-"}
                        </td>
                        <td className="px-2 py-1 text-center whitespace-nowrap">
                          <div className="flex flex-wrap items-center justify-center gap-1">
                            {r.locationStatus !== "ON_RENTAL" ? (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void quickMoveRental(r, "ON_RENTAL")}
                                className="border border-[#1d4ed8] bg-[#eff6ff] px-1.5 py-0.5 text-[10px] text-[#1e40af] hover:bg-white"
                              >
                                租出
                              </button>
                            ) : null}
                            {r.locationStatus !== "CENTRE" ? (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void quickMoveRental(r, "CENTRE")}
                                className="border border-[#15803d] bg-[#f0fdf4] px-1.5 py-0.5 text-[10px] text-[#166534] hover:bg-white"
                              >
                                回中心
                              </button>
                            ) : null}
                            {r.locationStatus !== "WAREHOUSE" ? (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void quickMoveRental(r, "WAREHOUSE")}
                                className="border border-[#7c3aed] bg-[#f5f3ff] px-1.5 py-0.5 text-[10px] text-[#5b21b6] hover:bg-white"
                              >
                                回倉
                              </button>
                            ) : null}
                            <button
                              type="button"
                              onClick={() => openEditRentalModal(r)}
                              className="border border-[#7f9db9] bg-white px-1.5 py-0.5 text-[10px] hover:bg-[#e5e1d5]"
                            >
                              修改
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void deleteRentalRow(r.id)}
                              className="border border-[#dc2626] bg-[#fff0f0] px-1.5 py-0.5 text-[10px] text-[#991b1b] hover:bg-white"
                            >
                              刪除
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </>
      )}

      {/* Modal: Harplist Add / Edit */}
      {invModal ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-3"
          role="dialog"
          aria-modal="true"
          aria-label="豎琴清單編輯"
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!busy) void saveInventoryModal();
            }}
            className="w-[560px] max-w-full border-2 border-[#0a246a] bg-[#f0f0f0] text-[12px] text-black shadow-2xl"
          >
            <div className="bg-[#0a246a] px-3 py-1.5 font-bold text-white">
              {invModal.mode === "batch"
                ? "批量登記豎琴 S/N（新琴到貨 / 同型號多部 S/N）"
                : invModal.id
                  ? `修改豎琴紀錄 #${invModal.id}`
                  : "新增豎琴紀錄"}
            </div>
            <div className="max-h-[75vh] space-y-2.5 overflow-y-auto p-4">
              <label className="block">
                <span className="font-bold">
                  對應 POS 貨品編碼 (Product Code / SKU{invModal.mode === "batch" ? " *" : " 選填"})
                </span>
                <AutoSuggestInput
                  theme="legacy"
                  suggestKind="product"
                  valueField="sku"
                  suggestions={harpCatalog.map((p) => ({
                    value: p.barcode,
                    label: `${p.nameEn || p.nameZh}${p.colorName ? ` (${p.colorName})` : ""}`,
                    sublabel: p.ubc || undefined,
                  }))}
                  historyKey="harp_inv_sku"
                  value={invModal.sku}
                  onChange={(e) => {
                    const nextSku = e.target.value;
                    const hit = harpCatalog.find((p) => p.barcode.toLowerCase() === nextSku.trim().toLowerCase());
                    setInvModal((prev) =>
                      prev
                        ? {
                            ...prev,
                            sku: nextSku,
                            model: hit ? hit.nameEn || hit.nameZh : prev.model,
                            color: hit?.colorName || prev.color,
                            sellingPriceText:
                              hit && hit.sellPriceHkd > 0 ? String(hit.sellPriceHkd) : prev.sellingPriceText,
                          }
                        : prev,
                    );
                  }}
                  onValueSelect={(nextSku, item) => {
                    const hit = harpCatalog.find((p) => p.barcode.toLowerCase() === nextSku.trim().toLowerCase());
                    setInvModal((prev) =>
                      prev
                        ? {
                            ...prev,
                            sku: nextSku,
                            model: hit ? hit.nameEn || hit.nameZh : (item.fields?.nameEn || item.fields?.nameZh || prev.model),
                            color: hit?.colorName || prev.color,
                            sellingPriceText:
                              hit && hit.sellPriceHkd > 0
                                ? String(hit.sellPriceHkd)
                                : item.fields?.price && Number(item.fields.price) > 0
                                  ? item.fields.price
                                  : prev.sellingPriceText,
                          }
                        : prev,
                    );
                  }}
                  placeholder={invModal.mode === "batch" ? "輸入或選擇豎琴 SKU (必填)" : "輸入或選擇豎琴 SKU (選填)"}
                  className={`${INPUT_CLS} mt-1 w-full font-mono`}
                />
              </label>

              {invModal.mode === "batch" ? (
                <>
                  <label className="block">
                    <span className="font-bold">琴身序號 S/N（多部琴請以逗號或換行分隔，如 L12346, L12347）</span>
                    <textarea
                      name="batchSerials"
                      rows={4}
                      value={invModal.serialListText}
                      onChange={(e) =>
                        setInvModal((prev) => (prev ? { ...prev, serialListText: e.target.value } : prev))
                      }
                      placeholder={"L12346\nL12347"}
                      className={`${INPUT_CLS} mt-1 w-full font-mono`}
                    />
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="block">
                      狀態
                      <select
                        value={invModal.inventoryStatus}
                        onChange={(e) =>
                          setInvModal((prev) =>
                            prev ? { ...prev, inventoryStatus: e.target.value as HarpInventoryStatus } : prev,
                          )
                        }
                        className={`${INPUT_CLS} mt-1 w-full`}
                      >
                        <option value="IN_STOCK">現貨可售 (白底紅字)</option>
                        <option value="IN_TRANSIT_UNRESERVED">未到港無客訂 (綠底紅字)</option>
                        <option value="PREORDER_IN_TRANSIT">未到港已客訂 (綠底藍字)</option>
                      </select>
                    </label>
                    <label className="block">
                      存放位置
                      <input
                        type="text"
                        value={invModal.location}
                        onChange={(e) =>
                          setInvModal((prev) => (prev ? { ...prev, location: e.target.value } : prev))
                        }
                        className={`${INPUT_CLS} mt-1 w-full`}
                      />
                    </label>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="block">
                      PO 單號
                      <input
                        type="text"
                        value={invModal.poNo}
                        onChange={(e) =>
                          setInvModal((prev) => (prev ? { ...prev, poNo: e.target.value } : prev))
                        }
                        className={`${INPUT_CLS} mt-1 w-full`}
                      />
                    </label>
                    <label className="block">
                      備註
                      <input
                        type="text"
                        value={invModal.remarks}
                        onChange={(e) =>
                          setInvModal((prev) => (prev ? { ...prev, remarks: e.target.value } : prev))
                        }
                        className={`${INPUT_CLS} mt-1 w-full`}
                      />
                    </label>
                  </div>
                </>
              ) : (
                <>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="block">
                      Brand
                      <input
                        type="text"
                        value={invModal.brand}
                        onChange={(e) =>
                          setInvModal((prev) => (prev ? { ...prev, brand: e.target.value } : prev))
                        }
                        className={`${INPUT_CLS} mt-1 w-full`}
                      />
                    </label>
                    <label className="block">
                      Model *
                      <input
                        type="text"
                        value={invModal.model}
                        onChange={(e) =>
                          setInvModal((prev) => (prev ? { ...prev, model: e.target.value } : prev))
                        }
                        className={`${INPUT_CLS} mt-1 w-full`}
                      />
                    </label>
                    <label className="block">
                      S/N (Model No.)
                      <input
                        type="text"
                        value={invModal.serialNo}
                        onChange={(e) =>
                          setInvModal((prev) => (prev ? { ...prev, serialNo: e.target.value } : prev))
                        }
                        className={`${INPUT_CLS} mt-1 w-full font-mono`}
                      />
                    </label>
                    <label className="block">
                      Colour
                      <input
                        type="text"
                        value={invModal.color}
                        onChange={(e) =>
                          setInvModal((prev) => (prev ? { ...prev, color: e.target.value } : prev))
                        }
                        className={`${INPUT_CLS} mt-1 w-full`}
                      />
                    </label>
                    <label className="block">
                      狀態
                      <select
                        value={invModal.inventoryStatus}
                        onChange={(e) =>
                          setInvModal((prev) =>
                            prev ? { ...prev, inventoryStatus: e.target.value as HarpInventoryStatus } : prev,
                          )
                        }
                        className={`${INPUT_CLS} mt-1 w-full`}
                      >
                        <option value="IN_STOCK">現貨可售 (白底紅字)</option>
                        <option value="IN_TRANSIT_UNRESERVED">未到港無客訂 (綠底紅字)</option>
                        <option value="PREORDER_IN_TRANSIT">未到港已客訂 (綠底藍字)</option>
                        <option value="SOLD_PENDING_DELIVERY">已售待送 (橙字)</option>
                        <option value="COMPLETED">已完成 (黑字)</option>
                      </select>
                    </label>
                    <label className="block">
                      位置 (Location)
                      <input
                        type="text"
                        value={invModal.location}
                        onChange={(e) =>
                          setInvModal((prev) => (prev ? { ...prev, location: e.target.value } : prev))
                        }
                        className={`${INPUT_CLS} mt-1 w-full`}
                      />
                    </label>
                    <label className="block">
                      客戶名稱
                      <input
                        type="text"
                        value={invModal.customerName}
                        onChange={(e) =>
                          setInvModal((prev) => (prev ? { ...prev, customerName: e.target.value } : prev))
                        }
                        className={`${INPUT_CLS} mt-1 w-full`}
                      />
                    </label>
                    <label className="block">
                      電話
                      <input
                        type="text"
                        value={invModal.customerTel}
                        onChange={(e) =>
                          setInvModal((prev) => (prev ? { ...prev, customerTel: e.target.value } : prev))
                        }
                        className={`${INPUT_CLS} mt-1 w-full font-mono`}
                      />
                    </label>
                    <label className="block">
                      H.Invoice
                      <input
                        type="text"
                        value={invModal.hInvoiceNo}
                        onChange={(e) =>
                          setInvModal((prev) => (prev ? { ...prev, hInvoiceNo: e.target.value } : prev))
                        }
                        className={`${INPUT_CLS} mt-1 w-full font-mono`}
                      />
                    </label>
                    <label className="block">
                      PO No.
                      <input
                        type="text"
                        value={invModal.poNo}
                        onChange={(e) =>
                          setInvModal((prev) => (prev ? { ...prev, poNo: e.target.value } : prev))
                        }
                        className={`${INPUT_CLS} mt-1 w-full font-mono`}
                      />
                    </label>
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    <label className="block">
                      OV No.
                      <input
                        type="text"
                        value={invModal.ovNo}
                        onChange={(e) =>
                          setInvModal((prev) => (prev ? { ...prev, ovNo: e.target.value } : prev))
                        }
                        className={`${INPUT_CLS} mt-1 w-full font-mono`}
                      />
                    </label>
                    <label className="block">
                      D.Invoice
                      <input
                        type="text"
                        value={invModal.dInvoiceNo}
                        onChange={(e) =>
                          setInvModal((prev) => (prev ? { ...prev, dInvoiceNo: e.target.value } : prev))
                        }
                        className={`${INPUT_CLS} mt-1 w-full font-mono`}
                      />
                    </label>
                    <label className="block">
                      到貨日期 (Arrival)
                      <input
                        type="text"
                        value={invModal.arrivalTime}
                        onChange={(e) =>
                          setInvModal((prev) => (prev ? { ...prev, arrivalTime: e.target.value } : prev))
                        }
                        placeholder="例如：2026-12"
                        className={`${INPUT_CLS} mt-1 w-full font-mono`}
                      />
                    </label>
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    <label className="block">
                      老師 (Teacher)
                      <input
                        type="text"
                        value={invModal.teacherName}
                        onChange={(e) =>
                          setInvModal((prev) => (prev ? { ...prev, teacherName: e.target.value } : prev))
                        }
                        className={`${INPUT_CLS} mt-1 w-full`}
                      />
                    </label>
                    <label className="block">
                      船期 / 運輸狀態
                      <input
                        type="text"
                        value={invModal.shippingStatus}
                        onChange={(e) =>
                          setInvModal((prev) => (prev ? { ...prev, shippingStatus: e.target.value } : prev))
                        }
                        className={`${INPUT_CLS} mt-1 w-full`}
                      />
                    </label>
                    <label className="block">
                      售價 (HK$)
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        value={invModal.sellingPriceText}
                        onChange={(e) =>
                          setInvModal((prev) => (prev ? { ...prev, sellingPriceText: e.target.value } : prev))
                        }
                        className={`${INPUT_CLS} mt-1 w-full font-mono`}
                      />
                    </label>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="block">
                      送貨地址 (Delivery Address)
                      <input
                        type="text"
                        value={invModal.deliveryAddress}
                        onChange={(e) =>
                          setInvModal((prev) => (prev ? { ...prev, deliveryAddress: e.target.value } : prev))
                        }
                        className={`${INPUT_CLS} mt-1 w-full`}
                      />
                    </label>
                    <label className="block">
                      付款備註 (Payment Remark)
                      <input
                        type="text"
                        value={invModal.paymentRemark}
                        onChange={(e) =>
                          setInvModal((prev) => (prev ? { ...prev, paymentRemark: e.target.value } : prev))
                        }
                        className={`${INPUT_CLS} mt-1 w-full`}
                      />
                    </label>
                  </div>
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={invModal.isSecondhand}
                      onChange={(e) =>
                        setInvModal((prev) => (prev ? { ...prev, isSecondhand: e.target.checked } : prev))
                      }
                    />
                    二手琴 (Secondhand Harp)
                  </label>
                  <label className="block">
                    備註
                    <input
                      type="text"
                      value={invModal.remarks}
                      onChange={(e) =>
                        setInvModal((prev) => (prev ? { ...prev, remarks: e.target.value } : prev))
                      }
                      className={`${INPUT_CLS} mt-1 w-full`}
                    />
                  </label>
                </>
              )}
            </div>
            <div className="flex justify-end gap-2 border-t border-[#aca899] p-2.5">
              <button
                type="submit"
                disabled={busy}
                className="border border-[#0a246a] bg-[#316ac5] px-5 py-1 font-bold text-white hover:bg-[#2354a3] disabled:opacity-40"
              >
                儲存
              </button>
              <button type="button" onClick={() => setInvModal(null)} className={BTN_CLS}>
                取消
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {/* Modal: Harp Rental Add / Edit */}
      {rentalModal ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-3"
          role="dialog"
          aria-modal="true"
          aria-label="已出租豎琴編輯"
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!busy) void saveRentalModal();
            }}
            className="w-[520px] max-w-full border-2 border-[#0a246a] bg-[#f0f0f0] text-[12px] text-black shadow-2xl"
          >
            <div className="bg-[#0a246a] px-3 py-1.5 font-bold text-white">
              {rentalModal.id ? `修改租琴/存琴紀錄 #${rentalModal.id}` : "新增租琴 / 存琴紀錄"}
            </div>
            <div className="grid grid-cols-2 gap-2.5 p-4">
              <label className="block">
                位置 / 狀態
                <select
                  value={rentalModal.locationStatus}
                  onChange={(e) =>
                    setRentalModal((prev) =>
                      prev ? { ...prev, locationStatus: e.target.value as HarpRentalLocationStatus } : prev,
                    )
                  }
                  className={`${INPUT_CLS} mt-1 w-full`}
                >
                  <option value="ON_RENTAL">已租出 (On Rental)</option>
                  <option value="CENTRE">中心現琴 (Centre)</option>
                  <option value="WAREHOUSE">存倉 (Warehouse)</option>
                  <option value="WAITING_LIST">輪候名單 (Waiting List)</option>
                  <option value="SOLD_SELLING">已售 / 代售 (SOLD/Selling)</option>
                </select>
              </label>
              <label className="block">
                類型 (Type)
                <select
                  value={rentalModal.harpType}
                  onChange={(e) =>
                    setRentalModal((prev) => (prev ? { ...prev, harpType: e.target.value } : prev))
                  }
                  className={`${INPUT_CLS} mt-1 w-full`}
                >
                  <option value="Lever">Lever</option>
                  <option value="Pedal">Pedal</option>
                  <option value="Trolley">Trolley</option>
                </select>
              </label>
              <label className="block">
                Model *
                <input
                  type="text"
                  name="rentalModel"
                  value={rentalModal.model}
                  onChange={(e) =>
                    setRentalModal((prev) => (prev ? { ...prev, model: e.target.value } : prev))
                  }
                  placeholder="例如：Mia 34 / Prelude 40"
                  className={`${INPUT_CLS} mt-1 w-full`}
                />
              </label>
              <label className="block">
                S/N (Number)
                <input
                  type="text"
                  name="rentalSerialNo"
                  value={rentalModal.serialNo}
                  onChange={(e) =>
                    setRentalModal((prev) => (prev ? { ...prev, serialNo: e.target.value } : prev))
                  }
                  className={`${INPUT_CLS} mt-1 w-full font-mono`}
                />
              </label>
              <label className="block">
                Colour
                <input
                  type="text"
                  value={rentalModal.color}
                  onChange={(e) =>
                    setRentalModal((prev) => (prev ? { ...prev, color: e.target.value } : prev))
                  }
                  className={`${INPUT_CLS} mt-1 w-full`}
                />
              </label>
              <label className="block">
                Customer (或 Centre / Warehouse)
                <input
                  type="text"
                  name="rentalCustomer"
                  value={rentalModal.customerName}
                  onChange={(e) =>
                    setRentalModal((prev) => (prev ? { ...prev, customerName: e.target.value } : prev))
                  }
                  className={`${INPUT_CLS} mt-1 w-full`}
                />
              </label>
              <label className="block">
                Contact
                <input
                  type="text"
                  value={rentalModal.contact}
                  onChange={(e) =>
                    setRentalModal((prev) => (prev ? { ...prev, contact: e.target.value } : prev))
                  }
                  className={`${INPUT_CLS} mt-1 w-full font-mono`}
                />
              </label>
              <label className="block">
                Due-date 顯示文字 / 日期
                <input
                  type="text"
                  value={rentalModal.dueDateText}
                  onChange={(e) =>
                    setRentalModal((prev) => (prev ? { ...prev, dueDateText: e.target.value } : prev))
                  }
                  placeholder="例如：22/1/2027"
                  className={`${INPUT_CLS} mt-1 w-full font-mono`}
                />
              </label>
              <label className="block">
                到期日 (ISO Date)
                <input
                  type="date"
                  value={rentalModal.dueDate}
                  onChange={(e) =>
                    setRentalModal((prev) => (prev ? { ...prev, dueDate: e.target.value } : prev))
                  }
                  className={`${INPUT_CLS} mt-1 w-full font-mono`}
                />
              </label>
              <label className="block">
                貨品編碼 (SKU)
                <AutoSuggestInput
                  theme="legacy"
                  suggestKind="product"
                  valueField="sku"
                  suggestions={harpCatalog.map((p) => ({
                    value: p.barcode,
                    label: `${p.nameEn || p.nameZh}${p.colorName ? ` (${p.colorName})` : ""}`,
                    sublabel: p.ubc || undefined,
                  }))}
                  historyKey="harp_rental_sku"
                  value={rentalModal.sku}
                  onChange={(e) =>
                    setRentalModal((prev) => (prev ? { ...prev, sku: e.target.value } : prev))
                  }
                  onValueSelect={(nextSku, item) => {
                    const hit = harpCatalog.find((p) => p.barcode.toLowerCase() === nextSku.trim().toLowerCase());
                    setRentalModal((prev) =>
                      prev
                        ? {
                            ...prev,
                            sku: nextSku,
                            model: prev.model || (hit ? hit.nameEn || hit.nameZh : (item.fields?.nameEn || item.fields?.nameZh || "")),
                            color: prev.color || hit?.colorName || "",
                            buyoutPriceText:
                              prev.buyoutPriceText ||
                              (hit && hit.sellPriceHkd > 0 ? String(hit.sellPriceHkd) : ""),
                          }
                        : prev,
                    );
                  }}
                  className={`${INPUT_CLS} mt-1 w-full font-mono`}
                />
              </label>
              <label className="block">
                月租 (Monthly Rent HK$)
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={rentalModal.monthlyRentText}
                  onChange={(e) =>
                    setRentalModal((prev) => (prev ? { ...prev, monthlyRentText: e.target.value } : prev))
                  }
                  className={`${INPUT_CLS} mt-1 w-full font-mono`}
                />
              </label>
              <label className="block">
                買斷價 (Buyout HK$)
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={rentalModal.buyoutPriceText}
                  onChange={(e) =>
                    setRentalModal((prev) => (prev ? { ...prev, buyoutPriceText: e.target.value } : prev))
                  }
                  className={`${INPUT_CLS} mt-1 w-full font-mono`}
                />
              </label>
              <label className="col-span-2 block">
                Follow-up / Remark
                <textarea
                  rows={2}
                  value={rentalModal.followUpRemark}
                  onChange={(e) =>
                    setRentalModal((prev) => (prev ? { ...prev, followUpRemark: e.target.value } : prev))
                  }
                  className={`${INPUT_CLS} mt-1 w-full`}
                />
              </label>
              <label className="col-span-2 flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={rentalModal.highlightFlag === "yellow"}
                  onChange={(e) =>
                    setRentalModal((prev) =>
                      prev ? { ...prev, highlightFlag: e.target.checked ? "yellow" : "" } : prev,
                    )
                  }
                />
                黃色標示提醒（需跟進 / 快到期）
              </label>
            </div>
            <div className="flex justify-end gap-2 border-t border-[#aca899] p-2.5">
              <button
                type="submit"
                disabled={busy}
                className="border border-[#0a246a] bg-[#316ac5] px-5 py-1 font-bold text-white hover:bg-[#2354a3] disabled:opacity-40"
              >
                儲存
              </button>
              <button type="button" onClick={() => setRentalModal(null)} className={BTN_CLS}>
                取消
              </button>
            </div>
          </form>
        </div>
      ) : null}
    </div>
  );

  if (embedded) {
    return <div className="h-[calc(100vh-110px)] min-h-[580px]">{content}</div>;
  }

  return (
    <div
      className="absolute inset-0 z-30 bg-black/15 p-3"
      role="dialog"
      aria-modal="true"
      aria-label="豎琴管理"
    >
      {content}
    </div>
  );
}
