"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatHkd } from "@hkharp/domain/money";
import { AutoSuggestInput } from "@/components/AutoSuggestInput";
import type { PosMenuGroup, PosProduct } from "@/components/PosRegisterClient";
import { downloadExcelFile } from "@/components/reports/ReportShell";
import { parseExcelXlsxBytes } from "@/lib/excel-export";

type CatalogTab = "products" | "categories" | "pos_buttons" | "batch_labels";

interface SecondaryCategoryItem {
  id: number;
  kind: "C2" | "C3";
  legacyKey: number;
  nameZh: string;
  nameEn: string;
  sortOrder: number;
  active: boolean;
  productCount?: number;
}

interface BatchLabelEntry {
  sku: string;
  ubc: string;
  nameZh: string;
  nameEn: string;
  priceHkd: number;
  qty: number;
}

interface SubcategoryItem {
  id: number;
  legacyC1: number;
  legacyC1s1: number;
  nameZh: string;
  nameEn: string;
  sortOrder: number;
  productCount?: number;
}

interface CategoryItem {
  id: number;
  legacyC1: number;
  nameZh: string;
  nameEn: string;
  sortOrder: number;
  productCount?: number;
  posMenu?: {
    id: number;
    code: string;
    titleZh: string;
    titleEn: string;
    sortOrder: number;
    buttonCount: number;
  } | null;
  subcategories?: SubcategoryItem[];
}

interface UnitItem {
  id: number;
  legacyUn: number;
  nameZh: string;
  nameEn: string;
}

interface ProductRow {
  id: number;
  sku: string;
  ubc: string;
  nameZh: string;
  nameEn: string;
  shortName: string;
  remarks: string;
  shelfLocation?: string;
  brand: string;
  minStock: number;
  colorName: string;
  sizeName: string;
  categoryLabel: string;
  categoryC1: number;
  categoryC1s1: number;
  categoryC2?: number;
  categoryC3?: number;
  unitId: number | null;
  unitPriceHkd: number;
  fixedPriceHkd: number | null;
  scheduledPriceHkd?: number | null;
  scheduledPriceDate?: string | null;
  lastPurchaseCostHkd: number;
  avgCostHkd: number;
  allowItemDiscount: boolean;
  isFixedPrice: boolean;
  excludeFromCrmBonus: boolean;
  active: boolean;
}

const PAGE_SIZE = 50;

const COLOR_PRESETS = [
  { label: "預設灰", value: "" },
  { label: "淺藍", value: "#dbeafe" },
  { label: "淺綠", value: "#dcfce7" },
  { label: "淺黃", value: "#fef3c7" },
  { label: "淺紅", value: "#fee2e2" },
  { label: "淺紫", value: "#ede9fe" },
  { label: "淺橙", value: "#ffedd5" },
];

