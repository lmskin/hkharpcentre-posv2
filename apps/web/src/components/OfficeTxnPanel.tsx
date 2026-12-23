"use client";

import { useEffect, useMemo, useState } from "react";
import { formatHkd } from "@hkharp/domain/money";
import { AutoSuggestInput } from "@/components/AutoSuggestInput";
import { LegacyIcon } from "@/components/LegacyIcons";
import { getMinFtForMenu, LEGACY_BBG_TABS } from "@/components/PosClassicClient";
import type { PosMenuGroup, PosProduct } from "@/components/PosRegisterClient";

export type OfficeDocType =
  | "GOODS_RECEIPT"
  | "PURCHASE_RETURN"
  | "SALES_RETURN"
  | "STOCK_TRANSFER_OUT"
  | "STOCK_TRANSFER_IN"
  | "WRITE_OFF"
  | "STOCK_ADJUSTMENT"
  | "PETTY_PAYOUT";

interface OfficeLine {
  sku: string;
  ubc?: string;
  nameZh: string;
  nameEn: string;
  sizeName?: string;
  colorName?: string;
  categoryC1: number;
  quantity: number;
  unitPriceHkd: number;
  adjustmentDirection: 1 | -1;
  serialNumbers?: string[];
  showSerialInputs?: boolean;
}

interface SupplierItem {
  id: number;
  legacyId: string;
  nameZh: string;
  nameEn: string;
}

const TYPES: Array<{ id: OfficeDocType; label: string; reference: string }> = [
  { id: "GOODS_RECEIPT", label: "到貨", reference: "供應商 / 來貨單號" },
  { id: "PURCHASE_RETURN", label: "退貨確認", reference: "供應商 / 退貨單號" },
  { id: "SALES_RETURN", label: "退貨", reference: "原銷售單號" },
  { id: "STOCK_TRANSFER_OUT", label: "轉出", reference: "目的地 / 轉倉單號" },
  { id: "STOCK_TRANSFER_IN", label: "轉入", reference: "來源分店 / 轉倉單號" },
  { id: "WRITE_OFF", label: "報銷", reference: "報銷原因 / 批核編號" },
  { id: "STOCK_ADJUSTMENT", label: "調整", reference: "調整原因 / 批核編號" },
  { id: "PETTY_PAYOUT", label: "Petty Cash", reference: "備註" },
];

const input = "border border-[#7f9db9] bg-white px-2 py-1 text-[12px] text-black";
const button =
  "border border-[#7f9db9] bg-[#f0f0f0] px-4 py-1 text-[12px] text-black hover:bg-[#e5e1d5] disabled:cursor-not-allowed disabled:opacity-40";
const panelBtn =
  "w-full border border-[#aca899] bg-[#f0f0f0] px-2 py-1.5 text-left text-[12px] text-black hover:bg-[#e5e1d5] active:bg-[#d4d0c8]";