export function CatalogManagementPanel({
  embedded = false,
  initialTab = "products",
  initialProductSku = null,
  initialCreateNew = false,
  initialMenuId = null,
  initialFt = null,
  onClose,
  onCatalogChanged,
}: {
  embedded?: boolean;
  initialTab?: CatalogTab;
  initialProductSku?: string | null;
  initialCreateNew?: boolean;
  initialMenuId?: number | null;
  initialFt?: number | null;
  onClose?: () => void;
  onCatalogChanged?: () => void | Promise<void>;
}) {
  const [tab, setTab] = useState<CatalogTab>(initialTab);
  const [managerPin, setManagerPin] = useState("");
  const [needsPin, setNeedsPin] = useState(false);

  // Shared lookups
  const [categories, setCategories] = useState<CategoryItem[]>([]);
  const [allSubcats, setAllSubcats] = useState<SubcategoryItem[]>([]);
  const [units, setUnits] = useState<UnitItem[]>([]);
  const [posMenus, setPosMenus] = useState<PosMenuGroup[]>([]);

  // Tab 1: Products state
  const [items, setItems] = useState<ProductRow[]>([]);
  const [q, setQ] = useState("");
  const [filterC1, setFilterC1] = useState("");
  const [filterC1s1, setFilterC1s1] = useState("");
  const [filterC2, setFilterC2] = useState("");
  const [filterC3, setFilterC3] = useState("");
  const [filterActive, setFilterActive] = useState<"all" | "active" | "inactive">("all");
  const [c2List, setC2List] = useState<SecondaryCategoryItem[]>([]);
  const [c3List, setC3List] = useState<SecondaryCategoryItem[]>([]);
  const [secKind, setSecKind] = useState<"C2" | "C3">("C2");
  const [secFormId, setSecFormId] = useState<number | null>(null);
  const [secFormKey, setSecFormKey] = useState("");
  const [secFormZh, setSecFormZh] = useState("");
  const [secFormEn, setSecFormEn] = useState("");
  const [secFormSort, setSecFormSort] = useState("0");
  // Batch barcode label queue (Tab 4)
  const [batchQueue, setBatchQueue] = useState<BatchLabelEntry[]>([]);
  const [batchSkuInput, setBatchSkuInput] = useState("");
  const [recentReceipts, setRecentReceipts] = useState<Array<{ invoiceNo: string; businessDate: string; notes: string }>>([]);
  const [page, setPage] = useState(1);
  const [loadedPage, setLoadedPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [pageCount, setPageCount] = useState(1);
  const reqSeqRef = useRef(0);
  const barcodeInputRef = useRef<HTMLInputElement>(null);

  const [editingProductId, setEditingProductId] = useState<number | null>(null);
  const [barcode, setBarcode] = useState("");
  const [ubc, setUbc] = useState("");
  const [nameZh, setNameZh] = useState("");
  const [nameEn, setNameEn] = useState("");
  const [shortName, setShortName] = useState("");
  const [brand, setBrand] = useState("");
  const [colorName, setColorName] = useState("");
  const [sizeName, setSizeName] = useState("");
  const [minStock, setMinStock] = useState("0");
  const [remarks, setRemarks] = useState("");
  const [shelfLocation, setShelfLocation] = useState("");
  const [scheduledPrice, setScheduledPrice] = useState("");
  const [scheduledPriceDate, setScheduledPriceDate] = useState("");
  const [batchAdjustOpen, setBatchAdjustOpen] = useState(false);
  const [batchAdjustC1, setBatchAdjustC1] = useState("");
  const [batchAdjustMode, setBatchAdjustMode] = useState<"schedule_percent" | "percent" | "amount">("schedule_percent");
  const [batchAdjustValue, setBatchAdjustValue] = useState("5");
  const [batchAdjustDate, setBatchAdjustDate] = useState(() => {
    const d = new Date(Date.now() + 8 * 3600_000 + 86_400_000);
    return d.toISOString().slice(0, 10);
  });
  const importProductFileRef = useRef<HTMLInputElement>(null);
  const [c1, setC1] = useState("1");
  const [c1s1, setC1s1] = useState("0");
  const [c2, setC2] = useState("0");
  const [c3, setC3] = useState("0");
  const [unitId, setUnitId] = useState("");
  const [price, setPrice] = useState("0");
  const [fixedPrice, setFixedPrice] = useState("");
  const [lastPurchaseCost, setLastPurchaseCost] = useState("0");
  const [avgCost, setAvgCost] = useState("0");
  const [allowItemDiscount, setAllowItemDiscount] = useState(true);
  const [excludeFromCrmBonus, setExcludeFromCrmBonus] = useState(false);
  const [active, setActive] = useState(true);
  const [msg, setMsg] = useState("");
  const [msgIsError, setMsgIsError] = useState(false);
  const [busy, setBusy] = useState(false);

  const [showLabelPreview, setShowLabelPreview] = useState(false);
  const [labelQty, setLabelQty] = useState(2);
  const [labelBrand, setLabelBrand] = useState("HK HARP CENTRE");

  useEffect(() => {
    fetch("/api/runtime-config")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { settings?: { shop_profile?: { displayName?: string } } } | null) => {
        const custom = d?.settings?.shop_profile?.displayName?.trim();
        if (custom && custom !== "Hong Kong Harp Centre") {
          setLabelBrand(custom.toUpperCase());
        }
      })
      .catch(() => {});
  }, []);

  // Tab 2: Main/Sub-categories state
  const [selectedCatC1, setSelectedCatC1] = useState<number | null>(null);
  const [catFormId, setCatFormId] = useState<number | null>(null);
  const [catFormC1, setCatFormC1] = useState("");
  const [catFormZh, setCatFormZh] = useState("");
  const [catFormEn, setCatFormEn] = useState("");
  const [catFormSort, setCatFormSort] = useState("0");
  const [catFormShowInPos, setCatFormShowInPos] = useState(false);

  const [subFormId, setSubFormId] = useState<number | null>(null);
  const [subFormKy, setSubFormKy] = useState("");
  const [subFormZh, setSubFormZh] = useState("");
  const [subFormEn, setSubFormEn] = useState("");
  const [subFormSort, setSubFormSort] = useState("0");

  // Tab 3: POS Button Layout Builder state
  const retailMenus = useMemo(() => posMenus.filter((m) => m.code !== "BBG_92"), [posMenus]);
  const [builderMenuId, setBuilderMenuId] = useState<number | null>(initialMenuId);
  const [builderFt, setBuilderFt] = useState<number>(initialFt ?? 0);
  const [builderAddMenuOpen, setBuilderAddMenuOpen] = useState(false);
  const [builderNewMenuMode, setBuilderNewMenuMode] = useState<"existing" | "new">("existing");
  const [builderExistingC1, setBuilderExistingC1] = useState("");
  const [builderNewMenuZh, setBuilderNewMenuZh] = useState("");
  const [builderNewMenuEn, setBuilderNewMenuEn] = useState("");

  const [builderAddTabOpen, setBuilderAddTabOpen] = useState(false);
  const [builderNewTabZh, setBuilderNewTabZh] = useState("");
  const [builderNewTabEn, setBuilderNewTabEn] = useState("");

  const [slotModal, setSlotModal] = useState<{
    slot: number;
    mode: "existing" | "new_product";
    existingQuery: string;
    selectedProduct: { id?: number; sku: string; nameZh: string; nameEn: string; unitPriceHkd: number } | null;
    labelZh: string;
    labelEn: string;
    colorHex: string;
    // New product fields
    newSku: string;
    newUbc: string;
    newNameZh: string;
    newNameEn: string;
    newPrice: string;
  } | null>(null);
  const [slotSearchItems, setSlotSearchItems] = useState<ProductRow[]>([]);

  const showToast = (text: string, isErr = false) => {
    setMsg(text);
    setMsgIsError(isErr);
  };

  const resetProductForm = useCallback((defaultC1 = "1") => {
    setEditingProductId(null);
    setBarcode("");
    setUbc("");
    setNameZh("");
    setNameEn("");
    setShortName("");
    setBrand("");
    setColorName("");
    setSizeName("");
    setMinStock("0");
    setRemarks("");
    setShelfLocation("");
    setScheduledPrice("");
    setScheduledPriceDate("");
    setC1(defaultC1);
    setC1s1("0");
    setC2("0");
    setC3("0");
    setUnitId("");
    setPrice("0");
    setFixedPrice("");
    setLastPurchaseCost("0");
    setAvgCost("0");
    setAllowItemDiscount(true);
    setExcludeFromCrmBonus(false);
    setActive(true);
    setTimeout(() => barcodeInputRef.current?.focus(), 20);
  }, []);

  const populateProductForm = useCallback((p: ProductRow) => {
    setEditingProductId(p.id);
    setBarcode(p.sku);
    setUbc(p.ubc ?? "");
    setNameZh(p.nameZh);
    setNameEn(p.nameEn);
    setShortName(p.shortName ?? "");
    setBrand(p.brand ?? "");
    setColorName(p.colorName ?? "");
    setSizeName(p.sizeName ?? "");
    setMinStock(String(p.minStock ?? 0));
    setRemarks(p.remarks ?? "");
    setShelfLocation(p.shelfLocation ?? "");
    setScheduledPrice(p.scheduledPriceHkd !== null && p.scheduledPriceHkd !== undefined ? String(p.scheduledPriceHkd) : "");
    setScheduledPriceDate(p.scheduledPriceDate ?? "");
    setC1(String(p.categoryC1));
    setC1s1(String(p.categoryC1s1 ?? 0));
    setC2(String(p.categoryC2 ?? 0));
    setC3(String(p.categoryC3 ?? 0));
    setUnitId(p.unitId !== null && p.unitId !== undefined ? String(p.unitId) : "");
    setPrice(String(p.unitPriceHkd));
    setFixedPrice(p.fixedPriceHkd !== null ? String(p.fixedPriceHkd) : "");
    setLastPurchaseCost(String(p.lastPurchaseCostHkd ?? 0));
    setAvgCost(String(p.avgCostHkd ?? 0));
    setAllowItemDiscount(p.allowItemDiscount);
    setExcludeFromCrmBonus(p.excludeFromCrmBonus);
    setActive(p.active);
  }, []);

  const loadCategoriesAndMenus = useCallback(async () => {
    const res = await fetch("/api/categories");
    if (!res.ok) return;
    const data = (await res.json()) as {
      categories: CategoryItem[];
      posMenus: PosMenuGroup[];
      units: UnitItem[];
    };
    setCategories(data.categories);
    setPosMenus(data.posMenus);
    setUnits(data.units);
    const flatSubs: SubcategoryItem[] = [];
    for (const c of data.categories) {
      for (const s of c.subcategories ?? []) flatSubs.push(s);
    }
    setAllSubcats(flatSubs);
    setSelectedCatC1((prev) =>
      prev !== null && data.categories.some((c) => c.legacyC1 === prev)
        ? prev
        : (data.categories[0]?.legacyC1 ?? null),
    );
    setBuilderMenuId((prev) => {
      const retail = data.posMenus.filter((m) => m.code !== "BBG_92");
      if (prev !== null && retail.some((m) => m.id === prev)) return prev;
      return retail[0]?.id ?? null;
    });
  }, []);

  const loadSecondaryCategories = useCallback(async () => {
    const res = await fetch("/api/bos-admin?section=secondary_categories");
    if (!res.ok) return;
    const data = (await res.json()) as { items?: SecondaryCategoryItem[] };
    const list = data.items ?? [];
    setC2List(list.filter((i) => i.kind === "C2"));
    setC3List(list.filter((i) => i.kind === "C3"));
  }, []);

  const loadProducts = useCallback(
    async (
      query: string,
      categoryC1Val: string,
      categoryC1s1Val: string,
      activeVal: "all" | "active" | "inactive",
      targetPage: number,
      categoryC2Val = filterC2,
      categoryC3Val = filterC3,
    ) => {
      const seq = ++reqSeqRef.current;
      const params = new URLSearchParams({
        q: query,
        page: String(targetPage),
        pageSize: String(PAGE_SIZE),
        active: activeVal,
      });
      if (categoryC1Val !== "") params.set("categoryC1", categoryC1Val);
      if (categoryC1s1Val !== "") params.set("categoryC1s1", categoryC1s1Val);
      if (categoryC2Val !== "") params.set("categoryC2", categoryC2Val);
      if (categoryC3Val !== "") params.set("categoryC3", categoryC3Val);
      const res = await fetch(`/api/products?${params.toString()}`);
      if (res.ok) {
        const data = (await res.json()) as {
          items: ProductRow[];
          total: number;
          page: number;
          pageCount: number;
          categories?: CategoryItem[];
          subcategories?: SubcategoryItem[];
          secondaryCategories?: { c2List?: SecondaryCategoryItem[]; c3List?: SecondaryCategoryItem[] };
          units?: UnitItem[];
        };
        if (seq !== reqSeqRef.current) return;
        setItems(data.items);
        setTotal(data.total);
        setLoadedPage(data.page);
        setPageCount(data.pageCount);
        if (data.subcategories) setAllSubcats(data.subcategories);
        if (data.secondaryCategories?.c2List) setC2List(data.secondaryCategories.c2List);
        if (data.secondaryCategories?.c3List) setC3List(data.secondaryCategories.c3List);
        if (data.units) setUnits(data.units);
        if (data.categories) {
          setCategories((prev) => (prev.length === 0 ? data.categories! : prev));
        }
      }
    },
    [filterC2, filterC3],
  );

  useEffect(() => {
    void loadCategoriesAndMenus();
    void loadSecondaryCategories();
  }, [loadCategoriesAndMenus, loadSecondaryCategories]);

  useEffect(() => {
    if (tab !== "batch_labels") return;
    fetch("/api/bos-admin?section=work&folder=complete&docType=GOODS_RECEIPT&limit=15")
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { rows?: Array<{ invoiceNo: string; businessDate: string; notes: string }> } | null) => {
        if (data?.rows) setRecentReceipts(data.rows);
      })
      .catch(() => {});
  }, [tab]);

  useEffect(() => {
    void loadProducts(q, filterC1, filterC1s1, filterActive, page, filterC2, filterC3);
  }, [q, filterC1, filterC1s1, filterC2, filterC3, filterActive, page, loadProducts]);

  useEffect(() => {
    if (initialCreateNew) {
      resetProductForm();
      return;
    }
    if (initialProductSku) {
      fetch(`/api/products?exactCode=${encodeURIComponent(initialProductSku)}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((data: { item?: ProductRow | null } | null) => {
          if (data?.item) populateProductForm(data.item);
          else setBarcode(initialProductSku);
        })
        .catch(() => {});
    }
  }, [initialCreateNew, initialProductSku, populateProductForm, resetProductForm]);

  const filterSubcatOptions = useMemo(() => {
    if (filterC1 === "") return [];
    const targetC1 = Number(filterC1);
    return allSubcats.filter((s) => s.legacyC1 === targetC1);
  }, [allSubcats, filterC1]);

  const formSubcatOptions = useMemo(() => {
    const targetC1 = Number(c1);
    return allSubcats.filter((s) => s.legacyC1 === targetC1);
  }, [allSubcats, c1]);

  const selectedCategoryObj = useMemo(
    () => categories.find((c) => c.legacyC1 === selectedCatC1) ?? null,
    [categories, selectedCatC1],
  );

  const builderMenu = useMemo(
    () => retailMenus.find((m) => m.id === builderMenuId) ?? retailMenus[0] ?? null,
    [retailMenus, builderMenuId],
  );

  const builderTabs = useMemo(() => {
    if (!builderMenu) return [];
    if (builderMenu.tabs && builderMenu.tabs.length > 0) return builderMenu.tabs;
    const fts = Array.from(new Set(builderMenu.buttons.map((b) => b.ft ?? 0))).sort((a, b) => a - b);
    if (fts.length === 0) return [{ ft: 0, labelZh: "預設", labelEn: "Default", sortOrder: 0 }];
    return fts.map((ft) => ({ ft, labelZh: `頁 ${ft + 1}`, labelEn: `Tab ${ft + 1}`, sortOrder: ft }));
  }, [builderMenu]);

  useEffect(() => {
    if (builderTabs.length === 0) return;
    if (!builderTabs.some((t) => t.ft === builderFt)) {
      setBuilderFt(builderTabs[0]!.ft);
    }
  }, [builderTabs, builderFt]);

  const builderSlots = useMemo(() => {
    const tabButtons = builderMenu ? builderMenu.buttons.filter((b) => (b.ft ?? 0) === builderFt) : [];
    return Array.from({ length: 25 }, (_, idx) => {
      const slot = idx + 1;
      const item: PosProduct | null = tabButtons.find((b) => b.bli === slot) ?? null;
      return { slot, item };
    });
  }, [builderMenu, builderFt]);

  const availableCategoriesForPosRail = useMemo(() => {
    const existingCodes = new Set(posMenus.map((m) => m.code));
    return categories.filter((c) => c.legacyC1 !== 92 && !existingCodes.has(`BBG_${c.legacyC1}`));
  }, [categories, posMenus]);

  // Margin calculation
  const sellNum = Number(fixedPrice.trim() !== "" ? fixedPrice : price);
  const costNum = Number(avgCost) > 0 ? Number(avgCost) : Number(lastPurchaseCost);
  const marginPct =
    Number.isFinite(sellNum) && sellNum > 0 && Number.isFinite(costNum) && costNum > 0
      ? (((sellNum - costNum) / sellNum) * 100).toFixed(1)
      : sellNum > 0
        ? "100.0"
        : "0.0";

  // Helper to post category/menu actions
  async function postCategoryAction(payload: Record<string, unknown>) {
    setBusy(true);
    try {
      const res = await fetch("/api/categories", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, managerPin: managerPin.trim() || undefined }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        error?: string;
        categories?: CategoryItem[];
        posMenus?: PosMenuGroup[];
        legacyC1?: number;
        legacyC1s1?: number;
        id?: number;
      };
      if (!res.ok) {
        if (res.status === 403) setNeedsPin(true);
        showToast(data.error ?? "操作失敗 (需要 L4+ 權限)", true);
        return null;
      }
      setNeedsPin(false);
      if (data.categories) {
        setCategories(data.categories);
        const flatSubs: SubcategoryItem[] = [];
        for (const c of data.categories) for (const s of c.subcategories ?? []) flatSubs.push(s);
        setAllSubcats(flatSubs);
      }
      if (data.posMenus) setPosMenus(data.posMenus);
      await onCatalogChanged?.();
      return data;
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveProduct(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg("");
    try {
      const parsedFixed = fixedPrice.trim() === "" ? null : Number(fixedPrice);
      const res = await fetch("/api/products", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: editingProductId ?? undefined,
          barcode: barcode.trim(),
          ubc: ubc.trim(),
          nameZh: nameZh.trim(),
          nameEn: nameEn.trim(),
          shortName: shortName.trim(),
          brand: brand.trim(),
          colorName: colorName.trim(),
          sizeName: sizeName.trim(),
          minStock: Math.max(0, Math.round(Number(minStock || 0))),
          remarks: remarks.trim(),
          shelfLocation: shelfLocation.trim(),
          legacyC1: Number(c1),
          legacyC1s1: Number(c1s1 || 0),
          legacyC2: Number(c2 || 0),
          legacyC3: Number(c3 || 0),
          unitId: unitId !== "" ? Number(unitId) : null,
          sellPriceHkd: Number(price || 0),
          fixedPriceHkd: parsedFixed,
          scheduledPriceHkd: scheduledPrice.trim() === "" ? null : Number(scheduledPrice),
          scheduledPriceDate: scheduledPriceDate.trim() === "" ? null : scheduledPriceDate.trim(),
          lastPurchaseCostHkd: Number(lastPurchaseCost || 0),
          avgCostHkd: Number(avgCost || 0),
          allowItemDiscount,
          excludeFromCrmBonus,
          active,
          managerPin: managerPin.trim() || undefined,
        }),
      });
      const data = (await res.json()) as { ok?: boolean; id?: number; created?: boolean; error?: string };
      if (!res.ok) {
        if (res.status === 403) setNeedsPin(true);
        showToast(data.error ?? "Save failed (requires L4+ login)", true);
        return;
      }
      setNeedsPin(false);
      if (data.id) setEditingProductId(data.id);
      showToast(data.created ? `Created product ${barcode}` : `Updated product ${barcode}`);
      await loadProducts(q, filterC1, filterC1s1, filterActive, page);
      await loadCategoriesAndMenus();
      await onCatalogChanged?.();
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteProduct() {
    if (!editingProductId && !barcode.trim()) return;
    setBusy(true);
    try {
      const res = await fetch("/api/products", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: editingProductId ?? undefined,
          barcode: barcode.trim() || undefined,
          managerPin: managerPin.trim() || undefined,
        }),
      });
      const data = (await res.json()) as { ok?: boolean; mode?: "deleted" | "deactivated"; barcode?: string; error?: string };
      if (!res.ok) {
        if (res.status === 403) setNeedsPin(true);
        showToast(data.error ?? "刪除/停賣失敗 (需要 L4+ 權限)", true);
        return;
      }
      setNeedsPin(false);
      showToast(
        data.mode === "deleted"
          ? `已永久刪除無交易記錄貨品 ${data.barcode ?? barcode}`
          : `貨品 ${data.barcode ?? barcode} 已有歷史單據，已設為「停賣」並從 POS 按鈕移除`,
      );
      if (data.mode === "deleted") {
        resetProductForm(c1);
      } else {
        setActive(false);
      }
      await loadProducts(q, filterC1, filterC1s1, filterActive, page);
      await loadCategoriesAndMenus();
      await onCatalogChanged?.();
    } finally {
      setBusy(false);
    }
  }

  function selectCategoryRow(cat: CategoryItem) {
    setSelectedCatC1(cat.legacyC1);
    setCatFormId(cat.id);
    setCatFormC1(String(cat.legacyC1));
    setCatFormZh(cat.nameZh);
    setCatFormEn(cat.nameEn);
    setCatFormSort(String(cat.sortOrder));
    setCatFormShowInPos(Boolean(cat.posMenu));
    // Reset subcategory form for the newly selected main category
    setSubFormId(null);
    setSubFormKy("");
    setSubFormZh("");
    setSubFormEn("");
    setSubFormSort("0");
  }

  async function handleSaveCategory(e: React.FormEvent) {
    e.preventDefault();
    if (!catFormZh.trim()) return;
    const res = await postCategoryAction({
      action: "upsert_category",
      id: catFormId ?? undefined,
      legacyC1: catFormC1.trim() !== "" ? Number(catFormC1) : undefined,
      nameZh: catFormZh.trim(),
      nameEn: catFormEn.trim() || catFormZh.trim(),
      sortOrder: catFormSort.trim() !== "" ? Number(catFormSort) : undefined,
      showInPosMenu: catFormShowInPos,
    });
    if (res) {
      if (res.legacyC1 !== undefined) {
        setSelectedCatC1(res.legacyC1);
        setCatFormC1(String(res.legacyC1));
      }
      if (res.id) setCatFormId(res.id);
      showToast(`已儲存主分類：${catFormZh.trim()}`);
    }
  }

  async function handleDeleteCategory(cat: CategoryItem) {
    const res = await postCategoryAction({
      action: "delete_category",
      id: cat.id,
      legacyC1: cat.legacyC1,
    });
    if (res) {
      setCatFormId(null);
      setCatFormC1("");
      setCatFormZh("");
      setCatFormEn("");
      showToast(`已刪除主分類：${cat.nameZh}`);
    }
  }

  async function handleMoveCategory(cat: CategoryItem, dir: -1 | 1) {
    const idx = categories.findIndex((c) => c.id === cat.id);
    const swapIdx = idx + dir;
    if (idx < 0 || swapIdx < 0 || swapIdx >= categories.length) return;
    const other = categories[swapIdx]!;
    const aSort = cat.sortOrder === other.sortOrder ? idx + dir : other.sortOrder;
    const bSort = cat.sortOrder === other.sortOrder ? idx : cat.sortOrder;
    await postCategoryAction({
      action: "upsert_category",
      id: cat.id,
      legacyC1: cat.legacyC1,
      nameZh: cat.nameZh,
      nameEn: cat.nameEn,
      sortOrder: aSort,
      showInPosMenu: Boolean(cat.posMenu),
    });
    await postCategoryAction({
      action: "upsert_category",
      id: other.id,
      legacyC1: other.legacyC1,
      nameZh: other.nameZh,
      nameEn: other.nameEn,
      sortOrder: bSort,
      showInPosMenu: Boolean(other.posMenu),
    });
  }

  async function handleSaveSubcategory(e: React.FormEvent) {
    e.preventDefault();
    if (selectedCatC1 === null || !subFormZh.trim()) return;
    const res = await postCategoryAction({
      action: "upsert_subcategory",
      id: subFormId ?? undefined,
      legacyC1: selectedCatC1,
      legacyC1s1: subFormKy.trim() !== "" ? Number(subFormKy) : undefined,
      nameZh: subFormZh.trim(),
      nameEn: subFormEn.trim() || subFormZh.trim(),
      sortOrder: subFormSort.trim() !== "" ? Number(subFormSort) : undefined,
    });
    if (res) {
      setSubFormId(null);
      setSubFormKy("");
      setSubFormZh("");
      setSubFormEn("");
      showToast(`已儲存副分類：${subFormZh.trim()}`);
    }
  }

  async function handleDeleteSubcategory(sub: SubcategoryItem) {
    const res = await postCategoryAction({
      action: "delete_subcategory",
      id: sub.id,
    });
    if (res) {
      showToast(`已刪除副分類：${sub.nameZh}`);
    }
  }

  // Search products inside slot modal
  useEffect(() => {
    if (!slotModal || slotModal.mode !== "existing") return;
    let cancelled = false;
    fetch(`/api/products?q=${encodeURIComponent(slotModal.existingQuery)}&page=1&pageSize=20&active=active`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { items?: ProductRow[] } | null) => {
        if (!cancelled && Array.isArray(data?.items)) setSlotSearchItems(data.items);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [slotModal?.mode, slotModal?.existingQuery]);

  async function handleConfirmSlotSave() {
    if (!slotModal || !builderMenu) return;
    if (slotModal.mode === "existing") {
      if (!slotModal.selectedProduct) {
        showToast("請先點選一件貨品", true);
        return;
      }
      const res = await postCategoryAction({
        action: "upsert_pos_button",
        menuId: builderMenu.id,
        productId: slotModal.selectedProduct.id,
        sku: slotModal.selectedProduct.sku,
        ft: builderFt,
        bli: slotModal.slot,
        labelZh: slotModal.labelZh.trim() || slotModal.selectedProduct.nameZh,
        labelEn: slotModal.labelEn.trim() || slotModal.selectedProduct.nameEn,
        colorHex: slotModal.colorHex || null,
      });
      if (res) {
        showToast(`已更新位置 #${slotModal.slot} 按鈕`);
        setSlotModal(null);
      }
      return;
    }

    // Create new product and immediately mount to button slot
    if (!slotModal.newSku.trim() || !slotModal.newNameZh.trim()) {
      showToast("請填寫新貨品編碼 (SKU) 及中文名稱", true);
      return;
    }
    setBusy(true);
    try {
      const targetC1 = builderMenu.legacyC1 ?? 5;
      const res = await fetch("/api/products", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          barcode: slotModal.newSku.trim(),
          ubc: slotModal.newUbc.trim(),
          nameZh: slotModal.newNameZh.trim(),
          nameEn: slotModal.newNameEn.trim() || slotModal.newNameZh.trim(),
          legacyC1: targetC1,
          legacyC1s1: builderFt,
          sellPriceHkd: Number(slotModal.newPrice || 0),
          managerPin: managerPin.trim() || undefined,
          assignPosButton: {
            menuId: builderMenu.id,
            ft: builderFt,
            bli: slotModal.slot,
            labelZh: slotModal.labelZh.trim() || slotModal.newNameZh.trim(),
            labelEn: slotModal.labelEn.trim() || slotModal.newNameEn.trim() || slotModal.newNameZh.trim(),
            colorHex: slotModal.colorHex || null,
          },
        }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok) {
        if (res.status === 403) setNeedsPin(true);
        showToast(data.error ?? "新增貨品並建立按鈕失敗", true);
        return;
      }
      setNeedsPin(false);
      showToast(`已建立新貨品 ${slotModal.newSku.trim()} 並加入位置 #${slotModal.slot}`);
      setSlotModal(null);
      await loadCategoriesAndMenus();
      await loadProducts(q, filterC1, filterC1s1, filterActive, page);
      await onCatalogChanged?.();
    } finally {
      setBusy(false);
    }
  }

  const labelPrice = fixedPrice.trim() !== "" ? Number(fixedPrice) : Number(price || 0);

  function getTomorrowHktIso() {
    const d = new Date(Date.now() + 8 * 3600_000 + 86_400_000);
    return d.toISOString().slice(0, 10);
  }

  async function handleExportProductsExcel() {
    setBusy(true);
    try {
      const res = await fetch("/api/erun-maint?section=products_export");
      const data = (await res.json()) as { items?: Array<Record<string, unknown>>; error?: string };
      if (!res.ok || !Array.isArray(data.items)) {
        showToast(data.error ?? "匯出貨品失敗 (需要 L4+ 權限)", true);
        return;
      }
      downloadExcelFile("products-master.xlsx", [
        ["Barcode", "UBC", "NameZh", "NameEn", "C1", "C1S1", "C2", "C3", "SellPrice", "ShelfLocation", "ScheduledPrice", "ScheduledDate", "Brand", "Color", "Size", "Remarks"],
        ...data.items.map((it) => [
          String(it.barcode ?? ""),
          String(it.ubc ?? ""),
          String(it.nameZh ?? ""),
          String(it.nameEn ?? ""),
          Number(it.legacyC1 ?? 0),
          Number(it.legacyC1s1 ?? 0),
          Number(it.legacyC2 ?? 0),
          Number(it.legacyC3 ?? 0),
          Number(it.sellPrice ?? 0),
          String(it.shelfLocation ?? ""),
          it.scheduledPrice !== null && it.scheduledPrice !== undefined ? Number(it.scheduledPrice) : "",
          String(it.scheduledPriceDate ?? ""),
          String(it.brand ?? ""),
          String(it.colorName ?? ""),
          String(it.sizeName ?? ""),
          String(it.remarks ?? ""),
        ]),
      ]);
      showToast(`已匯出 ${data.items.length} 項貨品至 Excel`);
    } finally {
      setBusy(false);
    }
  }

  function handleDownloadProductTemplate() {
    downloadExcelFile("products-import-template.xlsx", [
      ["Barcode", "UBC", "NameZh", "NameEn", "C1", "C1S1", "C2", "C3", "SellPrice", "ShelfLocation", "ScheduledPrice", "ScheduledDate", "Brand", "Color", "Size", "Remarks"],
      ["SAMPLE-SKU-01", "SAMPLE-UBC-01", "範例豎琴配件", "Sample Harp Accessory", 1, 0, 0, 0, 180, "A1-02", 195, getTomorrowHktIso(), "Bow Brand", "Gold", "M", "匯入範例列"],
    ]);
    showToast("已下載貨品匯入範本 Excel");
  }

  async function handleImportProductsExcel(file: File | null) {
    if (!file) return;
    setBusy(true);
    try {
      const buf = await file.arrayBuffer();
      const rows = await parseExcelXlsxBytes(buf);
      if (rows.length < 2) {
        showToast("Excel 檔案資料不足", true);
        return;
      }
      const payloadRows = rows
        .slice(1)
        .map((r) => {
          const spRaw = (r[10] ?? "").trim();
          const sdRaw = (r[11] ?? "").trim();
          return {
            barcode: (r[0] ?? "").trim(),
            ubc: (r[1] ?? "").trim() || undefined,
            nameZh: (r[2] ?? "").trim(),
            nameEn: (r[3] ?? "").trim() || undefined,
            legacyC1: r[4] !== undefined && r[4] !== "" ? Number(r[4]) : undefined,
            legacyC1s1: r[5] !== undefined && r[5] !== "" ? Number(r[5]) : undefined,
            legacyC2: r[6] !== undefined && r[6] !== "" ? Number(r[6]) : undefined,
            legacyC3: r[7] !== undefined && r[7] !== "" ? Number(r[7]) : undefined,
            sellPriceHkd: r[8] !== undefined && r[8] !== "" ? Number(r[8]) : undefined,
            shelfLocation: (r[9] ?? "").trim() || undefined,
            scheduledPriceHkd: spRaw !== "" && Number.isFinite(Number(spRaw)) ? Number(spRaw) : undefined,
            scheduledPriceDate: sdRaw || undefined,
            brand: (r[12] ?? "").trim() || undefined,
            colorName: (r[13] ?? "").trim() || undefined,
            sizeName: (r[14] ?? "").trim() || undefined,
            remarks: (r[15] ?? "").trim() || undefined,
          };
        })
        .filter((r) => r.barcode && r.nameZh);
      if (payloadRows.length === 0) {
        showToast("沒有可匯入的有效貨品列 (需要 Barcode 及 NameZh)", true);
        return;
      }
      const res = await fetch("/api/erun-maint", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "bulk_import_products", rows: payloadRows }),
      });
      const data = (await res.json()) as { created?: number; updated?: number; skipped?: number; error?: string };
      if (!res.ok) {
        showToast(data.error ?? "匯入貨品失敗 (需要 L4+ 權限)", true);
        return;
      }
      showToast(`已匯入貨品 Excel：新增 ${data.created ?? 0} 筆，更新 ${data.updated ?? 0} 筆，略過 ${data.skipped ?? 0} 筆`);
      await loadProducts(q, filterC1, filterC1s1, filterActive, page);
    } finally {
      setBusy(false);
      if (importProductFileRef.current) importProductFileRef.current.value = "";
    }
  }

  async function handleApplyScheduledPrices() {
    setBusy(true);
    try {
      const res = await fetch("/api/erun-maint", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "apply_scheduled_prices" }),
      });
      const data = (await res.json()) as { appliedCount?: number; error?: string };
      if (!res.ok) {
        showToast(data.error ?? "套用已到期新售價失敗 (需要 L4+ 權限)", true);
        return;
      }
      showToast(`已套用到期新售價：共更新 ${data.appliedCount ?? 0} 項貨品`);
      await loadProducts(q, filterC1, filterC1s1, filterActive, page);
    } finally {
      setBusy(false);
    }
  }

  async function handleBulkAdjustPrices() {
    const val = Number(batchAdjustValue);
    if (!Number.isFinite(val)) {
      showToast("請輸入有效調價數值", true);
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/erun-maint", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "bulk_adjust_prices",
          categoryC1: batchAdjustC1 !== "" ? Number(batchAdjustC1) : undefined,
          mode: batchAdjustMode,
          value: val,
          effectiveDate: batchAdjustMode === "schedule_percent" ? batchAdjustDate : undefined,
        }),
      });
      const data = (await res.json()) as { affectedRows?: number; error?: string };
      if (!res.ok) {
        showToast(data.error ?? "分類批量調價失敗 (需要 L4+ 權限)", true);
        return;
      }
      showToast(`已完成分類批量調價：共影響 ${data.affectedRows ?? 0} 項貨品`);
      setBatchAdjustOpen(false);
      await loadProducts(q, filterC1, filterC1s1, filterActive, page);
    } finally {
      setBusy(false);
    }
  }

  const shell = (
    <div
      className={
        embedded
          ? "space-y-4"
          : "flex h-[90vh] w-[96vw] max-w-[1360px] flex-col overflow-hidden border-2 border-[#0a246a] bg-[#f4f6f9] text-slate-900 shadow-2xl"
      }
    >
      {/* Header / Tab Bar */}
      <div
        className={
          embedded
            ? "flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-xs print:hidden"
            : "flex flex-wrap items-center justify-between gap-2 border-b border-[#0a246a] bg-[#0a246a] px-4 py-2 text-white print:hidden"
        }
      >
        <div className="flex flex-wrap items-center gap-2">
          <h1 className={embedded ? "text-base font-bold text-slate-900" : "text-sm font-bold text-white"}>
            {tab === "products"
              ? "Catalog Masters · 貨品 / 分類 / POS 按鈕整合管理"
              : tab === "categories"
                ? "主分類 & 副分類管理 (POS 分類)"
                : "POS 右面按鈕排版 (自定義加減貨品 & 按鈕分類)"}
          </h1>
          <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-0.5 text-xs">
            {(
              [
                ["products", "1. 貨品管理 (Maint)"],
                ["categories", "2. 主分類 & 副分類"],
                ["pos_buttons", "3. POS 右面按鈕排版"],
                ["batch_labels", "4. 批量條碼標籤 (Batch Labels)"],
              ] as Array<[CatalogTab, string]>
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                onClick={() => setTab(k)}
                className={`rounded-md px-3 py-1 font-semibold transition ${
                  tab === k
                    ? "bg-slate-900 text-white shadow-xs"
                    : "text-slate-700 hover:bg-slate-200"
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>
        <div className="flex items-center gap-2 text-xs">
          {needsPin ? (
            <label className="flex items-center gap-1 rounded bg-amber-100 px-2 py-1 text-amber-900">
              <span>經理 PIN:</span>
              <input
                type="password"
                value={managerPin}
                onChange={(e) => setManagerPin(e.target.value)}
                placeholder="L4+ PIN"
                className="w-20 rounded border border-amber-400 bg-white px-1.5 py-0.5 font-mono text-xs text-black"
              />
            </label>
          ) : null}
          {!embedded && onClose ? (
            <button
              type="button"
              onClick={onClose}
              className="rounded border border-white/60 bg-white/10 px-3 py-1 font-bold text-white hover:bg-white/25"
            >
              離開
            </button>
          ) : null}
        </div>
      </div>

      {/* Feedback Banner */}
      {msg ? (
        <div
          className={`mx-auto w-full rounded-lg border px-3 py-2 text-xs font-medium print:hidden ${
            msgIsError
              ? "border-red-300 bg-red-50 text-red-800"
              : "border-emerald-300 bg-emerald-50 text-emerald-800"
          } ${embedded ? "" : "mx-4 mt-2 w-auto"}`}
        >
          {msg}
        </div>
      ) : null}

      <div className={embedded ? "space-y-6" : "min-h-0 flex-1 overflow-auto p-4"}>
        {/* ═══ TAB 1: PRODUCTS (Maint3.0 parity) ═══ */}
        {tab === "products" ? (
          <div className="space-y-6">
            <div className="grid gap-5 lg:grid-cols-12 print:hidden">
              <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs lg:col-span-7">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-sm font-bold text-slate-900">貨品列表 (`ProductOnSale`)</div>
                    <div className="text-xs text-slate-500">
                      Total {total.toLocaleString()} SKUs · Page {loadedPage}/{pageCount}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <select
                      aria-label="Filter Category"
                      value={filterC1}
                      onChange={(e) => {
                        setFilterC1(e.target.value);
                        setFilterC1s1("");
                        setPage(1);
                      }}
                      className="rounded-lg border border-slate-300 px-2 py-1.5 text-xs"
                    >
                      <option value="">全部主分類</option>
                      {categories.map((cat) => (
                        <option key={cat.legacyC1} value={cat.legacyC1}>
                          C1={cat.legacyC1} · {cat.nameZh || cat.nameEn}
                        </option>
                      ))}
                    </select>
                    {filterSubcatOptions.length > 0 ? (
                      <select
                        aria-label="Filter Subcategory"
                        value={filterC1s1}
                        onChange={(e) => {
                          setFilterC1s1(e.target.value);
                          setPage(1);
                        }}
                        className="rounded-lg border border-slate-300 px-2 py-1.5 text-xs"
                      >
                        <option value="">全部副分類</option>
                        {filterSubcatOptions.map((sub) => (
                          <option key={sub.id} value={sub.legacyC1s1}>
                            {sub.legacyC1s1}: {sub.nameZh || sub.nameEn}
                          </option>
                        ))}
                      </select>
                    ) : null}
                    <select
                      aria-label="Filter Status"
                      value={filterActive}
                      onChange={(e) => {
                        setFilterActive(e.target.value as "all" | "active" | "inactive");
                        setPage(1);
                      }}
                      className="rounded-lg border border-slate-300 px-2 py-1.5 text-xs"
                    >
                      <option value="all">全部狀態</option>
                      <option value="active">運賣中</option>
                      <option value="inactive">已停賣</option>
                    </select>
                    <select
                      aria-label="Filter Composer C2"
                      value={filterC2}
                      onChange={(e) => {
                        setFilterC2(e.target.value);
                        setPage(1);
                      }}
                      className="max-w-[130px] rounded-lg border border-slate-300 px-2 py-1.5 text-xs"
                    >
                      <option value="">全部作曲家 (C2)</option>
                      {c2List.filter((i) => i.legacyKey !== 0).map((i) => (
                        <option key={i.id} value={String(i.legacyKey)}>
                          {i.nameZh || i.nameEn}
                        </option>
                      ))}
                    </select>
                    <select
                      aria-label="Filter Publisher C3"
                      value={filterC3}
                      onChange={(e) => {
                        setFilterC3(e.target.value);
                        setPage(1);
                      }}
                      className="max-w-[130px] rounded-lg border border-slate-300 px-2 py-1.5 text-xs"
                    >
                      <option value="">全部出版社 (C3)</option>
                      {c3List.filter((i) => i.legacyKey !== 0).map((i) => (
                        <option key={i.id} value={String(i.legacyKey)}>
                          {i.nameZh || i.nameEn}
                        </option>
                      ))}
                    </select>
                    <AutoSuggestInput
                      theme="modern"
                      type="search"
                      name="productCatalogSearch"
                      autoComplete="on"
                      suggestKind="product"
                      historyKey="bo_prod_search"
                      value={q}
                      onChange={(e) => {
                        setQ(e.target.value);
                        setPage(1);
                      }}
                      placeholder="Search SKU / UBC / name..."
                      className="w-48 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
                    />
                  </div>
                </div>

                {/* eRunMaint Bulk Excel & Scheduled Price Action Bar (KY=59) */}
                <div className="mt-2.5 flex flex-wrap items-center gap-1.5 border-t border-slate-100 pt-2.5 text-xs">
                  <input
                    ref={importProductFileRef}
                    type="file"
                    accept=".xlsx,.txt,.tsv"
                    className="hidden"
                    onChange={(e) => void handleImportProductsExcel(e.target.files?.[0] ?? null)}
                  />
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleExportProductsExcel()}
                    className="rounded border border-emerald-300 bg-emerald-50 px-2 py-1 font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-40"
                  >
                    匯出全部貨品 Excel
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadProductTemplate}
                    className="rounded border border-slate-300 bg-white px-2 py-1 font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    下載貨品範本 Excel
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => importProductFileRef.current?.click()}
                    className="rounded border border-indigo-300 bg-indigo-50 px-2 py-1 font-semibold text-indigo-800 hover:bg-indigo-100 disabled:opacity-40"
                  >
                    匯入貨品 Excel
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleApplyScheduledPrices()}
                    className="rounded border border-amber-300 bg-amber-50 px-2 py-1 font-semibold text-amber-800 hover:bg-amber-100 disabled:opacity-40"
                  >
                    套用已到期新售價
                  </button>
                  <button
                    type="button"
                    onClick={() => setBatchAdjustOpen((v) => !v)}
                    className="rounded border border-purple-300 bg-purple-50 px-2 py-1 font-semibold text-purple-800 hover:bg-purple-100"
                  >
                    分類批量調價 (新價明日生效)
                  </button>
                </div>

                {batchAdjustOpen ? (
                  <div className="mt-2 flex flex-wrap items-end gap-2 rounded-lg border border-purple-200 bg-purple-50/70 p-2.5 text-xs">
                    <div>
                      <label className="block text-[10px] font-semibold text-purple-900">主分類 C1</label>
                      <select
                        value={batchAdjustC1}
                        onChange={(e) => setBatchAdjustC1(e.target.value)}
                        className="mt-0.5 rounded border border-purple-300 bg-white px-2 py-1"
                      >
                        <option value="">全部分類</option>
                        {categories.map((cat) => (
                          <option key={cat.legacyC1} value={String(cat.legacyC1)}>
                            {cat.legacyC1} · {cat.nameZh || cat.nameEn}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[10px] font-semibold text-purple-900">調價模式</label>
                      <select
                        value={batchAdjustMode}
                        onChange={(e) => setBatchAdjustMode(e.target.value as "schedule_percent" | "percent" | "amount")}
                        className="mt-0.5 rounded border border-purple-300 bg-white px-2 py-1"
                      >
                        <option value="schedule_percent">預約新價百分比 (%)</option>
                        <option value="percent">即時調整百分比 (%)</option>
                        <option value="amount">即時固定加減 (HK$)</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-[10px] font-semibold text-purple-900">數值 (+/-)</label>
                      <input
                        type="number"
                        step="0.01"
                        value={batchAdjustValue}
                        onChange={(e) => setBatchAdjustValue(e.target.value)}
                        className="mt-0.5 w-20 rounded border border-purple-300 bg-white px-2 py-1 font-mono"
                      />
                    </div>
                    {batchAdjustMode === "schedule_percent" ? (
                      <div>
                        <label className="block text-[10px] font-semibold text-purple-900">生效日期</label>
                        <input
                          type="date"
                          value={batchAdjustDate}
                          onChange={(e) => setBatchAdjustDate(e.target.value)}
                          className="mt-0.5 rounded border border-purple-300 bg-white px-2 py-1 font-mono"
                        />
                      </div>
                    ) : null}
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleBulkAdjustPrices()}
                      className="rounded bg-purple-700 px-3 py-1 font-semibold text-white hover:bg-purple-800 disabled:opacity-40"
                    >
                      執行調價
                    </button>
                  </div>
                ) : null}

                <div className="mt-3 max-h-[540px] overflow-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="sticky top-0 bg-white">
                      <tr className="border-b border-slate-200 text-slate-500">
                        <th className="py-2 pr-2">SKU</th>
                        <th className="py-2 pr-2">UBC</th>
                        <th className="py-2 pr-2">Name</th>
                        <th className="py-2 pr-2">Color</th>
                        <th className="py-2 pr-2">C1</th>
                        <th className="py-2 pr-2 text-right">Sell Price</th>
                        <th className="py-2 pr-2 text-right">Fixed</th>
                        <th className="py-2 pr-2 text-right">Avg Cost</th>
                        <th className="py-2">狀態</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {items.map((p) => (
                        <tr
                          key={p.sku}
                          onClick={() => populateProductForm(p)}
                          className={`cursor-pointer ${
                            barcode === p.sku ? "bg-indigo-50" : "hover:bg-slate-50"
                          } ${p.active ? "" : "opacity-55"}`}
                        >
                          <td className="py-1.5 pr-2 font-mono font-semibold">{p.sku}</td>
                          <td className="py-1.5 pr-2 font-mono text-slate-500">{p.ubc || "-"}</td>
                          <td className="py-1.5 pr-2">{p.nameZh || p.nameEn}</td>
                          <td className="py-1.5 pr-2 text-slate-600">{p.colorName || "-"}</td>
                          <td className="py-1.5 pr-2 font-mono">{p.categoryC1}</td>
                          <td className="py-1.5 pr-2 text-right font-mono">{formatHkd(p.unitPriceHkd)}</td>
                          <td className="py-1.5 pr-2 text-right font-mono text-amber-700">
                            {p.fixedPriceHkd !== null ? formatHkd(p.fixedPriceHkd) : "-"}
                          </td>
                          <td className="py-1.5 pr-2 text-right font-mono text-slate-500">
                            {formatHkd(p.avgCostHkd)}
                          </td>
                          <td className="py-1.5">
                            <span
                              className={`inline-block whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                                p.active
                                  ? "bg-emerald-50 text-emerald-700"
                                  : "bg-slate-200 text-slate-600"
                              }`}
                            >
                              {p.active ? "運賣中" : "停賣"}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="mt-3 flex items-center justify-between border-t border-slate-100 pt-3 text-xs">
                  <span className="text-slate-500">
                    Showing page {loadedPage} of {pageCount} ({total} products)
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={page <= 1}
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                      className="rounded border border-slate-300 px-3 py-1 hover:bg-slate-50 disabled:opacity-40"
                    >
                      Prev
                    </button>
                    <button
                      type="button"
                      disabled={page >= pageCount}
                      onClick={() => setPage((p) => Math.min(pageCount, p + 1))}
                      className="rounded border border-slate-300 px-3 py-1 hover:bg-slate-50 disabled:opacity-40"
                    >
                      Next
                    </button>
                  </div>
                </div>
              </section>

              <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs lg:col-span-5">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-sm font-bold text-slate-900">
                    {editingProductId ? `修改貨品 · ${barcode}` : "新增貨品 (L4+)"}
                  </h2>
                  <button
                    type="button"
                    onClick={() => resetProductForm(c1)}
                    className="rounded-md border border-indigo-300 bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-indigo-700 hover:bg-indigo-100"
                  >
                    + 新增貨品
                  </button>
                </div>

                <form onSubmit={(e) => void handleSaveProduct(e)} className="mt-3 space-y-2.5 text-xs">
                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <label className="block font-medium text-slate-600">編碼 / SKU *</label>
                      <input
                        ref={barcodeInputRef}
                        name="productBarcode"
                        value={barcode}
                        onChange={(e) => setBarcode(e.target.value)}
                        className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1.5 font-mono"
                        required
                      />
                    </div>
                    <div>
                      <label className="block font-medium text-slate-600">條碼號 / UBC</label>
                      <input
                        name="productUbc"
                        value={ubc}
                        onChange={(e) => setUbc(e.target.value)}
                        className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1.5 font-mono"
                      />
                    </div>
                    <div>
                      <label className="block font-medium text-slate-600">最低存貨量</label>
                      <input
                        type="number"
                        min="0"
                        name="productMinStock"
                        value={minStock}
                        onChange={(e) => setMinStock(e.target.value)}
                        className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1.5 font-mono"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block font-medium text-slate-600">貨名 (本地/中文) *</label>
                    <input
                      name="productNameZh"
                      value={nameZh}
                      onChange={(e) => setNameZh(e.target.value)}
                      className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1.5"
                      required
                    />
                  </div>
                  <div>
                    <label className="block font-medium text-slate-600">貨名 (外/英文)</label>
                    <input
                      name="productNameEn"
                      value={nameEn}
                      onChange={(e) => setNameEn(e.target.value)}
                      className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1.5"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block font-medium text-slate-600">簡稱 (按鈕顯示)</label>
                      <input
                        name="productShortName"
                        value={shortName}
                        onChange={(e) => setShortName(e.target.value)}
                        className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1.5"
                      />
                    </div>
                    <div>
                      <label className="block font-medium text-slate-600">品牌</label>
                      <input
                        name="productBrand"
                        value={brand}
                        onChange={(e) => setBrand(e.target.value)}
                        className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1.5"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block font-medium text-slate-600">顏色</label>
                      <input
                        name="productColor"
                        value={colorName}
                        onChange={(e) => setColorName(e.target.value)}
                        className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1.5"
                      />
                    </div>
                    <div>
                      <label className="block font-medium text-slate-600">尺碼</label>
                      <input
                        name="productSize"
                        value={sizeName}
                        onChange={(e) => setSizeName(e.target.value)}
                        className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1.5"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <label className="block font-medium text-slate-600">主分類 (C1)</label>
                      <select
                        name="productCategoryC1"
                        value={c1}
                        onChange={(e) => {
                          setC1(e.target.value);
                          setC1s1("0");
                        }}
                        className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1.5"
                      >
                        {!categories.some((cat) => String(cat.legacyC1) === c1) ? (
                          <option value={c1}>C1={c1}</option>
                        ) : null}
                        {categories.map((cat) => (
                          <option key={cat.legacyC1} value={cat.legacyC1}>
                            {cat.legacyC1} · {cat.nameZh || cat.nameEn}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block font-medium text-slate-600">副分類 (C1S1)</label>
                      <select
                        name="productCategoryC1s1"
                        value={c1s1}
                        onChange={(e) => setC1s1(e.target.value)}
                        className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1.5"
                      >
                        {formSubcatOptions.length === 0 ? (
                          <option value="0">0 · 預設</option>
                        ) : (
                          formSubcatOptions.map((sc) => (
                            <option key={sc.id} value={sc.legacyC1s1}>
                              {sc.legacyC1s1} · {sc.nameZh || sc.nameEn}
                            </option>
                          ))
                        )}
                        {formSubcatOptions.length > 0 &&
                        !formSubcatOptions.some((sc) => String(sc.legacyC1s1) === c1s1) ? (
                          <option value={c1s1}>{c1s1}</option>
                        ) : null}
                      </select>
                    </div>
                    <div>
                      <label className="block font-medium text-slate-600">單位</label>
                      <select
                        name="productUnitId"
                        value={unitId}
                        onChange={(e) => setUnitId(e.target.value)}
                        className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1.5"
                      >
                        <option value="">(找不到 / 預設)</option>
                        {units.map((u) => (
                          <option key={u.id} value={u.id}>
                            {u.nameZh || u.nameEn}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block font-medium text-slate-600">作曲家 (C2 Composer)</label>
                      <select
                        name="productCategoryC2"
                        value={c2}
                        onChange={(e) => setC2(e.target.value)}
                        className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1.5"
                      >
                        <option value="0">0 · NA</option>
                        {c2List.filter((i) => i.legacyKey !== 0).map((i) => (
                          <option key={i.id} value={String(i.legacyKey)}>
                            {i.legacyKey} · {i.nameZh || i.nameEn}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block font-medium text-slate-600">出版社 (C3 Publisher)</label>
                      <select
                        name="productCategoryC3"
                        value={c3}
                        onChange={(e) => setC3(e.target.value)}
                        className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1.5"
                      >
                        <option value="0">0 · NA</option>
                        {c3List.filter((i) => i.legacyKey !== 0).map((i) => (
                          <option key={i.id} value={String(i.legacyKey)}>
                            {i.legacyKey} · {i.nameZh || i.nameEn}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block font-medium text-slate-600">售價 (HKD)</label>
                      <input
                        type="number"
                        step="0.01"
                        name="productSellPrice"
                        value={price}
                        onChange={(e) => setPrice(e.target.value)}
                        className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1.5 font-mono"
                      />
                    </div>
                    <div>
                      <label className="block font-medium text-slate-600">固定價 (HKD, 選填)</label>
                      <input
                        type="number"
                        step="0.01"
                        name="productFixedPrice"
                        value={fixedPrice}
                        onChange={(e) => setFixedPrice(e.target.value)}
                        placeholder="Optional"
                        className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1.5 font-mono"
                      />
                    </div>
                    <div>
                      <label className="block font-medium text-slate-600">採購價 (HKD)</label>
                      <input
                        type="number"
                        step="0.01"
                        name="productLastCost"
                        value={lastPurchaseCost}
                        onChange={(e) => setLastPurchaseCost(e.target.value)}
                        className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1.5 font-mono"
                      />
                    </div>
                    <div>
                      <label className="block font-medium text-slate-600">
                        平均成本 (HKD) · 毛利 <span className="text-emerald-700">{marginPct}%</span>
                      </label>
                      <input
                        type="number"
                        step="0.01"
                        name="productAvgCost"
                        value={avgCost}
                        onChange={(e) => setAvgCost(e.target.value)}
                        className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1.5 font-mono"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <label className="block font-medium text-slate-600">貨架位置 (LOC)</label>
                      <input
                        name="productShelfLocation"
                        value={shelfLocation}
                        onChange={(e) => setShelfLocation(e.target.value)}
                        placeholder="e.g. A1-02"
                        className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1.5 font-mono"
                      />
                    </div>
                    <div>
                      <label className="block font-medium text-slate-600">預設新售價 (NSEP)</label>
                      <input
                        type="number"
                        step="0.01"
                        name="productScheduledPrice"
                        value={scheduledPrice}
                        onChange={(e) => setScheduledPrice(e.target.value)}
                        placeholder="選填"
                        className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1.5 font-mono"
                      />
                    </div>
                    <div>
                      <div className="flex items-center justify-between font-medium text-slate-600">
                        <label htmlFor="productScheduledPriceDate">生效日期</label>
                        <button
                          type="button"
                          onClick={() => setScheduledPriceDate(getTomorrowHktIso())}
                          className="text-[10px] font-semibold text-indigo-600 hover:underline"
                        >
                          設為明日
                        </button>
                      </div>
                      <input
                        id="productScheduledPriceDate"
                        type="date"
                        name="productScheduledPriceDate"
                        value={scheduledPriceDate}
                        onChange={(e) => setScheduledPriceDate(e.target.value)}
                        className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1.5 font-mono"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block font-medium text-slate-600">備註</label>
                    <input
                      name="productRemarks"
                      value={remarks}
                      onChange={(e) => setRemarks(e.target.value)}
                      className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1.5"
                    />
                  </div>

                  <div className="flex flex-wrap items-center gap-4 pt-0.5">
                    <label className="flex items-center gap-1.5 text-slate-700">
                      <input
                        type="checkbox"
                        checked={active}
                        onChange={(e) => setActive(e.target.checked)}
                      />
                      運賣中 (Active)
                    </label>
                    <label className="flex items-center gap-1.5 text-slate-700">
                      <input
                        type="checkbox"
                        checked={allowItemDiscount}
                        onChange={(e) => setAllowItemDiscount(e.target.checked)}
                      />
                      Allow Item Discount
                    </label>
                    <label className="flex items-center gap-1.5 text-slate-700">
                      <input
                        type="checkbox"
                        checked={excludeFromCrmBonus}
                        onChange={(e) => setExcludeFromCrmBonus(e.target.checked)}
                      />
                      Exclude from CRM Bonus
                    </label>
                  </div>

                  <div className="grid grid-cols-2 gap-2 pt-1">
                    <button
                      type="submit"
                      disabled={busy}
                      className="col-span-2 rounded-lg bg-slate-900 py-2 font-semibold text-white hover:bg-slate-800 disabled:opacity-40"
                    >
                      Save Product
                    </button>
                    <button
                      type="button"
                      disabled={!barcode.trim()}
                      onClick={() => {
                        const targetMenu =
                          retailMenus.find((m) => m.legacyC1 === Number(c1)) ?? retailMenus[0] ?? null;
                        if (targetMenu) {
                          setBuilderMenuId(targetMenu.id);
                          setBuilderFt(Number(c1s1 || 0));
                          setSlotModal({
                            slot: 1,
                            mode: "existing",
                            existingQuery: barcode,
                            selectedProduct: {
                              id: editingProductId ?? undefined,
                              sku: barcode,
                              nameZh,
                              nameEn,
                              unitPriceHkd: Number(price || 0),
                            },
                            labelZh: shortName || nameZh,
                            labelEn: shortName || nameEn || nameZh,
                            colorHex: "",
                            newSku: "",
                            newUbc: "",
                            newNameZh: "",
                            newNameEn: "",
                            newPrice: "0",
                          });
                        }
                        setTab("pos_buttons");
                      }}
                      className="rounded-lg border border-indigo-300 bg-indigo-50 py-1.5 font-semibold text-indigo-700 hover:bg-indigo-100 disabled:opacity-40"
                    >
                      加入 POS 快捷按鈕
                    </button>
                    <button
                      type="button"
                      disabled={busy || (!editingProductId && !barcode.trim())}
                      onClick={() => void handleDeleteProduct()}
                      className="rounded-lg border border-red-300 bg-red-50 py-1.5 font-semibold text-red-700 hover:bg-red-100 disabled:opacity-40"
                    >
                      刪除 / 停賣
                    </button>
                    <button
                      type="button"
                      disabled={!barcode.trim()}
                      onClick={() => setShowLabelPreview((v) => !v)}
                      className="col-span-2 rounded-lg border border-slate-300 bg-white py-1.5 font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-40"
                    >
                      列印條碼標籤 (Barcode Label)
                    </button>
                  </div>
                </form>
              </section>
            </div>

            {showLabelPreview && barcode.trim() ? (
              <section
                role="dialog"
                aria-label="條碼標籤預覽"
                className="rounded-xl border border-slate-300 bg-white p-5 shadow-md print:border-0 print:p-0 print:shadow-none"
              >
                <div className="mb-4 flex flex-wrap items-center justify-between gap-2 print:hidden">
                  <h2 className="text-sm font-bold text-slate-900">
                    條碼標籤預覽 · {barcode} ({nameZh || nameEn})
                  </h2>
                  <div className="flex items-center gap-2 text-xs">
                    <label>
                      列印張數
                      <input
                        type="number"
                        min={1}
                        max={20}
                        value={labelQty}
                        onChange={(e) => setLabelQty(Math.min(20, Math.max(1, Number(e.target.value) || 1)))}
                        className="ml-2 w-16 rounded border border-slate-300 px-2 py-1 font-mono"
                      />
                    </label>
                    <button
                      type="button"
                      onClick={() => window.print()}
                      className="rounded-lg bg-slate-900 px-4 py-1.5 font-semibold text-white hover:bg-slate-800"
                    >
                      Print Label
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowLabelPreview(false)}
                      className="rounded-lg border border-slate-300 px-3 py-1.5 hover:bg-slate-50"
                    >
                      Close
                    </button>
                  </div>
                </div>

                <div className="grid gap-3 sm:grid-cols-2 md:grid-cols-4">
                  {Array.from({ length: labelQty }).map((_, idx) => (
                    <div key={idx} className="w-56 border border-dashed border-slate-400 bg-white p-3 text-center text-black">
                      <div className="text-[10px] font-bold tracking-wider">{labelBrand}</div>
                      <div className="mt-0.5 truncate text-xs font-semibold">{nameZh || nameEn || barcode}</div>
                      <div
                        className="mx-auto mt-2 h-10 w-44"
                        style={{
                          background:
                            "repeating-linear-gradient(90deg,#000 0,#000 2px,#fff 2px,#fff 4px,#000 4px,#000 5px,#fff 5px,#fff 7px)",
                        }}
                      />
                      <div className="mt-1 font-mono text-[11px] font-bold">
                        {barcode}
                        {ubc ? ` · ${ubc}` : ""}
                      </div>
                      <div className="mt-0.5 font-mono text-sm font-bold">{formatHkd(labelPrice)}</div>
                    </div>
                  ))}
                </div>
              </section>
            ) : null}
          </div>
        ) : null}

        {/* ═══ TAB 2: CATEGORIES & SUBCATEGORIES (eRun Backoffice Screenshot 2) ═══ */}
        {tab === "categories" ? (
          <div className="grid gap-5 lg:grid-cols-12">
            {/* Master: 主分類 */}
            <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs lg:col-span-7">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-bold text-slate-900">主分類 [{categories.length}]</h2>
                <button
                  type="button"
                  onClick={() => {
                    setCatFormId(null);
                    setCatFormC1("");
                    setCatFormZh("");
                    setCatFormEn("");
                    setCatFormSort(String(categories.length + 1));
                    setCatFormShowInPos(true);
                  }}
                  className="rounded-md border border-indigo-300 bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-indigo-700 hover:bg-indigo-100"
                >
                  + 新增主分類
                </button>
              </div>

              <div className="mt-3 max-h-[340px] overflow-auto border border-slate-200">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 bg-slate-50">
                    <tr className="border-b border-slate-200 text-slate-600">
                      <th className="px-2 py-1.5">編號 (KY)</th>
                      <th className="px-2 py-1.5">描述一 (D1L)</th>
                      <th className="px-2 py-1.5">描述二 (D2L)</th>
                      <th className="px-2 py-1.5 text-center">POS 按鈕</th>
                      <th className="px-2 py-1.5 text-right">貨品數</th>
                      <th className="px-2 py-1.5 text-right">排序 (SQ)</th>
                      <th className="px-2 py-1.5 text-right">調序</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {categories.map((cat, idx) => (
                      <tr
                        key={cat.id}
                        onClick={() => selectCategoryRow(cat)}
                        className={`cursor-pointer ${
                          selectedCatC1 === cat.legacyC1 ? "bg-blue-600 text-white" : "hover:bg-slate-50"
                        }`}
                      >
                        <td className="px-2 py-1.5 font-mono">{cat.legacyC1}</td>
                        <td className="px-2 py-1.5 font-medium">{cat.nameZh}</td>
                        <td className="px-2 py-1.5">{cat.nameEn}</td>
                        <td className="px-2 py-1.5 text-center">
                          {cat.posMenu ? (
                            <span
                              className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                                selectedCatC1 === cat.legacyC1
                                  ? "bg-white/25 text-white"
                                  : "bg-emerald-50 text-emerald-700"
                              }`}
                            >
                              已顯示 ({cat.posMenu.buttonCount})
                            </span>
                          ) : (
                            <span className="opacity-50">-</span>
                          )}
                        </td>
                        <td className="px-2 py-1.5 text-right font-mono">{cat.productCount ?? 0}</td>
                        <td className="px-2 py-1.5 text-right font-mono">{cat.sortOrder}</td>
                        <td
                          className="px-2 py-1.5 text-right"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="inline-flex gap-0.5">
                            <button
                              type="button"
                              disabled={idx === 0 || busy}
                              onClick={() => void handleMoveCategory(cat, -1)}
                              className="rounded border border-slate-300 bg-white px-1 text-[10px] text-black hover:bg-slate-100 disabled:opacity-30"
                            >
                              ↑
                            </button>
                            <button
                              type="button"
                              disabled={idx === categories.length - 1 || busy}
                              onClick={() => void handleMoveCategory(cat, 1)}
                              className="rounded border border-slate-300 bg-white px-1 text-[10px] text-black hover:bg-slate-100 disabled:opacity-30"
                            >
                              ↓
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <form onSubmit={(e) => void handleSaveCategory(e)} className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
                <div className="mb-2 font-bold text-slate-800">
                  {catFormId ? `修改主分類 (KY=${catFormC1})` : "新增主分類"}
                </div>
                <div className="grid grid-cols-4 gap-2">
                  <div>
                    <label className="block text-slate-600">編號 (KY)</label>
                    <input
                      type="number"
                      value={catFormC1}
                      disabled={catFormId !== null}
                      onChange={(e) => setCatFormC1(e.target.value)}
                      placeholder="自動"
                      className="mt-0.5 w-full rounded border border-slate-300 bg-white px-2 py-1 font-mono disabled:bg-slate-100"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-600">描述一 (中文)*</label>
                    <input
                      value={catFormZh}
                      onChange={(e) => setCatFormZh(e.target.value)}
                      required
                      className="mt-0.5 w-full rounded border border-slate-300 bg-white px-2 py-1"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-600">描述二 (英文)</label>
                    <input
                      value={catFormEn}
                      onChange={(e) => setCatFormEn(e.target.value)}
                      className="mt-0.5 w-full rounded border border-slate-300 bg-white px-2 py-1"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-600">排序 (SQ)</label>
                    <input
                      type="number"
                      value={catFormSort}
                      onChange={(e) => setCatFormSort(e.target.value)}
                      className="mt-0.5 w-full rounded border border-slate-300 bg-white px-2 py-1 font-mono"
                    />
                  </div>
                </div>
                <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                  <label className="flex items-center gap-1.5 font-medium text-slate-700">
                    <input
                      type="checkbox"
                      checked={catFormShowInPos}
                      onChange={(e) => setCatFormShowInPos(e.target.checked)}
                    />
                    顯示於 POS 右面按鈕欄
                  </label>
                  <div className="flex gap-2">
                    {catFormId && selectedCategoryObj ? (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleDeleteCategory(selectedCategoryObj)}
                        className="rounded border border-red-300 bg-red-50 px-3 py-1 font-semibold text-red-700 hover:bg-red-100"
                      >
                        刪除主分類
                      </button>
                    ) : null}
                    <button
                      type="submit"
                      disabled={busy}
                      className="rounded bg-slate-900 px-4 py-1 font-semibold text-white hover:bg-slate-800"
                    >
                      儲存主分類
                    </button>
                  </div>
                </div>
              </form>
            </section>

            {/* Detail: 副分類 */}
            <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs lg:col-span-5">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-bold text-slate-900">
                  副分類 -{" "}
                  {selectedCategoryObj
                    ? `${selectedCategoryObj.nameZh} [${selectedCategoryObj.subcategories?.length ?? 0}]`
                    : "請選擇主分類"}
                </h2>
                <button
                  type="button"
                  disabled={selectedCatC1 === null}
                  onClick={() => {
                    setSubFormId(null);
                    setSubFormKy("");
                    setSubFormZh("");
                    setSubFormEn("");
                    setSubFormSort(String((selectedCategoryObj?.subcategories?.length ?? 0)));
                  }}
                  className="rounded-md border border-indigo-300 bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-indigo-700 hover:bg-indigo-100 disabled:opacity-40"
                >
                  + 新增副分類
                </button>
              </div>

              <div className="mt-3 max-h-[340px] overflow-auto border border-slate-200">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 bg-slate-50">
                    <tr className="border-b border-slate-200 text-slate-600">
                      <th className="px-2 py-1.5">編號 (KY)</th>
                      <th className="px-2 py-1.5">描述一 (D1L)</th>
                      <th className="px-2 py-1.5">描述二 (D2L)</th>
                      <th className="px-2 py-1.5 text-right">貨品數</th>
                      <th className="px-2 py-1.5 text-right">排序</th>
                      <th className="px-2 py-1.5 text-right">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {(selectedCategoryObj?.subcategories ?? []).map((sc) => (
                      <tr
                        key={sc.id}
                        onClick={() => {
                          setSubFormId(sc.id);
                          setSubFormKy(String(sc.legacyC1s1));
                          setSubFormZh(sc.nameZh);
                          setSubFormEn(sc.nameEn);
                          setSubFormSort(String(sc.sortOrder));
                        }}
                        className={`cursor-pointer ${
                          subFormId === sc.id ? "bg-indigo-50" : "hover:bg-slate-50"
                        }`}
                      >
                        <td className="px-2 py-1.5 font-mono">{sc.legacyC1s1}</td>
                        <td className="px-2 py-1.5 font-medium">{sc.nameZh}</td>
                        <td className="px-2 py-1.5">{sc.nameEn}</td>
                        <td className="px-2 py-1.5 text-right font-mono">{sc.productCount ?? 0}</td>
                        <td className="px-2 py-1.5 text-right font-mono">{sc.sortOrder}</td>
                        <td className="px-2 py-1.5 text-right" onClick={(e) => e.stopPropagation()}>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleDeleteSubcategory(sc)}
                            className="rounded border border-red-200 bg-red-50 px-1.5 py-0.5 text-[10px] font-bold text-red-700 hover:bg-red-100"
                          >
                            刪除
                          </button>
                        </td>
                      </tr>
                    ))}
                    {(selectedCategoryObj?.subcategories?.length ?? 0) === 0 ? (
                      <tr>
                        <td colSpan={6} className="p-4 text-center text-slate-400">
                          此主分類尚未建立副分類
                        </td>
                      </tr>
                    ) : null}
                  </tbody>
                </table>
              </div>

              <form onSubmit={(e) => void handleSaveSubcategory(e)} className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
                <div className="mb-2 font-bold text-slate-800">
                  {subFormId ? `修改副分類 (KY=${subFormKy})` : "新增副分類"}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-slate-600">編號 (KY)</label>
                    <input
                      type="number"
                      value={subFormKy}
                      disabled={subFormId !== null}
                      onChange={(e) => setSubFormKy(e.target.value)}
                      placeholder="自動"
                      className="mt-0.5 w-full rounded border border-slate-300 bg-white px-2 py-1 font-mono disabled:bg-slate-100"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-600">排序 (SQ)</label>
                    <input
                      type="number"
                      value={subFormSort}
                      onChange={(e) => setSubFormSort(e.target.value)}
                      className="mt-0.5 w-full rounded border border-slate-300 bg-white px-2 py-1 font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-600">描述一 (中文)*</label>
                    <input
                      value={subFormZh}
                      onChange={(e) => setSubFormZh(e.target.value)}
                      required
                      disabled={selectedCatC1 === null}
                      className="mt-0.5 w-full rounded border border-slate-300 bg-white px-2 py-1"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-600">描述二 (英文)</label>
                    <input
                      value={subFormEn}
                      onChange={(e) => setSubFormEn(e.target.value)}
                      disabled={selectedCatC1 === null}
                      className="mt-0.5 w-full rounded border border-slate-300 bg-white px-2 py-1"
                    />
                  </div>
                </div>
                <div className="mt-2.5 flex justify-end">
                  <button
                    type="submit"
                    disabled={busy || selectedCatC1 === null}
                    className="rounded bg-slate-900 px-4 py-1 font-semibold text-white hover:bg-slate-800 disabled:opacity-40"
                  >
                    儲存副分類
                  </button>
                </div>
              </form>
            </section>

            {/* Secondary Categories: C2 作曲家 / C3 出版社 */}
            <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs lg:col-span-12">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <h2 className="text-sm font-bold text-slate-900">
                    另分類維護 · Category2 (作曲家) / Category3 (出版社)
                  </h2>
                  <div className="flex gap-1 rounded-lg bg-slate-100 p-0.5 text-xs">
                    <button
                      type="button"
                      onClick={() => {
                        setSecKind("C2");
                        setSecFormId(null);
                        setSecFormKey("");
                        setSecFormZh("");
                        setSecFormEn("");
                      }}
                      className={`rounded px-2.5 py-0.5 font-semibold ${secKind === "C2" ? "bg-slate-900 text-white" : "text-slate-700"}`}
                    >
                      C2 作曲家 ({c2List.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSecKind("C3");
                        setSecFormId(null);
                        setSecFormKey("");
                        setSecFormZh("");
                        setSecFormEn("");
                      }}
                      className={`rounded px-2.5 py-0.5 font-semibold ${secKind === "C3" ? "bg-slate-900 text-white" : "text-slate-700"}`}
                    >
                      C3 出版社 ({c3List.length})
                    </button>
                  </div>
                </div>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!secFormZh.trim()) return;
                    void fetch("/api/bos-admin", {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({
                        action: "upsert_secondary_category",
                        id: secFormId ?? undefined,
                        kind: secKind,
                        legacyKey: secFormKey.trim() !== "" ? Number(secFormKey) : undefined,
                        nameZh: secFormZh.trim(),
                        nameEn: secFormEn.trim() || secFormZh.trim(),
                        sortOrder: Number(secFormSort || 0),
                      }),
                    }).then(async (res) => {
                      const d = (await res.json()) as { error?: string };
                      if (!res.ok) return showToast(d.error ?? "儲存另分類失敗", true);
                      setSecFormId(null);
                      setSecFormKey("");
                      setSecFormZh("");
                      setSecFormEn("");
                      showToast(`已儲存 ${secKind}：${secFormZh.trim()}`);
                      await loadSecondaryCategories();
                    });
                  }}
                  className="flex flex-wrap items-center gap-1.5 text-xs"
                >
                  <input
                    type="number"
                    placeholder="Key(自動)"
                    value={secFormKey}
                    disabled={secFormId !== null}
                    onChange={(e) => setSecFormKey(e.target.value)}
                    className="w-20 rounded border border-slate-300 px-2 py-1 font-mono disabled:bg-slate-100"
                  />
                  <input
                    placeholder="名稱 (中文 / Composer)"
                    value={secFormZh}
                    onChange={(e) => setSecFormZh(e.target.value)}
                    required
                    className="w-44 rounded border border-slate-300 px-2 py-1"
                  />
                  <input
                    placeholder="English"
                    value={secFormEn}
                    onChange={(e) => setSecFormEn(e.target.value)}
                    className="w-40 rounded border border-slate-300 px-2 py-1"
                  />
                  <button
                    type="submit"
                    className="rounded bg-slate-900 px-3 py-1 font-semibold text-white hover:bg-slate-800"
                  >
                    {secFormId ? "更新" : "新增"}
                  </button>
                  {secFormId ? (
                    <button
                      type="button"
                      onClick={() => {
                        setSecFormId(null);
                        setSecFormKey("");
                        setSecFormZh("");
                        setSecFormEn("");
                      }}
                      className="rounded border border-slate-300 px-2 py-1"
                    >
                      取消
                    </button>
                  ) : null}
                </form>
              </div>
              <div className="mt-3 max-h-56 overflow-auto border border-slate-200">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 bg-slate-50">
                    <tr className="border-b border-slate-200 text-slate-600">
                      <th className="px-2 py-1">Key</th>
                      <th className="px-2 py-1">名稱 (ZH)</th>
                      <th className="px-2 py-1">English</th>
                      <th className="px-2 py-1 text-right">貨品數</th>
                      <th className="px-2 py-1 text-right">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {(secKind === "C2" ? c2List : c3List).map((item) => (
                      <tr
                        key={item.id}
                        onClick={() => {
                          setSecFormId(item.id);
                          setSecFormKey(String(item.legacyKey));
                          setSecFormZh(item.nameZh);
                          setSecFormEn(item.nameEn);
                          setSecFormSort(String(item.sortOrder));
                        }}
                        className={`cursor-pointer ${secFormId === item.id ? "bg-indigo-50" : "hover:bg-slate-50"}`}
                      >
                        <td className="px-2 py-1 font-mono">{item.legacyKey}</td>
                        <td className="px-2 py-1 font-medium">{item.nameZh}</td>
                        <td className="px-2 py-1 text-slate-600">{item.nameEn}</td>
                        <td className="px-2 py-1 text-right font-mono">{item.productCount ?? 0}</td>
                        <td className="px-2 py-1 text-right" onClick={(e) => e.stopPropagation()}>
                          {item.legacyKey !== 0 ? (
                            <button
                              type="button"
                              onClick={() => {
                                void fetch("/api/bos-admin", {
                                  method: "POST",
                                  headers: { "Content-Type": "application/json" },
                                  body: JSON.stringify({ action: "delete_secondary_category", id: item.id }),
                                }).then(async (res) => {
                                  const d = (await res.json()) as { error?: string };
                                  if (!res.ok) return showToast(d.error ?? "刪除失敗", true);
                                  showToast(`已刪除 ${secKind}：${item.nameZh}`);
                                  await loadSecondaryCategories();
                                });
                              }}
                              className="rounded border border-rose-200 bg-rose-50 px-1.5 py-0.5 text-[10px] font-bold text-rose-700"
                            >
                              刪除
                            </button>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        ) : null}

        {/* ═══ TAB 3: POS RIGHT-SIDE BUTTON LAYOUT BUILDER (Page 2) ═══ */}
        {tab === "pos_buttons" ? (
          <div className="grid gap-4 lg:grid-cols-12">
            {/* Left: Main button grid + sub-tabs */}
            <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs lg:col-span-9">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-2">
                <div>
                  <h2 className="text-sm font-bold text-slate-900">
                    {builderMenu ? `POS 按鈕分類：${builderMenu.titleZh}` : "尚未選擇分類"}
                  </h2>
                  <div className="text-xs text-slate-500">
                    點擊任意空位「+」可搜尋現有貨品或直接新增貨品；已填位置可點「改」修改或「−」移除。
                  </div>
                </div>
                <button
                  type="button"
                  disabled={!builderMenu}
                  onClick={() => {
                    const firstEmpty = builderSlots.find((s) => !s.item)?.slot ?? 1;
                    setSlotModal({
                      slot: firstEmpty,
                      mode: "existing",
                      existingQuery: "",
                      selectedProduct: null,
                      labelZh: "",
                      labelEn: "",
                      colorHex: "",
                      newSku: "",
                      newUbc: "",
                      newNameZh: "",
                      newNameEn: "",
                      newPrice: "0",
                    });
                  }}
                  className="rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-40"
                >
                  + 加貨品到此分頁
                </button>
              </div>

              {/* Sub-category tabs row with [+] [-] */}
              <div className="mt-3 flex flex-wrap items-center gap-1 border-b border-slate-200 pb-2">
                {builderTabs.map((t) => (
                  <button
                    key={t.ft}
                    type="button"
                    onClick={() => setBuilderFt(t.ft)}
                    className={`rounded-t border px-3 py-1 text-xs font-semibold ${
                      builderFt === t.ft
                        ? "border-slate-900 bg-slate-900 text-white"
                        : "border-slate-300 bg-slate-100 text-slate-800 hover:bg-slate-200"
                    }`}
                  >
                    {t.labelZh}
                  </button>
                ))}
                <button
                  type="button"
                  title="新增副分類分頁"
                  disabled={!builderMenu}
                  onClick={() => {
                    setBuilderNewTabZh("");
                    setBuilderNewTabEn("");
                    setBuilderAddTabOpen(true);
                  }}
                  className="rounded border border-emerald-500 bg-emerald-50 px-2.5 py-1 text-xs font-bold text-emerald-700 hover:bg-emerald-100"
                >
                  + 分頁
                </button>
                <button
                  type="button"
                  title="刪除當前副分類分頁"
                  disabled={!builderMenu || !builderTabs.find((t) => t.ft === builderFt)?.id}
                  onClick={() => {
                    const activeTabObj = builderTabs.find((t) => t.ft === builderFt);
                    if (activeTabObj?.id) {
                      void postCategoryAction({
                        action: "delete_subcategory",
                        id: activeTabObj.id,
                      }).then((res) => {
                        if (res) showToast(`已刪除分頁：${activeTabObj.labelZh}`);
                      });
                    }
                  }}
                  className="rounded border border-red-400 bg-red-50 px-2.5 py-1 text-xs font-bold text-red-700 hover:bg-red-100 disabled:opacity-40"
                >
                  − 刪分頁
                </button>
              </div>

              {builderAddTabOpen && builderMenu ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (busy || !builderNewTabZh.trim()) return;
                    if (builderMenu.legacyC1 === null || builderMenu.legacyC1 === undefined) return;
                    void postCategoryAction({
                      action: "upsert_subcategory",
                      legacyC1: builderMenu.legacyC1,
                      nameZh: builderNewTabZh.trim(),
                      nameEn: builderNewTabEn.trim() || builderNewTabZh.trim(),
                    }).then((res) => {
                      if (res) {
                        if (res.legacyC1s1 !== undefined) setBuilderFt(res.legacyC1s1);
                        setBuilderAddTabOpen(false);
                        showToast(`已新增分頁：${builderNewTabZh.trim()}`);
                      }
                    });
                  }}
                  className="mt-2 flex flex-wrap items-center gap-2 rounded-lg border border-emerald-300 bg-emerald-50 p-2.5 text-xs"
                >
                  <span className="font-bold text-emerald-900">新增分頁至 {builderMenu.titleZh}:</span>
                  <input
                    value={builderNewTabZh}
                    onChange={(e) => setBuilderNewTabZh(e.target.value)}
                    placeholder="中文名稱 (如 6th / 特價)"
                    className="rounded border border-emerald-400 bg-white px-2 py-1"
                  />
                  <input
                    value={builderNewTabEn}
                    onChange={(e) => setBuilderNewTabEn(e.target.value)}
                    placeholder="英文名稱 (選填)"
                    className="rounded border border-emerald-400 bg-white px-2 py-1"
                  />
                  <button
                    type="submit"
                    disabled={busy || !builderNewTabZh.trim()}
                    className="rounded bg-emerald-700 px-3 py-1 font-bold text-white"
                  >
                    確定新增
                  </button>
                  <button
                    type="button"
                    onClick={() => setBuilderAddTabOpen(false)}
                    className="rounded border border-slate-300 bg-white px-2 py-1"
                  >
                    取消
                  </button>
                </form>
              ) : null}

              {/* 5x5 Button Grid */}
              <div className="mt-3 grid grid-cols-5 gap-2">
                {builderSlots.map(({ slot, item }) =>
                  item ? (
                    <div
                      key={`b-slot-${slot}`}
                      className="relative flex h-20 flex-col justify-between rounded border border-slate-400 p-1.5 text-[11px] shadow-2xs"
                      style={{
                        backgroundColor:
                          item.colorHex && /^#[0-9a-f]{3,8}$/i.test(item.colorHex) ? item.colorHex : "#e6e4dc",
                      }}
                    >
                      <div className="flex items-start justify-between gap-1">
                        <span className="line-clamp-2 font-semibold leading-tight text-black">
                          {item.buttonLabelZh || item.nameZh || item.nameEn}
                        </span>
                        <span className="shrink-0 font-mono text-[9px] text-slate-500">#{slot}</span>
                      </div>
                      <div className="flex items-end justify-between gap-1">
                        <span className="truncate font-mono text-[10px] text-slate-700">
                          {item.sku} · ${item.unitPriceHkd}
                        </span>
                        <div className="flex shrink-0 gap-0.5">
                          <button
                            type="button"
                            onClick={() =>
                              setSlotModal({
                                slot,
                                mode: "existing",
                                existingQuery: item.sku,
                                selectedProduct: {
                                  id: item.productId ?? undefined,
                                  sku: item.sku,
                                  nameZh: item.nameZh,
                                  nameEn: item.nameEn,
                                  unitPriceHkd: item.unitPriceHkd,
                                },
                                labelZh: item.buttonLabelZh || item.nameZh,
                                labelEn: item.buttonLabelEn || item.nameEn,
                                colorHex: item.colorHex ?? "",
                                newSku: "",
                                newUbc: "",
                                newNameZh: "",
                                newNameEn: "",
                                newPrice: "0",
                              })
                            }
                            className="rounded border border-slate-500 bg-white px-1 py-0.5 text-[10px] font-bold text-blue-700 hover:bg-blue-50"
                          >
                            改
                          </button>
                          <button
                            type="button"
                            disabled={busy || !builderMenu}
                            onClick={() => {
                              if (!builderMenu) return;
                              void postCategoryAction({
                                action: "delete_pos_button",
                                menuId: builderMenu.id,
                                ft: builderFt,
                                bli: slot,
                              }).then((res) => {
                                if (res) showToast(`已移除位置 #${slot} 按鈕`);
                              });
                            }}
                            className="rounded border border-red-500 bg-red-50 px-1 py-0.5 text-[10px] font-bold text-red-700 hover:bg-red-100"
                          >
                            −
                          </button>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <button
                      key={`b-empty-${slot}`}
                      type="button"
                      disabled={!builderMenu}
                      onClick={() =>
                        setSlotModal({
                          slot,
                          mode: "existing",
                          existingQuery: "",
                          selectedProduct: null,
                          labelZh: "",
                          labelEn: "",
                          colorHex: "",
                          newSku: "",
                          newUbc: "",
                          newNameZh: "",
                          newNameEn: "",
                          newPrice: "0",
                        })
                      }
                      className="flex h-20 flex-col items-center justify-center rounded border border-dashed border-slate-300 bg-slate-50 text-xs text-slate-400 hover:border-emerald-500 hover:bg-emerald-50 hover:text-emerald-700"
                    >
                      <span className="text-lg font-bold leading-none">+</span>
                      <span className="mt-0.5 font-mono text-[10px]">空位 #{slot}</span>
                    </button>
                  ),
                )}
              </div>
            </section>

            {/* Right: POS Right-Side Category Rail Preview + Add/Remove */}
            <section className="flex flex-col rounded-xl border border-slate-200 bg-white p-3 shadow-xs lg:col-span-3">
              <div className="mb-2 text-xs font-bold text-slate-900">
                POS 右面按鈕分類欄 ({retailMenus.length})
              </div>
              <div className="flex max-h-[430px] flex-col gap-1 overflow-auto">
                {retailMenus.map((m, idx) => (
                  <div key={m.id} className="flex items-stretch gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        setBuilderMenuId(m.id);
                        setBuilderFt(m.buttons.length > 0 ? Math.min(...m.buttons.map((b) => b.ft ?? 0)) : (m.tabs?.[0]?.ft ?? 0));
                      }}
                      className={`min-w-0 flex-1 truncate rounded border px-2 py-1.5 text-left text-[11px] font-medium ${
                        builderMenu?.id === m.id
                          ? "border-blue-700 bg-blue-600 font-bold text-white"
                          : "border-slate-300 bg-slate-100 text-slate-800 hover:bg-amber-50"
                      }`}
                    >
                      {m.titleZh || m.titleEn}
                    </button>
                    <button
                      type="button"
                      disabled={idx === 0 || busy}
                      onClick={() => {
                        const prev = retailMenus[idx - 1]!;
                        const mSort = m.sortOrder ?? idx;
                        const pSort = prev.sortOrder ?? idx - 1;
                        void postCategoryAction({
                          action: "upsert_pos_menu",
                          id: m.id,
                          titleZh: m.titleZh,
                          titleEn: m.titleEn,
                          sortOrder: mSort === pSort ? idx - 1 : pSort,
                        }).then(() =>
                          postCategoryAction({
                            action: "upsert_pos_menu",
                            id: prev.id,
                            titleZh: prev.titleZh,
                            titleEn: prev.titleEn,
                            sortOrder: mSort === pSort ? idx : mSort,
                          }),
                        );
                      }}
                      className="rounded border border-slate-300 bg-white px-1 text-[10px] hover:bg-slate-100 disabled:opacity-30"
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      disabled={idx === retailMenus.length - 1 || busy}
                      onClick={() => {
                        const next = retailMenus[idx + 1]!;
                        const mSort = m.sortOrder ?? idx;
                        const nSort = next.sortOrder ?? idx + 1;
                        void postCategoryAction({
                          action: "upsert_pos_menu",
                          id: m.id,
                          titleZh: m.titleZh,
                          titleEn: m.titleEn,
                          sortOrder: mSort === nSort ? idx + 1 : nSort,
                        }).then(() =>
                          postCategoryAction({
                            action: "upsert_pos_menu",
                            id: next.id,
                            titleZh: next.titleZh,
                            titleEn: next.titleEn,
                            sortOrder: mSort === nSort ? idx : mSort,
                          }),
                        );
                      }}
                      className="rounded border border-slate-300 bg-white px-1 text-[10px] hover:bg-slate-100 disabled:opacity-30"
                    >
                      ↓
                    </button>
                  </div>
                ))}
              </div>
              <div className="mt-3 grid grid-cols-2 gap-1.5 border-t border-slate-200 pt-2 text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setBuilderNewMenuMode(availableCategoriesForPosRail.length > 0 ? "existing" : "new");
                    setBuilderExistingC1(String(availableCategoriesForPosRail[0]?.legacyC1 ?? ""));
                    setBuilderNewMenuZh("");
                    setBuilderNewMenuEn("");
                    setBuilderAddMenuOpen(true);
                  }}
                  className="rounded border border-emerald-500 bg-emerald-50 py-1.5 font-bold text-emerald-700 hover:bg-emerald-100"
                >
                  + 加分類
                </button>
                <button
                  type="button"
                  disabled={!builderMenu || busy}
                  onClick={() => {
                    if (!builderMenu) return;
                    void postCategoryAction({
                      action: "delete_pos_menu",
                      menuId: builderMenu.id,
                    }).then((res) => {
                      if (res) showToast(`已從 POS 右欄移除分類：${builderMenu.titleZh}`);
                    });
                  }}
                  className="rounded border border-red-400 bg-red-50 py-1.5 font-bold text-red-700 hover:bg-red-100 disabled:opacity-40"
                >
                  − 移除分類
                </button>
              </div>

              {builderAddMenuOpen ? (
                <div className="mt-2 space-y-2 rounded-lg border border-emerald-300 bg-emerald-50 p-2.5 text-xs">
                  <div className="flex gap-1">
                    <button
                      type="button"
                      onClick={() => setBuilderNewMenuMode("existing")}
                      className={`flex-1 rounded border py-0.5 font-semibold ${
                        builderNewMenuMode === "existing" ? "bg-emerald-700 text-white" : "bg-white text-slate-700"
                      }`}
                    >
                      選現有主分類
                    </button>
                    <button
                      type="button"
                      onClick={() => setBuilderNewMenuMode("new")}
                      className={`flex-1 rounded border py-0.5 font-semibold ${
                        builderNewMenuMode === "new" ? "bg-emerald-700 text-white" : "bg-white text-slate-700"
                      }`}
                    >
                      建立新分類
                    </button>
                  </div>
                  {builderNewMenuMode === "existing" ? (
                    <select
                      value={builderExistingC1}
                      onChange={(e) => setBuilderExistingC1(e.target.value)}
                      className="w-full rounded border border-slate-300 bg-white px-2 py-1"
                    >
                      {availableCategoriesForPosRail.length === 0 ? (
                        <option value="">（所有主分類已加入）</option>
                      ) : (
                        availableCategoriesForPosRail.map((c) => (
                          <option key={c.legacyC1} value={c.legacyC1}>
                            {c.legacyC1} · {c.nameZh}
                          </option>
                        ))
                      )}
                    </select>
                  ) : (
                    <>
                      <input
                        value={builderNewMenuZh}
                        onChange={(e) => setBuilderNewMenuZh(e.target.value)}
                        placeholder="新分類名稱 (中文)*"
                        className="w-full rounded border border-slate-300 bg-white px-2 py-1"
                      />
                      <input
                        value={builderNewMenuEn}
                        onChange={(e) => setBuilderNewMenuEn(e.target.value)}
                        placeholder="英文名稱 (選填)"
                        className="w-full rounded border border-slate-300 bg-white px-2 py-1"
                      />
                    </>
                  )}
                  <div className="flex justify-end gap-1">
                    <button
                      type="button"
                      onClick={() => setBuilderAddMenuOpen(false)}
                      className="rounded border border-slate-300 bg-white px-2 py-1"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        if (builderNewMenuMode === "existing") {
                          const cat = availableCategoriesForPosRail.find(
                            (c) => String(c.legacyC1) === builderExistingC1,
                          );
                          if (!cat) return;
                          void postCategoryAction({
                            action: "upsert_pos_menu",
                            legacyC1: cat.legacyC1,
                            titleZh: cat.nameZh,
                            titleEn: cat.nameEn,
                          }).then((res) => {
                            if (res?.id) setBuilderMenuId(res.id);
                            setBuilderAddMenuOpen(false);
                            if (res) showToast(`已加入 POS 按鈕分類：${cat.nameZh}`);
                          });
                        } else {
                          if (!builderNewMenuZh.trim()) return;
                          void postCategoryAction({
                            action: "upsert_pos_menu",
                            createNewCategory: true,
                            titleZh: builderNewMenuZh.trim(),
                            titleEn: builderNewMenuEn.trim() || builderNewMenuZh.trim(),
                          }).then((res) => {
                            if (res?.id) setBuilderMenuId(res.id);
                            setBuilderAddMenuOpen(false);
                            if (res) showToast(`已建立並加入 POS 按鈕分類：${builderNewMenuZh.trim()}`);
                          });
                        }
                      }}
                      className="rounded bg-emerald-700 px-3 py-1 font-bold text-white"
                    >
                      確定加入
                    </button>
                  </div>
                </div>
              ) : null}
            </section>
          </div>
        ) : null}

        {/* ═══ TAB 4: BATCH BARCODE LABELS (frmPrintBarcode) ═══ */}
        {tab === "batch_labels" ? (
          <div className="space-y-4">
            <div className="grid gap-4 lg:grid-cols-12 print:hidden">
              <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs lg:col-span-7">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-sm font-bold text-slate-900">批量條碼標籤佇列 ({batchQueue.length} 款 / {batchQueue.reduce((s, r) => s + r.qty, 0)} 張)</h2>
                  <div className="flex gap-1.5 text-xs">
                    <AutoSuggestInput
                      theme="modern"
                      suggestKind="product"
                      valueField="sku"
                      historyKey="bo_batch_label_sku"
                      value={batchSkuInput}
                      onChange={(e) => setBatchSkuInput(e.target.value)}
                      onValueSelect={(val) => {
                        const code = val.trim();
                        if (!code) return;
                        void fetch(`/api/products?exactCode=${encodeURIComponent(code)}`)
                          .then((r) => (r.ok ? r.json() : null))
                          .then((d: { item?: ProductRow | null } | null) => {
                            if (!d?.item) return showToast(`找不到貨品：${code}`, true);
                            const p = d.item;
                            setBatchQueue((prev) => {
                              const idx = prev.findIndex((e) => e.sku === p.sku);
                              if (idx >= 0) return prev.map((e, i) => (i === idx ? { ...e, qty: e.qty + 1 } : e));
                              return [...prev, { sku: p.sku, ubc: p.ubc ?? "", nameZh: p.nameZh, nameEn: p.nameEn, priceHkd: p.fixedPriceHkd ?? p.unitPriceHkd, qty: 1 }];
                            });
                            setBatchSkuInput("");
                          })
                          .catch(() => showToast("讀取貨品失敗", true));
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          const code = batchSkuInput.trim();
                          if (!code) return;
                          setBatchSkuInput("");
                          void fetch(`/api/products?exactCode=${encodeURIComponent(code)}`)
                            .then((r) => (r.ok ? r.json() : null))
                            .then((d: { item?: ProductRow | null } | null) => {
                              if (!d?.item) return showToast(`找不到貨品：${code}`, true);
                              const p = d.item;
                              setBatchQueue((prev) => {
                                const idx = prev.findIndex((el) => el.sku === p.sku);
                                if (idx >= 0) return prev.map((el, i) => (i === idx ? { ...el, qty: el.qty + 1 } : el));
                                return [...prev, { sku: p.sku, ubc: p.ubc ?? "", nameZh: p.nameZh, nameEn: p.nameEn, priceHkd: p.fixedPriceHkd ?? p.unitPriceHkd, qty: 1 }];
                              });
                            })
                            .catch(() => showToast("讀取貨品失敗", true));
                        }
                      }}
                      placeholder="輸入 SKU / 條碼 加入"
                      className="w-44 rounded border border-slate-300 px-2 py-1 font-mono"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const code = batchSkuInput.trim();
                        if (!code) return;
                        void fetch(`/api/products?exactCode=${encodeURIComponent(code)}`)
                          .then((r) => (r.ok ? r.json() : null))
                          .then((d: { item?: ProductRow | null } | null) => {
                            if (!d?.item) return showToast(`找不到貨品：${code}`, true);
                            const p = d.item;
                            setBatchQueue((prev) => {
                              const idx = prev.findIndex((e) => e.sku === p.sku);
                              if (idx >= 0) return prev.map((e, i) => (i === idx ? { ...e, qty: e.qty + 1 } : e));
                              return [...prev, { sku: p.sku, ubc: p.ubc ?? "", nameZh: p.nameZh, nameEn: p.nameEn, priceHkd: p.fixedPriceHkd ?? p.unitPriceHkd, qty: 1 }];
                            });
                            setBatchSkuInput("");
                          });
                      }}
                      className="rounded bg-indigo-600 px-3 py-1 font-semibold text-white"
                    >
                      + 加入
                    </button>
                    <button
                      type="button"
                      disabled={batchQueue.length === 0}
                      onClick={() => window.print()}
                      className="rounded bg-slate-900 px-3 py-1 font-semibold text-white disabled:opacity-40"
                    >
                      列印全部標籤
                    </button>
                    <button
                      type="button"
                      onClick={() => setBatchQueue([])}
                      className="rounded border border-slate-300 px-2 py-1"
                    >
                      清空
                    </button>
                  </div>
                </div>
                <div className="mt-3 max-h-64 overflow-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 text-slate-500">
                        <th className="py-1.5">SKU</th>
                        <th className="py-1.5">貨品名稱</th>
                        <th className="py-1.5 text-right">售價</th>
                        <th className="py-1.5 text-right">張數</th>
                        <th className="py-1.5 text-right">移除</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {batchQueue.map((entry, idx) => (
                        <tr key={entry.sku}>
                          <td className="py-1.5 font-mono">{entry.sku}</td>
                          <td className="py-1.5">{entry.nameZh || entry.nameEn}</td>
                          <td className="py-1.5 text-right font-mono">{formatHkd(entry.priceHkd)}</td>
                          <td className="py-1.5 text-right">
                            <input
                              type="number"
                              min={1}
                              max={50}
                              value={entry.qty}
                              onChange={(e) => {
                                const qVal = Math.max(1, Math.min(50, Number(e.target.value) || 1));
                                setBatchQueue((prev) => prev.map((it, i) => (i === idx ? { ...it, qty: qVal } : it)));
                              }}
                              className="w-16 rounded border border-slate-300 px-1.5 py-0.5 text-right font-mono"
                            />
                          </td>
                          <td className="py-1.5 text-right">
                            <button
                              type="button"
                              onClick={() => setBatchQueue((prev) => prev.filter((_, i) => i !== idx))}
                              className="rounded border border-rose-200 bg-rose-50 px-1.5 py-0.5 text-[10px] text-rose-700"
                            >
                              ×
                            </button>
                          </td>
                        </tr>
                      ))}
                      {batchQueue.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="p-6 text-center text-slate-400">
                            請輸入 SKU 加入標籤，或從右側到貨單 (GOODS_RECEIPT) 一鍵載入。
                          </td>
                        </tr>
                      ) : null}
                    </tbody>
                  </table>
                </div>
              </section>

              <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs lg:col-span-5">
                <h2 className="text-sm font-bold text-slate-900">從最近到貨單 (GOODS_RECEIPT) 載入</h2>
                <div className="mt-2 max-h-64 space-y-1.5 overflow-auto text-xs">
                  {recentReceipts.map((rc) => (
                    <div key={rc.invoiceNo} className="flex items-center justify-between gap-2 rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5">
                      <div className="min-w-0 flex-1">
                        <div className="font-mono font-semibold">{rc.invoiceNo}</div>
                        <div className="truncate text-[10px] text-slate-500">{rc.businessDate} · {rc.notes || "到貨單"}</div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          void fetch(`/api/bills/${encodeURIComponent(rc.invoiceNo)}`)
                            .then((r) => (r.ok ? r.json() : null))
                            .then((d: { lines?: Array<{ sku: string; ubc?: string; nameZh: string; nameEn: string; quantity: number; unitPriceHkd: number }> } | null) => {
                              const lines = d?.lines ?? [];
                              if (lines.length === 0) return showToast("此單據沒有貨品明細", true);
                              setBatchQueue(
                                lines.map((l) => ({
                                  sku: l.sku,
                                  ubc: l.ubc ?? "",
                                  nameZh: l.nameZh,
                                  nameEn: l.nameEn,
                                  priceHkd: l.unitPriceHkd,
                                  qty: Math.max(1, Math.round(l.quantity)),
                                })),
                              );
                              showToast(`已從 ${rc.invoiceNo} 載入 ${lines.length} 款標籤`);
                            });
                        }}
                        className="whitespace-nowrap rounded bg-emerald-600 px-2 py-1 text-[10px] font-semibold text-white"
                      >
                        載入標籤
                      </button>
                    </div>
                  ))}
                  {recentReceipts.length === 0 ? (
                    <div className="p-4 text-center text-slate-400">暫無最近到貨單</div>
                  ) : null}
                </div>
              </section>
            </div>

            {batchQueue.length > 0 ? (
              <div className="grid gap-3 rounded-xl border border-slate-200 bg-white p-4 sm:grid-cols-2 md:grid-cols-4 print:border-0 print:p-0">
                {batchQueue.flatMap((entry) =>
                  Array.from({ length: entry.qty }).map((_, i) => (
                    <div key={`${entry.sku}-${i}`} className="w-56 border border-dashed border-slate-400 bg-white p-3 text-center text-black">
                      <div className="text-[10px] font-bold tracking-wider">{labelBrand}</div>
                      <div className="mt-0.5 truncate text-xs font-semibold">{entry.nameZh || entry.nameEn || entry.sku}</div>
                      <div
                        className="mx-auto mt-2 h-10 w-44"
                        style={{
                          background: "repeating-linear-gradient(90deg,#000 0,#000 2px,#fff 2px,#fff 4px,#000 4px,#000 5px,#fff 5px,#fff 7px)",
                        }}
                      />
                      <div className="mt-1 font-mono text-[11px] font-bold">
                        {entry.sku}
                        {entry.ubc ? ` · ${entry.ubc}` : ""}
                      </div>
                      <div className="mt-0.5 font-mono text-sm font-bold">{formatHkd(entry.priceHkd)}</div>
                    </div>
                  )),
                )}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* Slot Product Picker / Creator Modal */}
      {slotModal && builderMenu ? (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center bg-black/40 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="設定 POS 按鈕貨品"
        >
          <div className="w-full max-w-lg rounded-xl border border-slate-300 bg-white p-4 text-xs shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-2">
              <div className="text-sm font-bold text-slate-900">
                設定 POS 按鈕 · {builderMenu.titleZh} / 位置 #{slotModal.slot}
              </div>
              <button
                type="button"
                onClick={() => setSlotModal(null)}
                className="rounded border border-slate-300 px-2 py-0.5 hover:bg-slate-100"
              >
                ×
              </button>
            </div>

            <div className="mt-3 flex gap-1.5">
              <button
                type="button"
                onClick={() => setSlotModal((s) => (s ? { ...s, mode: "existing" } : s))}
                className={`flex-1 rounded border py-1.5 font-semibold ${
                  slotModal.mode === "existing"
                    ? "border-slate-900 bg-slate-900 text-white"
                    : "border-slate-300 bg-slate-50 text-slate-700"
                }`}
              >
                選擇現有貨品
              </button>
              <button
                type="button"
                onClick={() => setSlotModal((s) => (s ? { ...s, mode: "new_product" } : s))}
                className={`flex-1 rounded border py-1.5 font-semibold ${
                  slotModal.mode === "new_product"
                    ? "border-emerald-700 bg-emerald-700 text-white"
                    : "border-slate-300 bg-slate-50 text-slate-700"
                }`}
              >
                直接新增貨品並加入按鈕
              </button>
            </div>

            {slotModal.mode === "existing" ? (
              <div className="mt-3 space-y-2">
                <input
                  value={slotModal.existingQuery}
                  onChange={(e) => setSlotModal((s) => (s ? { ...s, existingQuery: e.target.value } : s))}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      const qLower = slotModal.existingQuery.trim().toLowerCase();
                      const hit =
                        slotSearchItems.find(
                          (sp) => sp.sku.toLowerCase() === qLower || (sp.ubc ?? "").toLowerCase() === qLower,
                        ) ?? (slotSearchItems.length === 1 ? slotSearchItems[0] : undefined);
                      if (hit) {
                        if (slotModal.selectedProduct?.sku === hit.sku && !busy) {
                          void handleConfirmSlotSave();
                          return;
                        }
                        setSlotModal((s) =>
                          s
                            ? {
                                ...s,
                                selectedProduct: hit,
                                labelZh: s.labelZh || hit.shortName || hit.nameZh,
                                labelEn: s.labelEn || hit.shortName || hit.nameEn || hit.nameZh,
                              }
                            : s,
                        );
                      }
                    }
                  }}
                  placeholder="搜尋 SKU / UBC / 貨品名稱..."
                  className="w-full rounded border border-slate-300 px-2.5 py-1.5"
                />
                <div className="max-h-40 overflow-auto rounded border border-slate-200">
                  {slotSearchItems.length === 0 ? (
                    <div className="p-3 text-center text-xs text-slate-400">找不到符合貨品</div>
                  ) : null}
                  {slotSearchItems.map((sp) => (
                    <button
                      key={sp.id}
                      type="button"
                      onClick={() =>
                        setSlotModal((s) =>
                          s
                            ? {
                                ...s,
                                selectedProduct: sp,
                                labelZh: s.labelZh || sp.shortName || sp.nameZh,
                                labelEn: s.labelEn || sp.shortName || sp.nameEn || sp.nameZh,
                              }
                            : s,
                        )
                      }
                      className={`flex w-full items-center justify-between border-b border-slate-100 px-2.5 py-1.5 text-left ${
                        slotModal.selectedProduct?.sku === sp.sku
                          ? "bg-blue-600 text-white"
                          : "hover:bg-slate-50"
                      }`}
                    >
                      <span className="font-mono font-semibold">{sp.sku}</span>
                      <span className="mx-2 flex-1 truncate">{sp.nameZh || sp.nameEn}</span>
                      <span className="font-mono">{formatHkd(sp.unitPriceHkd)}</span>
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="mt-3 grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-medium text-slate-600">新貨品編碼 (SKU)*</label>
                  <input
                    value={slotModal.newSku}
                    onChange={(e) => setSlotModal((s) => (s ? { ...s, newSku: e.target.value } : s))}
                    className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1.5 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-600">廠方碼 (UBC)</label>
                  <input
                    value={slotModal.newUbc}
                    onChange={(e) => setSlotModal((s) => (s ? { ...s, newUbc: e.target.value } : s))}
                    className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1.5 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-600">貨名 (中文)*</label>
                  <input
                    value={slotModal.newNameZh}
                    onChange={(e) =>
                      setSlotModal((s) =>
                        s
                          ? {
                              ...s,
                              newNameZh: e.target.value,
                              labelZh: s.labelZh || e.target.value,
                            }
                          : s,
                      )
                    }
                    className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1.5"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-600">售價 (HKD)*</label>
                  <input
                    type="number"
                    step="0.01"
                    value={slotModal.newPrice}
                    onChange={(e) => setSlotModal((s) => (s ? { ...s, newPrice: e.target.value } : s))}
                    className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1.5 font-mono"
                  />
                </div>
              </div>
            )}

            <div className="mt-3 grid grid-cols-2 gap-2 border-t border-slate-200 pt-2">
              <div>
                <label className="block font-medium text-slate-600">按鈕顯示文字 (中文)</label>
                <input
                  value={slotModal.labelZh}
                  onChange={(e) => setSlotModal((s) => (s ? { ...s, labelZh: e.target.value } : s))}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing && !busy) {
                      e.preventDefault();
                      void handleConfirmSlotSave();
                    }
                  }}
                  className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1.5"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-600">按鈕底色</label>
                <select
                  value={slotModal.colorHex}
                  onChange={(e) => setSlotModal((s) => (s ? { ...s, colorHex: e.target.value } : s))}
                  className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1.5"
                >
                  {COLOR_PRESETS.map((cp) => (
                    <option key={cp.value} value={cp.value}>
                      {cp.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setSlotModal(null)}
                className="rounded border border-slate-300 px-4 py-1.5 hover:bg-slate-50"
              >
                取消
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleConfirmSlotSave()}
                className="rounded bg-slate-900 px-4 py-1.5 font-semibold text-white hover:bg-slate-800 disabled:opacity-40"
              >
                儲存按鈕
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );

  if (embedded) return shell;

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/35 p-2"
      role="dialog"
      aria-modal="true"
      aria-label="貨品及分類整合管理"
    >
      {shell}
    </div>
  );
}