export function OfficeTxnPanel({
  initialType,
  products,
  menus = [],
  staffLabel = "5002 Morris",
  onSearch,
  onClose,
}: {
  initialType: OfficeDocType;
  products: PosProduct[];
  menus?: PosMenuGroup[];
  staffLabel?: string;
  onSearch: (query: string) => Promise<void>;
  onClose: () => void;
}) {
  const [docType, setDocType] = useState<OfficeDocType>(initialType);
  const [suppliers, setSuppliers] = useState<SupplierItem[]>([]);
  const [selectedSupplier, setSelectedSupplier] = useState("");
  const [currentShopId, setCurrentShopId] = useState<number | null>(null);
  const [activeShops, setActiveShops] = useState<Array<{ id: number; legacySn: number; code: string; nameZh: string; nameEn: string }>>([]);
  const [effectivePerms, setEffectivePerms] = useState<Record<string, boolean> | null>(null);
  const [lookupPresets, setLookupPresets] = useState<{
    returnReasons: string[];
    disposalReasons: string[];
    adjustmentReasons: string[];
  }>({
    returnReasons: [],
    disposalReasons: [],
    adjustmentReasons: [],
  });
  const [txnDate, setTxnDate] = useState(() =>
    new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Hong_Kong" }).format(new Date()),
  );
  const [transferShop, setTransferShop] = useState("Warehouse(0)");
  const [reference, setReference] = useState("");
  const [notes, setNotes] = useState("");
  const [query, setQuery] = useState("");
  const [lines, setLines] = useState<OfficeLine[]>([]);
  const [manual, setManual] = useState({ sku: "", name: "", quantity: "1", price: "0" });
  const [pettyAmount, setPettyAmount] = useState("");
  const [pettyNotes, setPettyNotes] = useState("");
  const [pettyTender, setPettyTender] = useState<"CASH" | "CHEQUE">("CASH");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [completedNo, setCompletedNo] = useState("");

  // Legacy 報銷 (WRITE_OFF) & 到貨 (GOODS_RECEIPT) quick-pick & keypad state
  const retailMenus = useMemo(() => menus.filter((m) => m.code !== "BBG_92"), [menus]);
  const [activeMenuId, setActiveMenuId] = useState<number | null>(() => retailMenus[0]?.id ?? null);
  const [activeFt, setActiveFt] = useState<number>(() => getMinFtForMenu(retailMenus[0]));
  const [selectedLineIdx, setSelectedLineIdx] = useState<number | null>(null);
  const [entryBuffer, setEntryBuffer] = useState("");
  const [pendingQty, setPendingQty] = useState(1);

  const type = TYPES.find((item) => item.id === docType)!;

  useEffect(() => {
    fetch("/api/suppliers?limit=100")
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { suppliers?: SupplierItem[] } | null) => {
        if (Array.isArray(data?.suppliers)) setSuppliers(data.suppliers);
      })
      .catch(() => {});
    fetch("/api/runtime-config")
      .then((r) => (r.ok ? r.json() : null))
      .then(
        (
          d: {
            storeContext?: {
              shopId?: number;
              shops?: Array<{ id: number; legacySn: number; code: string; nameZh: string; nameEn: string }>;
            };
            effectivePermissions?: Record<string, boolean>;
            lookupPresets?: {
              returnReasons?: string[];
              disposalReasons?: string[];
              adjustmentReasons?: string[];
            };
          } | null,
        ) => {
          const curId = typeof d?.storeContext?.shopId === "number" ? d.storeContext.shopId : null;
          setCurrentShopId(curId);
          if (Array.isArray(d?.storeContext?.shops) && d.storeContext.shops.length > 0) {
            setActiveShops(d.storeContext.shops);
            const others = curId !== null ? d.storeContext.shops.filter((s) => s.id !== curId) : d.storeContext.shops;
            const firstTarget = others[0] ?? d.storeContext.shops[0];
            if (firstTarget) {
              setTransferShop(`${firstTarget.nameEn || firstTarget.nameZh}(${firstTarget.legacySn})`);
            }
          }
          if (d?.effectivePermissions) setEffectivePerms(d.effectivePermissions);
          if (d?.lookupPresets) {
            setLookupPresets({
              returnReasons: d.lookupPresets.returnReasons ?? [],
              disposalReasons: d.lookupPresets.disposalReasons ?? [],
              adjustmentReasons: d.lookupPresets.adjustmentReasons ?? [],
            });
          }
        },
      )
      .catch(() => {});
  }, []);

  const visibleTypes = useMemo(() => {
    if (!effectivePerms) return TYPES;
    const permKeyMap: Record<OfficeDocType, string> = {
      GOODS_RECEIPT: "TXN_GOODS_RECEIPT",
      PURCHASE_RETURN: "TXN_PURCHASE_RETURN",
      SALES_RETURN: "TXN_SALES_RETURN",
      STOCK_TRANSFER_OUT: "TXN_STOCK_TRANSFER",
      STOCK_TRANSFER_IN: "TXN_STOCK_TRANSFER",
      WRITE_OFF: "TXN_WRITE_OFF",
      STOCK_ADJUSTMENT: "TXN_STOCK_ADJUSTMENT",
      PETTY_PAYOUT: "TXN_PETTY_PAYOUT",
    };
    const filtered = TYPES.filter((t) => effectivePerms[permKeyMap[t.id]] !== false);
    return filtered.length > 0 ? filtered : TYPES;
  }, [effectivePerms]);

  const reasonChips = useMemo(() => {
    if (docType === "SALES_RETURN" || docType === "PURCHASE_RETURN") return lookupPresets.returnReasons;
    if (docType === "WRITE_OFF") return lookupPresets.disposalReasons;
    if (docType === "STOCK_ADJUSTMENT") return lookupPresets.adjustmentReasons;
    return [] as string[];
  }, [docType, lookupPresets]);

  useEffect(() => {
    if (retailMenus.length > 0 && activeMenuId === null) {
      setActiveMenuId(retailMenus[0]!.id);
      setActiveFt(getMinFtForMenu(retailMenus[0]));
    }
  }, [retailMenus, activeMenuId]);

  const activeQuickMenu = useMemo(
    () => retailMenus.find((x) => x.id === activeMenuId) ?? retailMenus[0] ?? null,
    [retailMenus, activeMenuId],
  );

  const quickPickTabEntries = useMemo(() => {
    if (!activeQuickMenu) return [] as Array<{ ft: number; label: string }>;
    const tabDef = LEGACY_BBG_TABS[activeQuickMenu.code] ?? {};
    const presentFts = Array.from(new Set(activeQuickMenu.buttons.map((b) => b.ft ?? 0))).sort((a, b) => a - b);
    const metaTabs = activeQuickMenu.tabs ?? [];
    if (metaTabs.length > 0 && presentFts.length > 0) {
      return metaTabs
        .filter((t) => presentFts.includes(t.ft))
        .map((t) => ({ ft: t.ft, label: t.labelZh || t.labelEn || `頁 ${t.ft + 1}` }));
    }
    return presentFts.map((ft) => ({ ft, label: tabDef[ft] ?? `頁 ${ft + 1}` }));
  }, [activeQuickMenu]);

  const quickPickSlots = useMemo(() => {
    const tabButtons = activeQuickMenu
      ? activeQuickMenu.buttons.filter((b) => (b.ft ?? 0) === activeFt)
      : products.slice(0, 25);
    const hasBli = tabButtons.some((b) => typeof b.bli === "number" && b.bli > 0);
    const maxBli = hasBli ? Math.max(...tabButtons.map((b) => b.bli ?? 0), 25) : Math.max(tabButtons.length, 25);
    const slotCount = Math.ceil(maxBli / 5) * 5;
    return Array.from({ length: slotCount }, (_, idx) => {
      const slot = idx + 1;
      const item = hasBli ? (tabButtons.find((b) => b.bli === slot) ?? null) : (tabButtons[idx] ?? null);
      return { slot, item };
    });
  }, [activeQuickMenu, activeFt, products]);

  function selectQuickPickMenu(menu: PosMenuGroup) {
    setActiveMenuId(menu.id);
    setActiveFt(getMinFtForMenu(menu));
  }

  function addProduct(product: PosProduct, qtyOverride?: number) {
    const usesLegacySplit = docType === "WRITE_OFF" || docType === "GOODS_RECEIPT";
    const addQty = Math.max(0.0001, qtyOverride ?? (usesLegacySplit ? pendingQty : 1));
    setCompletedNo("");
    setMessage("");
    const displaySize =
      product.sizeName && product.sizeName !== "-"
        ? product.sizeName
        : product.buttonLabelZh && product.buttonLabelZh !== product.nameZh
          ? product.buttonLabelZh
          : "";
    setLines((current) => {
      const existingIdx = current.findIndex((line) => line.sku === product.sku);
      if (existingIdx >= 0) {
        setSelectedLineIdx(existingIdx);
        return current.map((line, i) =>
          i === existingIdx ? { ...line, quantity: Number((line.quantity + addQty).toFixed(4)) } : line,
        );
      }
      const nextIdx = current.length;
      setSelectedLineIdx(nextIdx);
      return [
        ...current,
        {
          sku: product.sku,
          ubc: product.ubc || product.sku,
          nameZh: product.nameZh || product.nameEn || product.sku,
          nameEn: product.nameEn || product.nameZh || "",
          sizeName: displaySize,
          colorName: product.colorName ?? "",
          categoryC1: product.categoryC1,
          quantity: addQty,
          unitPriceHkd: product.unitPriceHkd,
          adjustmentDirection: 1,
        },
      ];
    });
    if (usesLegacySplit) {
      setPendingQty(1);
      setEntryBuffer("");
    }
  }

  function addManual() {
    if (!manual.sku.trim() || !manual.name.trim() || Number(manual.quantity) <= 0 || Number(manual.price) < 0) return;
    setCompletedNo("");
    setLines((current) => [
      ...current,
      {
        sku: manual.sku.trim(),
        nameZh: manual.name.trim(),
        nameEn: manual.name.trim(),
        categoryC1: 0,
        quantity: Number(manual.quantity),
        unitPriceHkd: Number(manual.price),
        adjustmentDirection: 1,
      },
    ]);
    setManual({ sku: "", name: "", quantity: "1", price: "0" });
  }

  function updateLine(index: number, patch: Partial<OfficeLine>) {
    setCompletedNo("");
    setLines((current) => current.map((line, i) => (i === index ? { ...line, ...patch } : line)));
  }

  function removeLineAt(index: number) {
    setCompletedNo("");
    setLines((current) => current.filter((_, i) => i !== index));
    setSelectedLineIdx((prev) => {
      if (prev === null) return null;
      if (prev === index) return null;
      return prev > index ? prev - 1 : prev;
    });
  }

  function normalizeOfficeCode(raw: string): string {
    return raw
      .replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
      .replace(/\u3000/g, " ")
      .trim();
  }

  async function resolveWriteOffProduct(rawCode: string): Promise<PosProduct | null> {
    const code = normalizeOfficeCode(rawCode);
    if (!code) return null;
    const lower = code.toLowerCase();
    const menuButtons = retailMenus.flatMap((m) => m.buttons);
    let hit =
      products.find((p) => p.sku.toLowerCase() === lower || Boolean(p.ubc && p.ubc.toLowerCase() === lower)) ??
      menuButtons.find((p) => p.sku.toLowerCase() === lower || Boolean(p.ubc && p.ubc.toLowerCase() === lower));
    if (!hit) {
      try {
        const exactRes = await fetch(`/api/products?exactCode=${encodeURIComponent(code)}&active=active`);
        if (exactRes.ok) {
          const exactData = (await exactRes.json()) as { item: PosProduct | null };
          if (exactData.item) hit = exactData.item;
        }
      } catch {
        // fallback below
      }
    }
    if (!hit) {
      try {
        const res = await fetch(`/api/products?q=${encodeURIComponent(code)}&active=active&page=1&pageSize=60`);
        if (res.ok) {
          const data = (await res.json()) as { items: PosProduct[] };
          hit = data.items.find(
            (p) => p.sku.toLowerCase() === lower || Boolean(p.ubc && p.ubc.toLowerCase() === lower),
          );
        }
      } catch {
        // ignore network error
      }
    }
    return hit ?? null;
  }

  async function commitWriteOffBarcode(raw?: string) {
    const code = normalizeOfficeCode(raw ?? entryBuffer);
    if (!code) return;
    setEntryBuffer("");
    const hit = await resolveWriteOffProduct(code);
    if (!hit) {
      setMessage(`找不到條碼／貨品：${code}`);
      return;
    }
    addProduct(hit);
  }

  async function commitOfficeSearch(raw?: string) {
    const code = normalizeOfficeCode(raw ?? query);
    if (!code) {
      void onSearch("");
      return;
    }
    const exact = await resolveWriteOffProduct(code);
    if (exact) {
      addProduct(exact);
      return;
    }
    try {
      const res = await fetch(`/api/products?q=${encodeURIComponent(code)}&active=active&page=1&pageSize=60`);
      if (res.ok) {
        const data = (await res.json()) as { items: PosProduct[]; total?: number };
        if (data.items.length === 1) {
          addProduct(data.items[0]!);
          return;
        }
        if (data.items.length === 0) {
          setMessage(`找不到條碼／貨品：${code}`);
        }
      }
    } catch {
      // ignore offline
    }
    void onSearch(code);
  }

  function applyWriteOffQty() {
    const n = Math.max(1, parseInt(entryBuffer || "1", 10) || 1);
    if (selectedLineIdx !== null && lines[selectedLineIdx]) {
      updateLine(selectedLineIdx, { quantity: n });
      setMessage(`已更新 ${lines[selectedLineIdx]!.sku} 數量為 ${n}`);
    } else {
      setPendingQty(n);
      setMessage(`${type.label}數量設定為 ${n}（點選下一貨品）`);
    }
    setEntryBuffer("");
  }

  function overrideWriteOffPrice() {
    if (selectedLineIdx === null || !lines[selectedLineIdx]) {
      setMessage(`請先點選要改價的${type.label}項目`);
      return;
    }
    const raw = entryBuffer.trim();
    if (!raw) {
      setMessage("請先在數字鍵盤輸入單價後再按「改價」");
      return;
    }
    const nextPrice = Number(raw);
    if (!Number.isFinite(nextPrice) || nextPrice < 0) {
      setMessage(`請輸入有效的${type.label}單價`);
      return;
    }
    updateLine(selectedLineIdx, { unitPriceHkd: Number(nextPrice.toFixed(2)) });
    setEntryBuffer("");
    setMessage(`已更新 ${lines[selectedLineIdx]!.sku} 單價為 ${formatHkd(nextPrice)}`);
  }

  function resetDraftForNew() {
    setLines([]);
    setSelectedLineIdx(null);
    setReference("");
    setNotes("");
    setPettyAmount("");
    setPettyNotes("");
    setPettyTender("CASH");
    setEntryBuffer("");
    setPendingQty(1);
    setCompletedNo("");
    setMessage("");
  }

  const isPettyPayout = docType === "PETTY_PAYOUT";
  const isWriteOff = docType === "WRITE_OFF";
  const isGoodsReceipt = docType === "GOODS_RECEIPT";
  const usesLegacySplitLayout = isWriteOff || isGoodsReceipt;
  const pettyAmountNum = Number(pettyAmount);
  const total = isPettyPayout
    ? Number.isFinite(pettyAmountNum) && pettyAmountNum > 0
      ? pettyAmountNum
      : 0
    : lines.reduce((sum, line) => sum + line.quantity * line.unitPriceHkd, 0);
  const valid = isPettyPayout
    ? Number.isFinite(pettyAmountNum) && pettyAmountNum > 0
    : lines.length > 0 && lines.every((line) => line.sku && line.nameZh && line.quantity > 0 && line.unitPriceHkd >= 0);

  async function submit() {
    if (!valid || completedNo) return;
    setBusy(true);
    setMessage("");
    try {
      const supplierLegacyId =
        docType === "GOODS_RECEIPT" || docType === "PURCHASE_RETURN" ? selectedSupplier || undefined : undefined;
      const transferRef =
        docType === "STOCK_TRANSFER_OUT" || docType === "STOCK_TRANSFER_IN"
          ? [transferShop, reference].filter(Boolean).join(" · ")
          : isPettyPayout || isWriteOff
            ? ""
            : reference;
      const payloadLines = (
        isPettyPayout
          ? [
              {
                sku: "HCPO001",
                nameZh: "Petty Cash",
                nameEn: "Petty Cash",
                categoryC1: 0,
                quantity: 1,
                unitPriceHkd: Number(pettyAmountNum.toFixed(2)),
                adjustmentDirection: 1 as const,
              },
            ]
          : lines
      ).map((l) => ({
        sku: l.sku,
        nameZh: l.nameZh,
        nameEn: l.nameEn,
        categoryC1: l.categoryC1,
        quantity: l.quantity,
        unitPriceHkd: l.unitPriceHkd,
        adjustmentDirection: l.adjustmentDirection,
        serialNumbers:
          docType === "GOODS_RECEIPT"
            ? (l.serialNumbers ?? []).map((s) => s.trim()).filter(Boolean)
            : undefined,
      }));
      const res = await fetch("/api/office-txn", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          clientIdempotencyKey: `office-${crypto.randomUUID()}`,
          docType,
          businessDateOverride: txnDate || undefined,
          supplierLegacyId,
          reference: transferRef,
          notes: isPettyPayout ? pettyNotes : notes,
          tenderCode: isPettyPayout ? pettyTender : "CASH",
          lines: payloadLines,
        }),
      });
      const data = (await res.json()) as { invoiceNo?: string; error?: string };
      if (!res.ok) throw new Error(data.error ?? "其他交易儲存失敗");
      setCompletedNo(data.invoiceNo ?? "");
      setMessage(`單據 ${data.invoiceNo} 已完成並落庫`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "其他交易儲存失敗");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="absolute inset-0 z-20 bg-black/10 p-2"
      role="dialog"
      aria-modal="true"
      aria-label="其他交易"
      onKeyDown={(e) => {
        if (e.key === "Escape") e.preventDefault();
        if (e.key === "F1") {
          e.preventDefault();
          onClose();
        }
        if (e.key === "F12") {
          e.preventDefault();
          void submit();
        }
      }}
    >
      <div className="flex h-full flex-col border border-[#808080] bg-[#f0f0f0] shadow-[4px_4px_8px_rgba(0,0,0,0.4)]">
        <div className="border-b border-[#d4d0c8] px-2 py-1 text-[12px] font-bold text-black">
          其他交易 - {type.label}
        </div>
        <div className="flex border-b border-[#aca899]">
          {visibleTypes.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setDocType(item.id);
                setCompletedNo("");
                setMessage("");
              }}
              className={`border-r border-[#aca899] px-5 py-1 text-[12px] ${
                docType === item.id ? "bg-white font-bold text-black" : "bg-[#f0f0f0] text-black hover:bg-[#e5e1d5]"
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        {usesLegacySplitLayout ? (
          <div className="flex min-h-0 flex-1 overflow-hidden">
            {/* Left column: Legacy green 報銷/到貨 banner, sage header info, item grid, totals & bottom buttons */}
            <div className="flex min-w-0 flex-1 flex-col bg-[#f0f0f0]">
              {/* Top Barcode + Green Banner + Product Search */}
              <div className="flex items-center gap-1.5 border-b border-[#aca899] bg-[#f0f0f0] p-1 text-[12px] text-black">
                <AutoSuggestInput
                  theme="legacy"
                  type="text"
                  aria-label={`${type.label}條碼`}
                  suggestKind="product"
                  minChars={2}
                  historyKey={isGoodsReceipt ? "office_goods_receipt_bc" : "office_writeoff_bc"}
                  value={entryBuffer}
                  onChange={(e) => setEntryBuffer(e.target.value)}
                  onValueSelect={(val) => {
                    void commitWriteOffBarcode(val);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      void commitWriteOffBarcode();
                    }
                  }}
                  placeholder="條碼"
                  className="w-28 border border-[#7f9db9] bg-white px-1.5 py-1 text-[12px]"
                />
                <div
                  data-testid={isGoodsReceipt ? "goods-receipt-legacy-banner" : "writeoff-legacy-banner"}
                  className="flex flex-1 items-center justify-center border border-[#14532d] bg-[#1e6b34] py-1 text-[15px] font-bold tracking-[0.2em] text-white shadow-inner"
                >
                  {type.label}
                </div>
                <input
                  type="search"
                  name="officeProductSearch"
                  autoComplete="on"
                  value={query}
                  onChange={(event) => {
                    setQuery(event.target.value);
                    void onSearch(event.target.value);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      void commitOfficeSearch();
                    }
                  }}
                  placeholder="搜尋條碼 / 貨品"
                  className="w-44 border border-[#7f9db9] bg-white px-2 py-1 text-[12px] text-black"
                />
              </div>

              {/* Legacy Sage-Green Header Info Panel */}
              <div className="grid grid-cols-12 gap-2 border-b border-[#7fa07f] bg-[#c8dfc8] px-2.5 py-1.5 text-[12px] text-[#003399]">
                <div className="col-span-5 space-y-0.5 border-r border-[#93b393] pr-2">
                  <div className="flex items-center justify-between">
                    <span>單號：</span>
                    <span className="font-mono font-bold text-black">{completedNo || "(新單)"}</span>
                  </div>
                  <label className="flex items-center justify-between gap-2">
                    <span>日期：</span>
                    <input
                      type="date"
                      aria-label="單據日期"
                      value={txnDate}
                      onChange={(e) => setTxnDate(e.target.value)}
                      className="border border-[#7fa07f] bg-[#d8ecd8] px-1 py-0 text-[11px] font-mono text-[#003399]"
                    />
                  </label>
                  <div className="flex items-center justify-between">
                    <span>職員：</span>
                    <span className="font-bold">{staffLabel}</span>
                  </div>
                  <div className="flex items-center justify-between pt-0.5">
                    <span>總數：</span>
                    <span className="font-mono text-[16px] font-bold text-[#003399]">{total.toFixed(1)}</span>
                  </div>
                </div>
                <div className="col-span-7 flex flex-col justify-between gap-1">
                  {isGoodsReceipt ? (
                    <>
                      <div className="grid grid-cols-2 gap-1.5">
                        <label className="flex items-center gap-1">
                          <span className="shrink-0">供應商：</span>
                          <select
                            aria-label="供應商"
                            value={selectedSupplier}
                            onChange={(e) => {
                              const val = e.target.value;
                              setSelectedSupplier(val);
                              const sup = suppliers.find((s) => s.legacyId === val);
                              if (sup) setReference(`${sup.legacyId} - ${sup.nameZh || sup.nameEn}`);
                            }}
                            className="min-w-0 flex-1 border border-[#7fa07f] bg-white px-1 py-0.5 text-[11px] text-black"
                          >
                            <option value="">-- 供應商 ({suppliers.length}) --</option>
                            {suppliers.map((s) => (
                              <option key={s.id} value={s.legacyId}>
                                {s.legacyId} - {s.nameZh || s.nameEn}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="flex items-center gap-1">
                          <span className="shrink-0">來貨單：</span>
                          <AutoSuggestInput
                            theme="legacy"
                            name="officeReference"
                            autoComplete="on"
                            suggestKind="supplier"
                            historyKey="office_ref_GOODS_RECEIPT"
                            value={reference}
                            onChange={(event) => {
                              setCompletedNo("");
                              setReference(event.target.value);
                            }}
                            placeholder="供應商 / 來貨單號"
                            className="min-w-0 flex-1 border border-[#7fa07f] bg-white px-1.5 py-0.5 text-[11px] text-black"
                          />
                        </label>
                      </div>
                      <label className="flex items-center gap-2">
                        <span className="shrink-0">附註：</span>
                        <AutoSuggestInput
                          theme="legacy"
                          name="officeNotes"
                          autoComplete="on"
                          suggestions={["門市即時點收", "供應商直送", "已核對裝箱單", "經理批核"]}
                          historyKey="office_notes_goods_receipt"
                          value={notes}
                          onChange={(event) => {
                            setCompletedNo("");
                            setNotes(event.target.value);
                          }}
                          placeholder="輸入到貨備註（如：供應商直送、裝箱單號）"
                          className="w-full border border-[#7fa07f] bg-white px-2 py-0.5 text-[12px] text-black"
                        />
                      </label>
                    </>
                  ) : (
                    <>
                      <label className="flex items-center gap-2">
                        <span className="shrink-0">附註：</span>
                        <AutoSuggestInput
                          theme="legacy"
                          name="officeNotes"
                          autoComplete="on"
                          suggestions={reasonChips.length > 0 ? reasonChips : ["破損報銷", "斷弦更換", "陳列老化", "過期/失竊", "經理批核"]}
                          historyKey="office_notes_writeoff"
                          value={notes}
                          onChange={(event) => {
                            setCompletedNo("");
                            setNotes(event.target.value);
                          }}
                          placeholder="輸入報銷原因（如：斷弦、破損）"
                          className="w-full border border-[#7fa07f] bg-white px-2 py-1 text-[12px] text-black"
                        />
                      </label>
                      {reasonChips.length > 0 ? (
                        <div className="flex flex-wrap items-center gap-1">
                          {reasonChips.map((chip) => (
                            <button
                              key={chip}
                              type="button"
                              onClick={() => {
                                setCompletedNo("");
                                setNotes(chip);
                                setReference(chip);
                              }}
                              className={`border px-1.5 py-0.5 text-[10px] ${
                                notes === chip
                                  ? "border-[#14532d] bg-[#ffe6a0] font-bold text-[#14532d]"
                                  : "border-[#7fa07f] bg-white text-[#14532d] hover:bg-[#eef8ee]"
                              }`}
                            >
                              {chip}
                            </button>
                          ))}
                        </div>
                      ) : null}
                    </>
                  )}
                  <div className="flex items-center justify-between text-[11px] text-[#14532d]">
                    <span>請從右方琴弦分類／八度按鈕直接點選，或掃描條碼加入{type.label}項目</span>
                    <span className="font-mono font-bold">項目：{lines.length}</span>
                  </div>
                </div>
              </div>

              {/* Legacy Item Grid */}
              <div className="min-h-0 flex-1 overflow-auto bg-[#fffff8]">
                <table className="w-full border-collapse text-[12px]">
                  <thead className="sticky top-0 z-10 bg-[#ece9d8] text-left text-black shadow-[0_1px_0_#aca899]">
                    <tr>
                      <th className="border-r border-[#c8c8c8] px-2 py-1 font-normal">條碼</th>
                      <th className="border-r border-[#c8c8c8] px-2 py-1 font-normal">項目</th>
                      <th className="border-r border-[#c8c8c8] px-2 py-1 text-right font-normal">數量</th>
                      <th className="border-r border-[#c8c8c8] px-2 py-1 text-right font-normal">
                        {isGoodsReceipt ? "單位成本" : "單價"}
                      </th>
                      <th className="border-r border-[#c8c8c8] px-2 py-1 text-right font-normal">折扣</th>
                      <th className="border-r border-[#c8c8c8] px-2 py-1 text-right font-normal">共銀</th>
                      <th className="px-1.5 py-1 font-normal" />
                    </tr>
                  </thead>
                  <tbody>
                    {lines.map((line, index) => {
                      const active = selectedLineIdx === index;
                      const slotCount = Math.min(20, Math.max(1, Math.round(line.quantity)));
                      const needsSnUi =
                        isGoodsReceipt &&
                        (line.categoryC1 === 3 ||
                          line.showSerialInputs ||
                          (line.serialNumbers?.length ?? 0) > 0);
                      return (
                        <tr
                          key={`${line.sku}-${index}`}
                          onClick={() => setSelectedLineIdx(active ? null : index)}
                          className={`cursor-pointer border-b border-[#e5e5e5] ${
                            active ? "bg-[#316ac5] text-white" : index % 2 ? "bg-[#f4f7fb] text-black" : "bg-white text-black"
                          }`}
                        >
                          <td className="px-2 py-1 align-top font-mono">
                            <div>{line.sku}</div>
                            {line.ubc && line.ubc !== line.sku ? (
                              <div className={`text-[10px] ${active ? "text-[#dbeafe]" : "text-[#666]"}`}>
                                {line.ubc}
                              </div>
                            ) : null}
                          </td>
                          <td className="px-2 py-1 align-top">
                            <div>{line.nameZh || line.nameEn}</div>
                            {line.sizeName ? (
                              <div className={`text-[10px] ${active ? "text-[#dbeafe]" : "text-[#555]"}`}>
                                {line.sizeName}
                              </div>
                            ) : null}
                            {isGoodsReceipt ? (
                              needsSnUi ? (
                                <div
                                  className="mt-1 flex flex-wrap items-center gap-1"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  {Array.from({ length: slotCount }, (_, snIdx) => (
                                    <input
                                      key={snIdx}
                                      type="text"
                                      maxLength={80}
                                      aria-label={`琴身序號 ${line.sku} #${snIdx + 1}`}
                                      placeholder={`琴身 S/N #${snIdx + 1} (如 L12345)`}
                                      value={line.serialNumbers?.[snIdx] ?? ""}
                                      onChange={(e) => {
                                        const nextArr = Array.from({ length: slotCount }, (__, j) =>
                                          j === snIdx ? e.target.value : (line.serialNumbers?.[j] ?? ""),
                                        );
                                        updateLine(index, { serialNumbers: nextArr, showSerialInputs: true });
                                      }}
                                      className="w-36 border border-[#0a246a] bg-[#fffef2] px-1.5 py-0.5 font-mono text-[11px] text-black"
                                    />
                                  ))}
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    updateLine(index, { showSerialInputs: true });
                                  }}
                                  className="mt-0.5 border border-[#aca899] bg-white px-1.5 py-0.5 text-[10px] text-[#333] hover:bg-[#e5e1d5]"
                                >
                                  + 輸入琴身 S/N
                                </button>
                              )
                            ) : null}
                          </td>
                          <td className="px-1 py-0.5 align-top text-right" onClick={(e) => e.stopPropagation()}>
                            <input
                              type="number"
                              min="0.0001"
                              step="1"
                              aria-label={`${type.label}數量 ${line.sku}`}
                              value={line.quantity}
                              onChange={(event) => updateLine(index, { quantity: Number(event.target.value) })}
                              className="w-16 border border-[#7f9db9] bg-white px-1 py-0.5 text-right font-mono text-black"
                            />
                          </td>
                          <td className="px-1 py-0.5 align-top text-right" onClick={(e) => e.stopPropagation()}>
                            <input
                              type="number"
                              min="0"
                              step="0.01"
                              aria-label={`${type.label}單價 ${line.sku}`}
                              value={line.unitPriceHkd}
                              onChange={(event) => updateLine(index, { unitPriceHkd: Number(event.target.value) })}
                              className="w-20 border border-[#7f9db9] bg-white px-1 py-0.5 text-right font-mono text-black"
                            />
                          </td>
                          <td className="px-2 py-1 align-top text-right font-mono">0.0</td>
                          <td className="px-2 py-1 align-top text-right font-mono font-bold">
                            {formatHkd(line.quantity * line.unitPriceHkd)}
                          </td>
                          <td className="px-1 py-0.5 align-top text-center" onClick={(e) => e.stopPropagation()}>
                            <button
                              type="button"
                              onClick={() => removeLineAt(index)}
                              className="border border-[#aca899] bg-[#f0f0f0] px-2 py-0.5 text-[11px] text-black hover:bg-white"
                            >
                              移除
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                    {lines.length < 10
                      ? Array.from({ length: 10 - lines.length }).map((_, i) => (
                          <tr key={`pad-${i}`} className="border-b border-[#f0f0f0]">
                            <td colSpan={7} className="px-2 py-1.5 text-center text-[#888]">
                              {lines.length === 0 && i === 3 ? "請從右方按鈕點選弦線／貨品或掃描條碼" : "\u00A0"}
                            </td>
                          </tr>
                        ))
                      : null}
                  </tbody>
                </table>
              </div>

              {/* Totals Strip */}
              <div className="flex items-center justify-between border-t border-[#aca899] bg-[#f0f0f0] px-3 py-1 text-[12px] text-black">
                <div className="flex gap-6 text-[#003399]">
                  <span>項折: 0.0</span>
                  <span>全折: 0.0</span>
                </div>
                <div className="flex gap-6 font-mono font-bold text-[#003399]">
                  <span>合計: {formatHkd(total)}</span>
                  <span className="text-[14px]">總數: {formatHkd(total)}</span>
                </div>
              </div>

              {message ? (
                <div
                  className={`border-t border-[#d4d0c8] bg-[#ffffe1] px-2 py-1 text-[12px] ${
                    completedNo ? "text-[#0a7a2f]" : "text-[#c00000]"
                  }`}
                >
                  系統訊息 - {completedNo ? "000" : "054"}：{message}
                </div>
              ) : null}

              {/* Bottom Legacy Function Buttons (image4.png) */}
              <div className="flex items-stretch border-t border-[#aca899] bg-[#f0f0f0]">
                <button
                  type="button"
                  onClick={() => {
                    if (selectedLineIdx !== null) {
                      removeLineAt(selectedLineIdx);
                    } else {
                      resetDraftForNew();
                    }
                  }}
                  className="flex flex-1 flex-col items-center justify-center gap-0.5 border-r border-[#aca899] py-1.5 text-[12px] text-black hover:bg-[#e5e1d5]"
                >
                  <span aria-hidden="true" className="text-[15px] font-bold text-[#d0523c]">✕</span>
                  <span>{selectedLineIdx !== null ? "取消項目" : "取消"}</span>
                </button>
                <button
                  type="button"
                  onClick={overrideWriteOffPrice}
                  className="flex flex-1 flex-col items-center justify-center gap-0.5 border-r border-[#aca899] py-1.5 text-[12px] text-black hover:bg-[#e5e1d5]"
                >
                  <span aria-hidden="true" className="text-[15px] font-bold text-[#2e7d47]">🏷</span>
                  <span>改價</span>
                </button>
                <button
                  type="button"
                  onClick={resetDraftForNew}
                  className="flex flex-1 flex-col items-center justify-center gap-0.5 border-r border-[#aca899] py-1.5 text-[12px] text-black hover:bg-[#e5e1d5]"
                >
                  <span aria-hidden="true" className="text-[15px] font-bold text-[#c9543d]">⊘</span>
                  <span>重選</span>
                </button>
                <button
                  type="button"
                  disabled={!valid || busy || Boolean(completedNo)}
                  onClick={() => void submit()}
                  className="flex flex-1 flex-col items-center justify-center gap-0.5 border-r border-[#aca899] bg-[#e6f5ea] py-1.5 text-[12px] font-bold text-[#065f46] hover:bg-[#d1fae5] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <span aria-hidden="true" className="text-[15px]">✓</span>
                  <span>{busy ? "儲存中…" : "完成"}</span>
                </button>
                {completedNo ? (
                  <button
                    type="button"
                    onClick={resetDraftForNew}
                    className="flex flex-1 flex-col items-center justify-center gap-0.5 border-r border-[#aca899] bg-[#fff8dc] py-1.5 text-[12px] font-bold text-black hover:bg-[#ffefb5]"
                  >
                    <span aria-hidden="true" className="text-[15px]">＋</span>
                    <span>開新單</span>
                  </button>
                ) : null}
                <button
                  type="button"
                  autoFocus
                  onClick={onClose}
                  className="flex flex-1 flex-col items-center justify-center gap-0.5 bg-[#e1dfff] py-1.5 text-[12px] font-bold text-black hover:bg-[#d0ccff]"
                >
                  <LegacyIcon name="exit" className="h-4 w-4" />
                  <span>離開</span>
                </button>
              </div>
            </div>

            {/* Center-Right: Octave Tabs + 5x5 String Quick-Pick Buttons + 6x4 Keypad (image5.png) */}
            <div className="flex w-[42%] min-w-[420px] flex-col border-l border-[#aca899] bg-white">
              <div className="min-h-0 flex-1 overflow-auto p-1.5">
                {query.trim() !== "" ? (
                  <div className="mb-2 border border-[#7f9db9] bg-[#f8fbff] p-1.5">
                    <div className="mb-1 flex items-center justify-between text-[11px] font-bold text-[#0a246a]">
                      <span>搜尋結果（點選加入{type.label}）</span>
                      <button
                        type="button"
                        onClick={() => {
                          setQuery("");
                          void onSearch("");
                        }}
                        className="border border-[#aca899] bg-white px-1.5 py-0.5 text-[10px] text-black hover:bg-[#f0f0f0]"
                      >
                        清除搜尋
                      </button>
                    </div>
                    <div className="grid max-h-36 grid-cols-2 gap-1 overflow-auto">
                      {products.length === 0 ? (
                        <div className="col-span-2 p-2 text-center text-[11px] text-[#666]">找不到符合條件的貨品</div>
                      ) : null}
                      {products.map((product) => (
                        <button
                          key={product.sku}
                          type="button"
                          onClick={() => addProduct(product)}
                          className="flex items-center justify-between gap-1 border border-[#aca899] bg-white px-2 py-1 text-left text-[11px] text-black hover:bg-[#316ac5] hover:text-white"
                        >
                          <span className="truncate font-mono font-bold">{product.sku}</span>
                          <span className="flex-1 truncate">
                            {product.nameZh || product.nameEn}
                            {product.sizeName && product.sizeName !== "-" ? ` (${product.sizeName})` : ""}
                          </span>
                          <span className="font-mono text-[10px]">{formatHkd(product.unitPriceHkd)}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null}

                {quickPickTabEntries.length > 0 ? (
                  <div className="mb-1.5 flex flex-wrap gap-0.5 border-b border-[#aca899] pb-1">
                    {quickPickTabEntries.map((tab) => (
                      <button
                        key={tab.ft}
                        type="button"
                        onClick={() => setActiveFt(tab.ft)}
                        className={`border px-2.5 py-0.5 text-[11px] ${
                          activeFt === tab.ft
                            ? "border-[#808080] border-b-white bg-white font-bold text-black"
                            : "border-[#aca899] bg-[#e4e1d8] text-black hover:bg-[#edeae0]"
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>
                ) : null}

                <div className="grid grid-cols-5 gap-1">
                  {quickPickSlots.map(({ slot, item }) =>
                    item ? (
                      <button
                        key={`${activeQuickMenu?.id ?? 0}-${activeFt}-${slot}-${item.sku}`}
                        type="button"
                        onClick={() => addProduct(item)}
                        className="flex h-14 flex-col justify-between overflow-hidden border border-[#aca899] bg-[#e6e4dc] px-1 py-0.5 text-left text-[10px] leading-tight text-black hover:bg-[#fff3c4] active:bg-[#ffe899]"
                        style={
                          item.colorHex && /^#[0-9a-f]{3,8}$/i.test(item.colorHex)
                            ? { backgroundColor: item.colorHex }
                            : undefined
                        }
                        title={`${item.sku} · ${item.nameZh || item.nameEn} · ${formatHkd(item.unitPriceHkd)}`}
                      >
                        <span className="line-clamp-2 font-medium">
                          {item.buttonLabelZh || item.nameZh || item.nameEn}
                        </span>
                        <span className="font-mono text-[9px] text-[#555]">(${item.unitPriceHkd})</span>
                      </button>
                    ) : (
                      <div key={`empty-${slot}`} className="h-14" aria-hidden="true" />
                    ),
                  )}
                </div>
              </div>

              {/* 6x4 Numeric Keypad (image4.png / image5.png) */}
              <div className="border-t border-[#aca899] bg-[#f0f0f0] p-1">
                <div className="grid grid-cols-6 gap-1">
                  {["7", "8", "9"].map((k) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setEntryBuffer((prev) => (prev + k).slice(0, 16))}
                      className="border border-[#aca899] bg-white py-2 text-center font-mono text-[18px] leading-none text-black hover:bg-[#e5e1d5]"
                    >
                      {k}
                    </button>
                  ))}
                  <input
                    type="text"
                    inputMode="decimal"
                    aria-label="報銷數字鍵盤"
                    data-testid="writeoff-keypad-lcd"
                    value={entryBuffer}
                    placeholder={pendingQty > 1 ? `x${pendingQty}` : ""}
                    onChange={(e) => setEntryBuffer(e.target.value.replace(/[^0-9.-]/g, "").slice(0, 16))}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        void commitWriteOffBarcode();
                      }
                    }}
                    className="col-span-3 w-full border-2 border-[#404040] bg-black px-2 text-right font-mono text-[18px] text-[#7fff7f] placeholder:text-[#7fff7f]/70 focus:border-[#7fff7f] focus:outline-none"
                  />

                  {["4", "5", "6"].map((k) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setEntryBuffer((prev) => (prev + k).slice(0, 16))}
                      className="border border-[#aca899] bg-white py-2 text-center font-mono text-[18px] leading-none text-black hover:bg-[#e5e1d5]"
                    >
                      {k}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={applyWriteOffQty}
                    className="border border-[#aca899] bg-white py-1 text-[11px] leading-tight text-black hover:bg-[#e5e1d5]"
                  >
                    <div className="font-mono text-[12px]">{entryBuffer || pendingQty}</div>數量
                  </button>
                  <button
                    type="button"
                    onClick={() => void commitWriteOffBarcode()}
                    className="flex flex-col items-center justify-center border border-[#aca899] bg-white py-1 text-[10px] leading-tight text-black hover:bg-[#e5e1d5]"
                  >
                    <LegacyIcon name="barcode" className="h-3.5 w-6" />
                    <span>條碼</span>
                  </button>
                  <div className="border border-[#d4d0c8] bg-[#e6e4dc]" aria-hidden="true" />

                  {["1", "2", "3"].map((k) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setEntryBuffer((prev) => (prev + k).slice(0, 16))}
                      className="border border-[#aca899] bg-white py-2 text-center font-mono text-[18px] leading-none text-black hover:bg-[#e5e1d5]"
                    >
                      {k}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => setEntryBuffer((prev) => (prev + "-").slice(0, 16))}
                    className="border border-[#aca899] bg-white py-2 text-center font-mono text-[18px] leading-none text-black hover:bg-[#e5e1d5]"
                  >
                    -
                  </button>
                  <div className="border border-[#d4d0c8] bg-[#e6e4dc]" aria-hidden="true" />
                  <div className="border border-[#d4d0c8] bg-[#e6e4dc]" aria-hidden="true" />

                  {["0", "00", "."].map((k) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setEntryBuffer((prev) => (prev + k).slice(0, 16))}
                      className="border border-[#aca899] bg-white py-2 text-center font-mono text-[18px] leading-none text-black hover:bg-[#e5e1d5]"
                    >
                      {k}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => setEntryBuffer("")}
                    className="border border-[#aca899] bg-white py-2 text-center font-mono text-[18px] leading-none text-black hover:bg-[#e5e1d5]"
                  >
                    C
                  </button>
                  <div className="border border-[#d4d0c8] bg-[#e6e4dc]" aria-hidden="true" />
                  <div className="border border-[#d4d0c8] bg-[#e6e4dc]" aria-hidden="true" />
                </div>
              </div>
            </div>

            {/* Far-Right Category Rail: all categories on one page (matching POS main screen) */}
            <div className="flex w-[124px] shrink-0 flex-col gap-1 border-l border-[#aca899] bg-[#f0f0f0] p-1">
              <button
                type="button"
                className={panelBtn}
                onClick={onClose}
              >
                返回
              </button>
              <div
                data-testid="office-category-list"
                className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto"
              >
                {retailMenus.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => selectQuickPickMenu(m)}
                    className={`w-full shrink-0 border px-1.5 py-1 text-left text-[10.5px] leading-tight ${
                      activeQuickMenu?.id === m.id
                        ? "border-[#316ac5] bg-[#316ac5] font-bold text-white"
                        : "border-[#aca899] bg-[#e4e2da] text-black hover:bg-[#fff8dc]"
                    }`}
                  >
                    {m.titleZh || m.titleEn}
                  </button>
                ))}
              </div>
            </div>
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2 border-b border-[#aca899] p-2 text-[12px] text-black">
              <label>
                單據日期
                <input
                  type="date"
                  aria-label="單據日期"
                  value={txnDate}
                  onChange={(e) => setTxnDate(e.target.value)}
                  className={`${input} ml-1`}
                />
              </label>
              {docType === "STOCK_TRANSFER_OUT" || docType === "STOCK_TRANSFER_IN" ? (
                <label>
                  對方分店
                  <select
                    aria-label="對方分店"
                    value={transferShop}
                    onChange={(e) => setTransferShop(e.target.value)}
                    className={`${input} ml-1`}
                  >
                    {activeShops.length > 0 ? (
                      (currentShopId !== null && activeShops.some((s) => s.id !== currentShopId)
                        ? activeShops.filter((s) => s.id !== currentShopId)
                        : activeShops
                      ).map((s) => {
                        const label = `${s.nameEn || s.nameZh}(${s.legacySn})`;
                        return (
                          <option key={s.id} value={label}>
                            {label}
                          </option>
                        );
                      })
                    ) : (
                      <>
                        <option value="Warehouse(0)">Warehouse(0)</option>
                        <option value="Central(1)">Central(1)</option>
                        <option value="Office">Office (寫字樓)</option>
                      </>
                    )}
                  </select>
                </label>
              ) : null}
              {docType === "PURCHASE_RETURN" ? (
                <label>
                  供應商
                  <select
                    aria-label="供應商"
                    value={selectedSupplier}
                    onChange={(e) => {
                      const val = e.target.value;
                      setSelectedSupplier(val);
                      const sup = suppliers.find((s) => s.legacyId === val);
                      if (sup) setReference(`${sup.legacyId} - ${sup.nameZh || sup.nameEn}`);
                    }}
                    className={`${input} ml-1 w-48`}
                  >
                    <option value="">-- 選擇供應商 ({suppliers.length}) --</option>
                    {suppliers.map((s) => {
                      const label = `${s.legacyId} - ${s.nameZh || s.nameEn}`;
                      return (
                        <option key={s.id} value={s.legacyId}>
                          {label}
                        </option>
                      );
                    })}
                  </select>
                </label>
              ) : null}
              {!isPettyPayout ? (
                <label>
                  {type.reference}
                  <AutoSuggestInput
                    theme="legacy"
                    name="officeReference"
                    autoComplete="on"
                    suggestKind={docType === "PURCHASE_RETURN" ? "supplier" : "payment_ref"}
                    suggestions={reasonChips.length > 0 ? reasonChips : (docType === "STOCK_ADJUSTMENT" ? ["盤點修正", "入帳更正"] : undefined)}
                    historyKey={`office_ref_${docType}`}
                    value={reference}
                    onChange={(event) => setReference(event.target.value)}
                    className={`${input} ml-2 w-56`}
                  />
                </label>
              ) : null}
              {!isPettyPayout && reasonChips.length > 0 ? (
                <div className="flex flex-wrap items-center gap-1">
                  {reasonChips.map((chip) => (
                    <button
                      key={chip}
                      type="button"
                      onClick={() => setReference(chip)}
                      className={`border px-1.5 py-0.5 text-[10px] ${
                        reference === chip
                          ? "border-[#0a246a] bg-[#ffe6a0] font-bold text-[#0a246a]"
                          : "border-[#7f9db9] bg-white text-[#0a246a] hover:bg-[#eef4ff]"
                      }`}
                    >
                      {chip}
                    </button>
                  ))}
                </div>
              ) : null}
              {!isPettyPayout ? (
                <label>
                  備註
                  <AutoSuggestInput
                    theme="legacy"
                    name="officeNotes"
                    autoComplete="on"
                    suggestions={["門市即時點收", "供應商直送", "已核對裝箱單", "經理批核", "客戶退換"]}
                    historyKey="office_notes"
                    value={notes}
                    onChange={(event) => setNotes(event.target.value)}
                    className={`${input} ml-2 w-64`}
                  />
                </label>
              ) : null}
              <span className="ml-auto font-mono text-[16px]">總計 {formatHkd(total)}</span>
            </div>
            {isPettyPayout ? (
              <div className="flex flex-1 flex-col items-center justify-center bg-[#dfe7f0] p-6">
                <div className="w-full max-w-md space-y-4 border border-[#808080] bg-[#f0f0f0] p-5 text-[12px] text-black shadow-sm">
                  <div className="border-b border-[#aca899] pb-1.5 text-[13px] font-bold">Petty Cash 支出</div>
                  <div>
                    <label className="mb-1 block font-bold">金額 (HK$)</label>
                    <input
                      type="number"
                      min="0.01"
                      step="0.01"
                      autoFocus
                      value={pettyAmount}
                      onChange={(e) => {
                        setCompletedNo("");
                        setPettyAmount(e.target.value);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          void submit();
                        }
                      }}
                      placeholder="輸入支出金額"
                      className={`${input} w-full py-1.5 text-right font-mono text-[16px]`}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block font-bold">付款方式</label>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => setPettyTender("CASH")}
                        className={`border px-3 py-1.5 font-bold ${
                          pettyTender === "CASH"
                            ? "border-[#0a246a] bg-[#316ac5] text-white"
                            : "border-[#7f9db9] bg-white text-black hover:bg-[#e5e1d5]"
                        }`}
                      >
                        現金 (Cash)
                      </button>
                      <button
                        type="button"
                        onClick={() => setPettyTender("CHEQUE")}
                        className={`border px-3 py-1.5 font-bold ${
                          pettyTender === "CHEQUE"
                            ? "border-[#0a246a] bg-[#316ac5] text-white"
                            : "border-[#7f9db9] bg-white text-black hover:bg-[#e5e1d5]"
                        }`}
                      >
                        支票 (Cheque)
                      </button>
                    </div>
                  </div>
                  <div>
                    <label className="mb-1 block font-bold">備註</label>
                    <AutoSuggestInput
                      theme="legacy"
                      name="pettyNotes"
                      autoComplete="on"
                      suggestions={["順豐寄件", "日常雜費", "文具/清潔", "的士速遞"]}
                      historyKey="office_ref_PETTY_PAYOUT"
                      value={pettyNotes}
                      onChange={(event) => {
                        setCompletedNo("");
                        setPettyNotes(event.target.value);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          void submit();
                        }
                      }}
                      placeholder="例如：順豐寄付"
                      className={`${input} w-full`}
                    />
                  </div>
                </div>
              </div>
            ) : (
              <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_330px]">
                <div className="min-h-0 overflow-auto bg-[#dfe7f0]">
                  <table className="w-full border-collapse text-[12px]">
                    <thead className="sticky top-0">
                      <tr className="bg-[#e8eef5] text-left text-black">
                        <th className="px-2 py-1 font-normal">條碼</th>
                        <th className="px-2 py-1 font-normal">貨品 / 說明</th>
                        <th className="px-2 py-1 text-right font-normal">數量</th>
                        {docType === "STOCK_ADJUSTMENT" ? <th className="px-2 py-1 font-normal">方向</th> : null}
                        <th className="px-2 py-1 text-right font-normal">單價</th>
                        <th className="px-2 py-1 text-right font-normal">金額</th>
                        <th className="px-2 py-1" />
                      </tr>
                    </thead>
                    <tbody>
                      {lines.map((line, index) => (
                          <tr
                            key={`${line.sku}-${index}`}
                            className={index % 2 ? "bg-[#e9eff6] text-black" : "bg-[#dfe7f0] text-black"}
                          >
                            <td className="px-2 py-1 font-mono align-top">{line.sku}</td>
                            <td className="px-2 py-1 align-top">
                              <div>{line.nameZh}</div>
                            </td>
                            <td className="px-1 py-0.5 text-right align-top">
                            <input
                              type="number"
                              min="0.0001"
                              step="0.01"
                              value={line.quantity}
                              onChange={(event) => updateLine(index, { quantity: Number(event.target.value) })}
                              className={`${input} w-20 text-right`}
                            />
                          </td>
                          {docType === "STOCK_ADJUSTMENT" ? (
                            <td className="px-1 py-0.5">
                              <select
                                value={line.adjustmentDirection}
                                onChange={(event) =>
                                  updateLine(index, { adjustmentDirection: Number(event.target.value) as 1 | -1 })
                                }
                                className={input}
                              >
                                <option value={1}>增加</option>
                                <option value={-1}>減少</option>
                              </select>
                            </td>
                          ) : null}
                          <td className="px-1 py-0.5 text-right">
                            <input
                              type="number"
                              min="0"
                              step="0.01"
                              value={line.unitPriceHkd}
                              onChange={(event) => updateLine(index, { unitPriceHkd: Number(event.target.value) })}
                              className={`${input} w-24 text-right`}
                            />
                          </td>
                          <td className="px-2 py-1 text-right font-mono">
                            {formatHkd(line.quantity * line.unitPriceHkd)}
                          </td>
                          <td className="px-1 py-0.5 align-top">
                            <button type="button" onClick={() => removeLineAt(index)} className={button}>
                              移除
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {lines.length === 0 ? (
                    <div className="p-10 text-center text-[12px] text-[#666]">由右方貨品清單直接點擊加入項目</div>
                  ) : null}
                </div>
                <div className="flex min-h-0 flex-col border-l border-[#aca899] bg-white">
                  <div className="border-b border-[#aca899] bg-[#e8eef5] p-2 text-[12px] text-black">
                    <input
                      type="search"
                      name="officeProductSearch"
                      autoComplete="on"
                      value={query}
                      onChange={(event) => {
                        setQuery(event.target.value);
                        void onSearch(event.target.value);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          void commitOfficeSearch();
                        }
                      }}
                      className={`${input} w-full`}
                      placeholder="搜尋條碼 / 貨品"
                    />
                  </div>
                  <div className="min-h-0 flex-1 overflow-auto">
                    {products.length === 0 ? (
                      <div className="p-4 text-center text-[11px] text-[#666]">找不到符合條件的貨品</div>
                    ) : null}
                    {products.map((product) => (
                      <button
                        key={product.sku}
                        type="button"
                        onClick={() => addProduct(product)}
                        className="flex w-full justify-between gap-2 border-b border-[#e0e0e0] px-2 py-1 text-left text-[11px] text-black hover:bg-[#316ac5] hover:text-white"
                      >
                        <span className="font-mono">{product.sku}</span>
                        <span className="flex-1 truncate">
                          {product.nameZh || product.nameEn}
                          {product.sizeName && product.sizeName !== "-" ? ` (${product.sizeName})` : ""}
                        </span>
                        <span>{formatHkd(product.unitPriceHkd)}</span>
                      </button>
                    ))}
                  </div>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (manual.sku.trim() && !manual.name.trim()) {
                        void resolveWriteOffProduct(manual.sku).then((hit) => {
                          if (hit) {
                            setManual((cur) => ({
                              ...cur,
                              sku: hit.sku,
                              name: hit.nameZh || hit.nameEn || hit.sku,
                              price: String(hit.unitPriceHkd),
                            }));
                          }
                        });
                        return;
                      }
                      addManual();
                    }}
                    className="border-t border-[#aca899] bg-[#f0f0f0] p-2 text-[11px] text-black"
                  >
                    <div className="mb-1 font-bold">人手入行</div>
                    <div className="grid grid-cols-2 gap-1">
                      <AutoSuggestInput
                        theme="legacy"
                        name="officeManualSku"
                        autoComplete="on"
                        suggestKind="product"
                        valueField="sku"
                        historyKey="office_manual_sku"
                        value={manual.sku}
                        onChange={(event) => setManual((current) => ({ ...current, sku: event.target.value }))}
                        onValueSelect={(val, item) => {
                          if (item.fields?.sku) {
                            setManual((cur) => ({
                              ...cur,
                              sku: val,
                              name: item.fields?.nameZh || item.fields?.nameEn || cur.name,
                              price: item.fields?.price || cur.price,
                            }));
                          } else {
                            void resolveWriteOffProduct(val).then((hit) => {
                              if (hit) {
                                setManual((cur) => ({
                                  ...cur,
                                  sku: hit.sku,
                                  name: hit.nameZh || hit.nameEn || cur.name,
                                  price: String(hit.unitPriceHkd),
                                }));
                              }
                            });
                          }
                        }}
                        className={input}
                        placeholder="條碼 / 編號"
                      />
                      <AutoSuggestInput
                        theme="legacy"
                        name="officeManualName"
                        autoComplete="on"
                        suggestKind="product"
                        valueField="nameZh"
                        historyKey="office_manual_name"
                        value={manual.name}
                        onChange={(event) => setManual((current) => ({ ...current, name: event.target.value }))}
                        onValueSelect={(val, item) => {
                          if (item.fields?.sku) {
                            setManual((cur) => ({
                              ...cur,
                              sku: item.fields?.sku || cur.sku,
                              name: val,
                              price: item.fields?.price || cur.price,
                            }));
                          }
                        }}
                        className={input}
                        placeholder="說明"
                      />
                      <input
                        type="number"
                        value={manual.quantity}
                        onChange={(event) => setManual((current) => ({ ...current, quantity: event.target.value }))}
                        className={input}
                        placeholder="數量"
                      />
                      <input
                        type="number"
                        value={manual.price}
                        onChange={(event) => setManual((current) => ({ ...current, price: event.target.value }))}
                        className={input}
                        placeholder="單價"
                      />
                    </div>
                    <button type="submit" className={`${button} mt-1 w-full`}>
                      加入
                    </button>
                  </form>
                </div>
              </div>
            )}
            {message ? (
              <div
                className={`bg-[#ffffe1] px-2 py-1 text-[12px] ${completedNo ? "text-[#0a7a2f]" : "text-[#c00000]"}`}
              >
                系統訊息 - {completedNo ? "000" : "054"}：{message}
              </div>
            ) : null}
            <div className="flex items-center gap-2 border-t border-[#aca899] p-2">
              <button
                type="button"
                disabled={!valid || busy || Boolean(completedNo)}
                onClick={() => void submit()}
                className={`${button} px-7`}
              >
                {busy ? "儲存中…" : "完成"}
              </button>
              {completedNo ? (
                <button type="button" className={button} onClick={resetDraftForNew}>
                  開新單
                </button>
              ) : null}
              <span className="text-[11px] text-[#666]">
                {isPettyPayout ? "輸入金額及備註後即可按完成。" : "未完成入行前，完成鍵保持置灰。"}
              </span>
              <button type="button" autoFocus onClick={onClose} className={`${button} ml-auto bg-[#e1dfff] px-7`}>
                離開
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
