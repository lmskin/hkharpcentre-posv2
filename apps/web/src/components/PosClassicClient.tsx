"use client";

/**
 * PosClassicClient — faithful recreation of the legacy eRun POSGV3.3 (POS330G.exe)
 * VB6 till UI ("營運通 - 零售系統") on top of the POS v2 data layer.
 *
 * Replicated from live captures of the VB6 application (2026-11-20):
 *  - Top icon toolbar: 登出 查單 存貨 零售 其他交易 收銀員 經理 營業數據 支援 按鈕 資訊
 *  - Status strip: branch | cashier | date | time | 零售
 *  - Item grid: 條碼 | 貨品 | 顏色 | 尺碼 | 數量 | 單價 | % | 價錢
 *  - Right panels: quick-picks, 貨品 [1/n], 會員 [1/n], 職員, 優惠, 影像, 資訊
 *  - Keypad: 7-9/4-6/1-3/0-00-. + black LCD + 數量 + C + 項折/送貨/單折
 *  - Function row: 退售 選價 改價 方法 重選 完成 (取消項目 when a line is selected)
 *  - 方法 toggles tender panel: 現金 八達通 Visa Master 銀聯 Bank Transfer AE Cheque 付款一
 *  - 完成 disabled on empty bill; invalid barcode -> 營運通訊息 - 017 modal, closed by 離開
 * Business logic (bill math, CRM, Octopus RWL bridge, posting) is unchanged from PosRegisterClient.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { BillDocType, TenderCode } from "@hkharp/contracts";
import type {
  ActiveStoreContext,
  AvailableHarpSnItem,
  CustomerSpecialPriceRecord,
  DiscountPresetItem,
  SessionPayload,
} from "@hkharp/db";
import { calculateBillTotals } from "@hkharp/domain/bill-math";
import { calculateCrmPoints } from "@hkharp/domain/crm-rules";
import { formatHkd } from "@hkharp/domain/money";
import { validateOctopusAmountHkd } from "@hkharp/domain/octopus-rules";
import { applyPromotionRules, type PromotionRule } from "@hkharp/domain/promotion-engine";
import type { PosCustomer, PosMenuGroup, PosProduct } from "@/components/PosRegisterClient";
import { BillQueryDialog } from "@/components/BillQueryDialog";
import { AutoSuggestInput } from "@/components/AutoSuggestInput";
import { LegacyPicker } from "@/components/LegacyPicker";
import { ERunAboutBadge, ERunWordmark, HarpCentreLogo, LegacyIcon } from "@/components/LegacyIcons";
import { PriceCheckWorkspace } from "@/components/PriceCheckWorkspace";
import { LegacyReceiptReportView } from "@/components/LegacyReceiptReportView";
import { LegacyStatsWorkspace } from "@/components/LegacyStatsWorkspace";
import { QuickMemberModal } from "@/components/QuickMemberModal";
import type { ReceiptDetail } from "@/components/ReceiptPreview";
import { DepositPaymentDialog } from "@/components/DepositPaymentDialog";
import { DeliverySetupDialog, getOffsetDateHkt, getTodayHkt, type DeliveryDraftInfo } from "@/components/DeliverySetupDialog";
import { allowNextUnload, setPosUnsavedWork } from "@/components/WindowCloseGuard";
import { StockPanel } from "@/components/StockPanel";
import { ChangePasswordDialog } from "@/components/ChangePasswordDialog";
import { PrinterSetupDialog } from "@/components/PrinterSetupDialog";
import { HourlyReport } from "@/components/reports/HourlyReport";
import { ItemReport } from "@/components/reports/ItemReport";
import { HistoryReport } from "@/components/reports/HistoryReport";
import { ManagerStatsReport } from "@/components/reports/ManagerStatsReport";
import { LegacyReportCenter, type ReportCenterTab } from "@/components/reports/LegacyReportCenter";
import { HarpManagementPanel } from "@/components/HarpManagementPanel";
import { CatalogManagementPanel } from "@/components/CatalogManagementPanel";
import { SupportDialog, type SupportKind } from "@/components/SupportDialog";
import { OfficeTxnPanel, type OfficeDocType } from "@/components/OfficeTxnPanel";
import { formatLegacyMessage, type LegacyLanguage } from "@/lib/legacy-messages";

interface CartLine {
  lineId: string;
  item: PosProduct;
  quantity: number;
  discountRate: number;
  fixedDiscountHkd?: number;
  overrideUnitPriceHkd?: number;
  isCustomerSpecialPrice?: boolean;
  isGradeDiscount?: boolean;
  skipAutoPromo?: boolean;
  lockCustomerPricing?: boolean;
  notes?: string;
  serialNo?: string;
}

const SEED_PAY_METHOD_ZH: Record<string, string> = {
  CASH: "現金",
  OCTOPUS: "八達通",
  VISA: "Visa",
  MASTERCARD: "MasterCard",
  UNIONPAY: "銀聯",
  BANK_XFER: "銀行轉帳",
  AMEX: "美國運通",
  CHEQUE: "支票",
  ALIPAY: "支付寶",
  WECHAT_PAY: "WeChat Pay",
};

interface RuntimePosParams {
  roundLevel: 0 | 1 | 2;
  billItemRound: string;
  billTotalRound: string;
  allowNegStockSelling: boolean;
  maxChgPriceAmt: number;
  allowZeroDeposit: boolean;
  cancelReasonMandatory: boolean;
  discReasonMandatory: boolean;
  messageToCustomerZh: string;
  messageToCustomerEn: string;
  defaultDeliveryDays: number;
  defaultDeliveryMode: "deliver" | "pickup";
  dePrintItemBill: boolean;
  dePrintShopBills: boolean;
  authorityThresholds: {
    showCost: number;
    cancelLine: number;
    issueInvoice: number;
    holdBill: number;
    vdaShowAmt: number;
    vdaShowCost: number;
  };
}

const DEFAULT_RUNTIME_POS_PARAMS: RuntimePosParams = {
  roundLevel: 0,
  billItemRound: "1U",
  billTotalRound: "10U",
  allowNegStockSelling: true,
  maxChgPriceAmt: 1000000,
  allowZeroDeposit: true,
  cancelReasonMandatory: true,
  discReasonMandatory: false,
  messageToCustomerZh: "歡迎再次光臨",
  messageToCustomerEn: "Thank you for your purchase",
  defaultDeliveryDays: 0,
  defaultDeliveryMode: "pickup",
  dePrintItemBill: true,
  dePrintShopBills: true,
  authorityThresholds: {
    showCost: 4,
    cancelLine: 1,
    issueInvoice: 2,
    holdBill: 2,
    vdaShowAmt: 3,
    vdaShowCost: 4,
  },
};

interface AppliedCouponState {
  code: string;
  title: string;
  faceValueHkd: number;
  minSpendHkd: number;
}

const FALLBACK_DISCOUNT_PRESETS: DiscountPresetItem[] = [
  { id: "vip_10", label: "VIP 9折 (10%)", rate: 0.1 },
  { id: "teacher_15", label: "師生 85折 (15%)", rate: 0.15 },
  { id: "birthday_20", label: "生日 8折 (20%)", rate: 0.2 },
  { id: "staff_30", label: "員工 7折 (30%)", rate: 0.3 },
];

function getLineUnitPrice(line: CartLine): number {
  return line.overrideUnitPriceHkd ?? line.item.unitPriceHkd;
}

interface SavedDocSummary {
  invoiceNo: string;
  docType: string;
  paymentStatus: string;
  netAmountHkd: number;
  balanceDueHkd: number;
}

interface PosStaff {
  id: number;
  legacyId: string | null;
  displayName: string;
  roleLevel: number;
  active: boolean;
  phone?: string;
  cardNo?: string;
}

type WorkspaceMode =
  | "retail"
  | "priceCheck"
  | "receiptHourly"
  | "receiptItem"
  | "monthlyBusiness"
  | "monthlyItem"
  | "inventory"
  | "salesStats"
  | "memberStats"
  | "staffStats";

type RightPanelId = "image" | "quickpick" | "products" | "members" | "staff" | "promo" | "info";

type SideMenuId =
  | "info"
  | "otherTxn"
  | "cashier"
  | "manager"
  | "salesData"
  | "historicalData"
  | "support"
  | "buttons";

type TenderChoice = "OCTOPUS" | "CASH" | "UNPAID_INVOICE" | TenderCode;

const OFFLINE_QUEUE_KEY = "hkharp_offline_bills_v2";

/** Legacy CashierFolder1 octave/sub-folder tab captions (decrypted CustomerData BBGroup*). */
export const LEGACY_BBG_TABS: Record<string, Record<number, string>> = {
  BBG_1: { 0: "Top", 1: "1st", 2: "2nd", 3: "3rd", 4: "4th", 5: "5th" },
  BBG_5: { 0: "Others" },
  BBG_6: { 0: "Top", 1: "1st", 2: "2nd", 3: "3rd", 4: "4th", 5: "5th" },
  BBG_7: { 0: "Top", 1: "1st", 2: "2nd" },
  BBG_8: { 0: "1st", 1: "2nd", 2: "3rd", 3: "4th", 4: "5th" },
  BBG_9: { 0: "3rd", 1: "4th", 2: "5th", 3: "1st", 4: "2nd" },
  BBG_10: { 0: "5th", 1: "6th", 2: "7th" },
  BBG_11: { 0: "5th", 1: "6th", 2: "7th" },
  BBG_12: { 0: "4th", 1: "5th" },
  BBG_14: { 0: "1st", 1: "2nd", 2: "3rd", 3: "4th", 4: "5th" },
  BBG_15: { 0: "2nd", 1: "3rd", 2: "4th", 3: "5th" },
  BBG_16: { 0: "Top", 1: "1st", 2: "2nd", 3: "3rd", 4: "4th", 5: "5th" },
  BBG_17: { 0: "Top", 1: "1st", 2: "2nd" },
  BBG_18: { 0: "Sipario Silkgut", 1: "1st", 2: "2nd", 3: "3rd", 4: "4th", 5: "5th" },
  BBG_20: { 0: "5th", 1: "6th", 2: "7th" },
  BBG_21: { 0: "1st", 1: "2nd", 2: "3rd", 3: "4th", 4: "5th" },
  BBG_22: { 0: "5th", 1: "6th" },
};

export function getMinFtForMenu(menu: PosMenuGroup | undefined): number {
  if (!menu) return 0;
  if (menu.buttons.length > 0) return Math.min(...menu.buttons.map((b) => b.ft ?? 0));
  if (menu.tabs && menu.tabs.length > 0) return menu.tabs[0]!.ft;
  return 0;
}

/** Tender row captured from the VB6 方法 panel + first-class Alipay / WeChat Pay tenders. */
const TENDERS: ReadonlyArray<{ key: TenderChoice; zh: string }> = [
  { key: "CASH", zh: "現金" },
  { key: "OCTOPUS", zh: "八達通" },
  { key: "VISA", zh: "Visa" },
  { key: "MASTERCARD", zh: "MasterCard" },
  { key: "ALIPAY", zh: "支付寶" },
  { key: "WECHAT_PAY", zh: "WeChat Pay" },
  { key: "UNIONPAY", zh: "銀聯" },
  { key: "BANK_XFER", zh: "Bank Transfer" },
  { key: "AMEX", zh: "AE" },
  { key: "CHEQUE", zh: "Cheque" },
  { key: "UNPAID_INVOICE", zh: "付款一" },
];

interface SplitPaymentEntry {
  id: string;
  tenderCode: TenderCode;
  amountHkd: number;
  approvalCode?: string;
  cardLast4?: string;
  octopusCardId?: string;
  octopusDeviceId?: string;
  octopusRemainingHkd?: number;
  remarks?: string;
}

const LINE_DISCOUNTS = [0, 0.05, 0.1, 0.15, 0.2];

const VB_FONT = "Tahoma, 'Microsoft JhengHei', 'PMingLiU', sans-serif";

export function PosClassicClient({
  session,
  authRequired = false,
  storeContext,
  menus,
  initialProducts,
  initialCustomers,
  initialPosParams,
  initialPromoRules,
  bridgeUrl,
  bridgeToken,
}: {
  session: SessionPayload | null;
  authRequired?: boolean;
  storeContext?: ActiveStoreContext | null;
  menus: PosMenuGroup[];
  initialProducts: PosProduct[];
  initialCustomers: PosCustomer[];
  initialPosParams?: Partial<RuntimePosParams> | null;
  initialPromoRules?: PromotionRule[];
  bridgeUrl: string;
  bridgeToken: string;
}) {
  const router = useRouter();

  // ---- catalog / cart state -------------------------------------------------
  const [posMenus, setPosMenus] = useState<PosMenuGroup[]>(menus);
  useEffect(() => {
    setPosMenus(menus);
  }, [menus]);
  const retailMenus = useMemo(() => posMenus.filter((m) => m.code !== "BBG_92"), [posMenus]);
  const [products, setProducts] = useState<PosProduct[]>(initialProducts);
  const [productQuery, setProductQuery] = useState("");
  const [activeMenuId, setActiveMenuId] = useState<number | null>(() => {
    const first = menus.find((m) => m.code !== "BBG_92");
    return first?.id ?? null;
  });
  const [activeFt, setActiveFt] = useState<number>(() => getMinFtForMenu(menus.find((m) => m.code !== "BBG_92")));

  // Integrated catalog/category/button manager & inline POS quick-pick editor state
  const [catalogModal, setCatalogModal] = useState<{
    tab: "products" | "categories" | "pos_buttons";
    initialProductSku?: string | null;
    initialCreateNew?: boolean;
    initialMenuId?: number | null;
    initialFt?: number | null;
  } | null>(null);
  const [quickPickEditMode, setQuickPickEditMode] = useState(false);
  const [posCatModalOpen, setPosCatModalOpen] = useState(false);
  const [posCatModalMode, setPosCatModalMode] = useState<"existing" | "new">("existing");
  const [posCatExistingC1, setPosCatExistingC1] = useState("");
  const [posCatNewZh, setPosCatNewZh] = useState("");
  const [posCatNewEn, setPosCatNewEn] = useState("");
  const [posTabModalOpen, setPosTabModalOpen] = useState(false);
  const [posTabNewZh, setPosTabNewZh] = useState("");
  const [posTabNewEn, setPosTabNewEn] = useState("");
  const [posQuickSlotModal, setPosQuickSlotModal] = useState<{
    slot: number;
    mode: "existing" | "new_product";
    existingQuery: string;
    selectedProduct: PosProduct | null;
    labelZh: string;
    labelEn: string;
    colorHex: string;
    newSku: string;
    newUbc: string;
    newNameZh: string;
    newPrice: string;
  } | null>(null);
  const [posQuickSlotSearchResults, setPosQuickSlotSearchResults] = useState<PosProduct[]>([]);
  const [posQuickPin, setPosQuickPin] = useState("");
  const [posQuickNeedsPin, setPosQuickNeedsPin] = useState(false);
  const [posQuickBusy, setPosQuickBusy] = useState(false);
  const [posConfirmAction, setPosConfirmAction] = useState<{
    title: string;
    message: string;
    onConfirm: () => Promise<void>;
  } | null>(null);
  const [allCategoriesMeta, setAllCategoriesMeta] = useState<
    Array<{ id: number; legacyC1: number; nameZh: string; nameEn: string; posMenu?: { id: number } | null }>
  >([]);
  const nextLineIdRef = useRef(1);
  function makeLineId() {
    return `ln-${nextLineIdRef.current++}`;
  }

  const [cart, setCart] = useState<CartLine[]>([]);
  const [selectedLineIds, setSelectedLineIds] = useState<string[]>([]);
  const [anchorLineId, setAnchorLineId] = useState<string | null>(null);
  const selectedLineSet = useMemo(() => new Set(selectedLineIds), [selectedLineIds]);
  const primaryLineId = selectedLineIds[selectedLineIds.length - 1] ?? null;

  // Harp inventory & serial picker + customer special pricing states
  const [showHarpPanel, setShowHarpPanel] = useState(false);
  const [availableHarps, setAvailableHarps] = useState<AvailableHarpSnItem[]>([]);
  const [harpSnPrompt, setHarpSnPrompt] = useState<{
    lineId: string;
    item: PosProduct;
    candidates: AvailableHarpSnItem[];
  } | null>(null);

  const [discountPresets, setDiscountPresets] = useState<DiscountPresetItem[]>(FALLBACK_DISCOUNT_PRESETS);
  const [promoScope, setPromoScope] = useState<"bill" | "selected">("bill");
  const [editingPresets, setEditingPresets] = useState(false);
  const [newPresetLabel, setNewPresetLabel] = useState("");
  const [newPresetPct, setNewPresetPct] = useState("");
  const [selectedCustomOfferMode, setSelectedCustomOfferMode] = useState<"DISCOUNT" | "PRICE">("PRICE");
  const [selectedCustomOfferValue, setSelectedCustomOfferValue] = useState("");

  const [customerSpecialPrices, setCustomerSpecialPrices] = useState<CustomerSpecialPriceRecord[]>([]);
  const [showSpecialPriceForm, setShowSpecialPriceForm] = useState(false);
  const [custSpecialSku, setCustSpecialSku] = useState("");
  const [custSpecialMode, setCustSpecialMode] = useState<"PRICE" | "DISCOUNT">("PRICE");
  const [custSpecialValue, setCustSpecialValue] = useState("");
  const [custSpecialRemarks, setCustSpecialRemarks] = useState("");
  const [specialPriceBusy, setSpecialPriceBusy] = useState(false);
  const [customers, setCustomers] = useState<PosCustomer[]>(initialCustomers);
  const [customerQuery, setCustomerQuery] = useState("");
  const [selectedCustomer, setSelectedCustomer] = useState<PosCustomer | null>(null);
  const [productPage, setProductPage] = useState(1);
  const [productTotal, setProductTotal] = useState(initialProducts.length);
  const [customerPage, setCustomerPage] = useState(1);
  const [customerTotal, setCustomerTotal] = useState(initialCustomers.length);
  const [staffItems, setStaffItems] = useState<PosStaff[]>([]);
  const [staffQuery, setStaffQuery] = useState("");
  const [staffPage, setStaffPage] = useState(1);
  const [staffTotal, setStaffTotal] = useState(0);
  const [selectedSalesperson, setSelectedSalesperson] = useState<PosStaff | null>(null);
  const [pickerLoading, setPickerLoading] = useState(false);

  // ---- legacy UI state ------------------------------------------------------
  // Legacy starts on the 影像 panel (Harp Centre logo + support hotline).
  const [workspaceMode, setWorkspaceMode] = useState<WorkspaceMode>("retail");
  const [rightPanel, setRightPanel] = useState<RightPanelId>("image");
  const [sideMenu, setSideMenu] = useState<SideMenuId>("info");
  const [quickMemberModal, setQuickMemberModal] = useState<{
    mode: "add" | "edit" | "detail";
    customer?: PosCustomer | null;
  } | null>(null);
  const [memberSearchScope, setMemberSearchScope] = useState<"all" | "id" | "name" | "phone">("all");
  const [storeCategories, setStoreCategories] = useState<
    Array<{ legacyC1: number; nameZh: string; nameEn: string }>
  >([]);
  const [entryBuffer, setEntryBuffer] = useState("");
  const [pendingQty, setPendingQty] = useState(1);
  const [tenderMode, setTenderMode] = useState(false);
  const [msg, setMsg] = useState<{ code: string; text: string } | null>(null);
  const [showBillQuery, setShowBillQuery] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [showPrinter, setShowPrinter] = useState(false);
  const [activeReport, setActiveReport] = useState<"hourly" | "items" | "history" | "stats" | "center" | null>(null);
  const [centerTab, setCenterTab] = useState<ReportCenterTab>("allstat");
  const [supportKind, setSupportKind] = useState<SupportKind | null>(null);
  const [officeTxnType, setOfficeTxnType] = useState<OfficeDocType | null>(null);
  const [showAbout, setShowAbout] = useState(false);
  const [clock, setClock] = useState(() => new Date());
  const language: LegacyLanguage = "TC";
  const [completedInvoiceNo, setCompletedInvoiceNo] = useState<string | null>(null);

  // ---- transaction state (same semantics as PosRegisterClient) --------------
  const [docType, setDocType] = useState<BillDocType>("RETAIL_SALE");
  const [selectedTender, setSelectedTender] = useState<TenderChoice>("CASH");
  const [depositMode, setDepositMode] = useState<"NONE" | TenderCode>("NONE");
  const [depositAmount, setDepositAmount] = useState("");
  const [cardLast4, setCardLast4] = useState("");
  const [approvalCode, setApprovalCode] = useState("");
  const [notes, setNotes] = useState("");
  const [octopusCardIdInput, setOctopusCardIdInput] = useState("88419204");
  const [octopusLockCardId, setOctopusLockCardId] = useState<string | null>(null);
  const [octopusApprovedInfo, setOctopusApprovedInfo] = useState<{
    cardId: string;
    deviceId: string;
    remainingHkd: number;
  } | null>(null);
  const [draftBillRef, setDraftBillRef] = useState(() => `POS-${Date.now()}`);
  const [, setRecentDocs] = useState<SavedDocSummary[]>([]);
  const [editingInvoiceNo, setEditingInvoiceNo] = useState<string | null>(null);
  const [amendMode, setAmendMode] = useState<"in_place" | "copy_new" | "supersede">("in_place");
  const [editingExistingPaidHkd, setEditingExistingPaidHkd] = useState(0);
  const [depositTargetInvoice, setDepositTargetInvoice] = useState<{
    invoiceNo: string;
    netAmountHkd: number;
    alreadyPaidHkd: number;
    balanceDueHkd: number;
  } | null>(null);
  const [memberSortBy, setMemberSortBy] = useState<"newest_id" | "points">("newest_id");
  const [isDelivery, setIsDelivery] = useState(false);
  const [deliveryDraft, setDeliveryDraft] = useState<DeliveryDraftInfo>(() => ({
    enabled: false,
    scheduledDate: getTodayHkt(),
    recipientPhone: "",
    deliveryAddress: "",
    remarks: "",
  }));
  const [showDepositManagerNo, setShowDepositManagerNo] = useState<string | null>(null);
  const [showDeliverySetupModal, setShowDeliverySetupModal] = useState(false);
  const [showExitConfirm, setShowExitConfirm] = useState(false);
  const [draggedLineIds, setDraggedLineIds] = useState<string[]>([]);
  const draggedLineSet = useMemo(() => new Set(draggedLineIds), [draggedLineIds]);
  const [dragOverTarget, setDragOverTarget] = useState<{
    lineId: string;
    position: "before" | "after";
  } | null>(null);
  const [appliedSplits, setAppliedSplits] = useState<SplitPaymentEntry[]>([]);
  const [promoRules, setPromoRules] = useState<PromotionRule[]>(() => initialPromoRules ?? []);
  const [printerOnOff, setPrinterOnOff] = useState(false);
  const [printerConfig, setPrinterConfig] = useState<{
    onOff?: boolean;
    printers?: Array<{ key: string; name: string; qty: number; enabled?: boolean }>;
    detailSettings?: { printOnComplete?: boolean };
  } | null>(null);
  const [runtimePosParams, setRuntimePosParams] = useState<RuntimePosParams>(() =>
    initialPosParams
      ? {
          ...DEFAULT_RUNTIME_POS_PARAMS,
          ...initialPosParams,
          roundLevel:
            initialPosParams.roundLevel === 1 || initialPosParams.roundLevel === 2
              ? initialPosParams.roundLevel
              : 0,
          authorityThresholds: {
            ...DEFAULT_RUNTIME_POS_PARAMS.authorityThresholds,
            ...(initialPosParams.authorityThresholds ?? {}),
          },
        }
      : DEFAULT_RUNTIME_POS_PARAMS,
  );
  const [payMethodsCfg, setPayMethodsCfg] = useState<Array<{ code: string; nameZh: string; nameEn: string; active: boolean }>>([]);
  const [crmEnabledRids, setCrmEnabledRids] = useState<number[]>([1, 2, 3]);
  const [effectivePerms, setEffectivePerms] = useState<Record<string, boolean>>({});
  const [shopDisplayName, setShopDisplayName] = useState("Hong Kong Harp Centre");
  const [terminalFlags, setTerminalFlags] = useState({
    octopusEnabled: storeContext?.octopusEnabled ?? true,
    integratedPaxEdcEnabled: storeContext?.integratedPaxEdcEnabled ?? false,
  });
  const [appliedCoupon, setAppliedCoupon] = useState<AppliedCouponState | null>(null);
  const [couponInput, setCouponInput] = useState("");
  const [couponBusy, setCouponBusy] = useState(false);
  const [outboxCount, setOutboxCount] = useState(0);
  const [showFloatModal, setShowFloatModal] = useState(false);
  const [floatInput, setFloatInput] = useState("0");
  const [openingFloatInfo, setOpeningFloatInfo] = useState<{
    amountHkd: number;
    carriedForward: boolean;
    anchorDate: string | null;
    anchorAmountHkd: number;
    carriedNetCashHkd: number;
    carriedVarianceHkd: number;
    carriedBankInCashHkd: number;
  } | null>(null);
  const floatDirtyRef = useRef(false);
  const [showFxModal, setShowFxModal] = useState(false);
  const [fxRmbInput, setFxRmbInput] = useState("0.92");
  const [fxUsdInput, setFxUsdInput] = useState("0.1285");
  const [showHoldDialog, setShowHoldDialog] = useState(false);
  const [showPayMethod2, setShowPayMethod2] = useState(false);
  const [pay2Amount, setPay2Amount] = useState("");
  const [editingLineState, setEditingLineState] = useState<{
    lineId: string;
    sku: string;
    qty: string;
    price: string;
    discPct: string;
    notes: string;
    serialNo: string;
  } | null>(null);
  const [statusMessage, setStatusMessage] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    const t = setInterval(() => setClock(new Date()), 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(OFFLINE_QUEUE_KEY);
      const arr = raw ? (JSON.parse(raw) as unknown[]) : [];
      setOutboxCount(arr.length);
    } catch {
      setOutboxCount(0);
    }
    fetch("/api/runtime-config")
      .then((r) => (r.ok ? r.json() : null))
      .then(
        (
          data: {
            posParams?: Partial<RuntimePosParams>;
            promotionRules?: PromotionRule[];
            payMethods?: Array<{ code: string; nameZh: string; nameEn: string; active: boolean }>;
            crmRules?: Array<{ legacyRid: number; enabled: boolean }>;
            effectivePermissions?: Record<string, boolean>;
            printerConfig?: {
              onOff?: boolean;
              printers?: Array<{ key: string; name: string; qty: number; enabled?: boolean }>;
              detailSettings?: { printOnComplete?: boolean };
            } | null;
            fxRates?: { RMB?: number; USD?: number };
            openingFloat?: {
              amountHkd: number;
              carriedForward: boolean;
              anchorDate: string | null;
              anchorAmountHkd: number;
              carriedNetCashHkd: number;
              carriedVarianceHkd: number;
              carriedBankInCashHkd: number;
            };
            discountPresets?: DiscountPresetItem[];
            storeContext?: { octopusEnabled?: boolean; integratedPaxEdcEnabled?: boolean };
            settings?: Record<string, Record<string, unknown>> & { shop_profile?: { displayName?: string } };
          } | null,
        ) => {
          if (!data) return;
          if (data.posParams) {
            setRuntimePosParams((prev) => ({
              ...prev,
              ...data.posParams,
              roundLevel:
                data.posParams?.roundLevel === 1 || data.posParams?.roundLevel === 2
                  ? data.posParams.roundLevel
                  : 0,
              authorityThresholds: {
                ...prev.authorityThresholds,
                ...(data.posParams?.authorityThresholds ?? {}),
              },
            }));
          }
          if (Array.isArray(data.promotionRules)) setPromoRules(data.promotionRules);
          if (Array.isArray(data.payMethods)) setPayMethodsCfg(data.payMethods);
          if (Array.isArray(data.crmRules) && data.crmRules.length > 0) {
            setCrmEnabledRids(data.crmRules.filter((r) => r.enabled).map((r) => r.legacyRid));
          }
          if (data.effectivePermissions) setEffectivePerms(data.effectivePermissions);
          if (data.printerConfig) {
            setPrinterConfig(data.printerConfig);
            if (data.printerConfig.onOff !== undefined) setPrinterOnOff(Boolean(data.printerConfig.onOff));
          }
          if (data.fxRates) {
            if (data.fxRates.RMB) setFxRmbInput(String(data.fxRates.RMB));
            if (data.fxRates.USD) setFxUsdInput(String(data.fxRates.USD));
          }
          if (Array.isArray(data.discountPresets) && data.discountPresets.length > 0) {
            setDiscountPresets(data.discountPresets);
          }
          if (data.storeContext) {
            setTerminalFlags({
              octopusEnabled: data.storeContext.octopusEnabled !== false,
              integratedPaxEdcEnabled: Boolean(data.storeContext.integratedPaxEdcEnabled),
            });
          }
          const customName = data.settings?.shop_profile?.displayName?.trim();
          if (customName) setShopDisplayName(customName);
          if (data.openingFloat && typeof data.openingFloat.amountHkd === "number" && Number.isFinite(data.openingFloat.amountHkd)) {
            setOpeningFloatInfo(data.openingFloat);
            if (!floatDirtyRef.current) {
              setFloatInput(String(data.openingFloat.amountHkd));
            }
          } else {
            const todayKey = `opening_float_${getTodayHkt()}`;
            const savedFloat = (data.settings?.[todayKey] as { amountHkd?: unknown } | undefined)?.amountHkd;
            if (typeof savedFloat === "number" && Number.isFinite(savedFloat) && !floatDirtyRef.current) {
              setFloatInput(String(savedFloat));
            }
          }
        },
      )
      .catch(() => {});
    if (session) {
      if (session.roleLevel >= 4) {
        fetch("/api/reports?view=meta")
          .then((r) => (r.ok ? r.json() : null))
          .then((body: { categories?: Array<{ legacyC1: number; nameZh: string; nameEn: string }> } | null) => {
            if (Array.isArray(body?.categories)) {
              setStoreCategories(body.categories);
            }
          })
          .catch(() => {});
      }
    }
  }, [session]);

  async function refreshAvailableHarps() {
    if (!session) return;
    try {
      const res = await fetch("/api/harps?tab=available_sns");
      if (res.ok) {
        const body = (await res.json()) as { items?: AvailableHarpSnItem[] };
        if (Array.isArray(body.items)) setAvailableHarps(body.items);
      }
    } catch {
      // ignore offline load failure
    }
  }

  function applyCustomerSpecialRulesToCart(
    rules: CustomerSpecialPriceRecord[],
    gradeRate = 0,
  ) {
    const map = new Map(rules.map((r) => [r.sku.toLowerCase(), r]));
    setCart((prev) =>
      prev.map((c) => {
        if (c.lockCustomerPricing) return c;
        const rule = map.get(c.item.sku.toLowerCase());
        if (rule) {
          if (c.item.isFixedPrice) return c;
          if (rule.pricingMode === "PRICE" && rule.specialPriceHkd !== null) {
            return {
              ...c,
              overrideUnitPriceHkd: rule.specialPriceHkd,
              discountRate: 0,
              isCustomerSpecialPrice: true,
              isGradeDiscount: false,
            };
          }
          if (rule.pricingMode === "DISCOUNT" && rule.discountRate !== null && c.item.allowItemDiscount !== false) {
            return {
              ...c,
              overrideUnitPriceHkd: undefined,
              discountRate: rule.discountRate,
              isCustomerSpecialPrice: true,
              isGradeDiscount: false,
            };
          }
          return c;
        }
        if (c.isCustomerSpecialPrice) {
          if (gradeRate > 0 && !c.item.isFixedPrice && c.item.allowItemDiscount !== false) {
            return {
              ...c,
              overrideUnitPriceHkd: undefined,
              discountRate: gradeRate,
              isCustomerSpecialPrice: false,
              isGradeDiscount: true,
            };
          }
          return {
            ...c,
            overrideUnitPriceHkd: undefined,
            discountRate: 0,
            isCustomerSpecialPrice: false,
            isGradeDiscount: false,
          };
        }
        if (gradeRate > 0 && !c.item.isFixedPrice && c.item.allowItemDiscount !== false && (c.discountRate === 0 || c.isGradeDiscount)) {
          return {
            ...c,
            discountRate: gradeRate,
            isGradeDiscount: true,
          };
        }
        if (gradeRate <= 0 && c.isGradeDiscount) {
          return {
            ...c,
            discountRate: 0,
            isGradeDiscount: false,
          };
        }
        return c;
      }),
    );
  }

  useEffect(() => {
    if (selectedLineIds.length > 1) {
      setPromoScope("selected");
    } else if (selectedLineIds.length === 0) {
      setPromoScope("bill");
    }
  }, [selectedLineIds.length]);

  useEffect(() => {
    if (!session) return;
    void refreshAvailableHarps();
    fetch("/api/customer-special-prices?presets=1")
      .then((r) => (r.ok ? r.json() : null))
      .then((body: { presets?: DiscountPresetItem[] } | null) => {
        if (Array.isArray(body?.presets) && body.presets.length > 0) {
          setDiscountPresets(body.presets);
        }
      })
      .catch(() => {});
  }, [session?.staffId]);

  useEffect(() => {
    const gradeRate = selectedCustomer?.gradeDefaultDiscountRate ?? 0;
    if (!session || !selectedCustomer?.id) {
      setCustomerSpecialPrices([]);
      applyCustomerSpecialRulesToCart([], 0);
      return;
    }
    let cancelled = false;
    fetch(`/api/customer-special-prices?customerId=${selectedCustomer.id}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((body: { items?: CustomerSpecialPriceRecord[] } | null) => {
        if (cancelled) return;
        const rules = Array.isArray(body?.items) ? body.items : [];
        setCustomerSpecialPrices(rules);
        applyCustomerSpecialRulesToCart(rules, gradeRate);
      })
      .catch(() => {
        if (!cancelled) applyCustomerSpecialRulesToCart([], gradeRate);
      });
    return () => {
      cancelled = true;
    };
  }, [session?.staffId, selectedCustomer?.id, selectedCustomer?.gradeDefaultDiscountRate]);

  useEffect(() => {
    const handleOnline = () => {
      try {
        const raw = localStorage.getItem(OFFLINE_QUEUE_KEY);
        const arr = raw ? (JSON.parse(raw) as unknown[]) : [];
        if (Array.isArray(arr) && arr.length > 0) {
          void flushOfflineOutbox();
        }
      } catch {
        // ignore storage parse error
      }
    };
    window.addEventListener("online", handleOnline);
    return () => window.removeEventListener("online", handleOnline);
  }, []);

  // ---- derived values -------------------------------------------------------
  const promoResult = useMemo(
    () =>
      applyPromotionRules(
        cart.map((c) => ({
          sku: c.item.sku,
          categoryC1: c.item.categoryC1,
          quantity: c.quantity,
          unitPriceHkd: getLineUnitPrice(c),
          discountRate: c.discountRate,
          isFixedPrice: c.item.isFixedPrice,
          allowItemDiscount: c.item.allowItemDiscount,
          skipAutoPromo: c.skipAutoPromo,
        })),
        promoRules,
      ),
    [cart, promoRules],
  );

  const rawSubBeforeCoupon = useMemo(
    () =>
      Math.max(
        0,
        Number(
          (
            cart.reduce((sum, c, idx) => {
              const rate = promoRules.length > 0 ? (promoResult.lines[idx]?.discountRate ?? c.discountRate) : c.discountRate;
              const lineRaw = Math.max(0, c.quantity * getLineUnitPrice(c) * (1 - rate) - (c.fixedDiscountHkd ?? 0));
              return sum + lineRaw;
            }, 0) - promoResult.billDiscountHkd
          ).toFixed(2),
        ),
      ),
    [cart, promoRules.length, promoResult.lines, promoResult.billDiscountHkd],
  );

  const appliedCouponDiscountHkd =
    appliedCoupon && rawSubBeforeCoupon + 1e-6 >= appliedCoupon.minSpendHkd
      ? Number(Math.min(appliedCoupon.faceValueHkd, rawSubBeforeCoupon).toFixed(2))
      : 0;

  const lineCouponShares = useMemo(() => {
    let couponLeft = appliedCouponDiscountHkd;
    return cart.map((c, idx) => {
      const rate = promoRules.length > 0 ? (promoResult.lines[idx]?.discountRate ?? c.discountRate) : c.discountRate;
      const lineBaseNet = Math.max(0, Number((c.quantity * getLineUnitPrice(c) * (1 - rate) - (c.fixedDiscountHkd ?? 0)).toFixed(2)));
      const share = couponLeft > 0.001 && lineBaseNet > 0 ? Number(Math.min(couponLeft, lineBaseNet).toFixed(2)) : 0;
      couponLeft = Number((couponLeft - share).toFixed(2));
      return share;
    });
  }, [cart, promoRules.length, promoResult.lines, appliedCouponDiscountHkd]);

  const totals = calculateBillTotals(
    cart.map((c, idx) => ({
      sku: c.item.sku,
      quantity: c.quantity,
      unitPriceHkd: getLineUnitPrice(c),
      discountRate: promoRules.length > 0 ? (promoResult.lines[idx]?.discountRate ?? c.discountRate) : c.discountRate,
      lineDiscountAmountHkd: Number(((c.fixedDiscountHkd ?? 0) + (lineCouponShares[idx] ?? 0)).toFixed(2)),
      dk: idx + 1,
    })),
    {
      roundLevel: runtimePosParams.roundLevel,
      billItemRound: runtimePosParams.billItemRound,
      billTotalRound: runtimePosParams.billTotalRound,
      billDiscountHkd: promoResult.billDiscountHkd,
    },
  );

  const preCouponPayableHkd = rawSubBeforeCoupon;
  const netPayableHkd = totals.netAmountHkd;
  const splitPaidTotal = Number(appliedSplits.reduce((s, p) => s + p.amountHkd, 0).toFixed(2));
  const effectiveDueBaseHkd = depositTargetInvoice
    ? depositTargetInvoice.balanceDueHkd
    : editingInvoiceNo && amendMode === "in_place"
      ? Math.max(0, Number((netPayableHkd - editingExistingPaidHkd).toFixed(2)))
      : netPayableHkd;
  const remainingDue = Math.max(0, Number((effectiveDueBaseHkd - splitPaidTotal).toFixed(2)));

  useEffect(() => {
    setPosUnsavedWork(
      cart.length > 0 || Boolean(editingInvoiceNo) || Boolean(depositTargetInvoice),
    );
  }, [cart.length, editingInvoiceNo, depositTargetInvoice]);

  const rawCrm = calculateCrmPoints(
    cart.map((c, idx) => ({
      sku: c.item.sku,
      categoryC1: c.item.categoryC1,
      quantity: c.quantity,
      lineNetAmountHkd: totals.lines[idx]?.netHkd ?? 0,
      excludeFromCrmBonus: c.item.excludeFromCrmBonus,
    })),
    selectedCustomer?.pointsBalance ?? 0,
    { enabledRids: crmEnabledRids },
  );
  const crm =
    docType === "SALES_RETURN"
      ? {
          ...rawCrm,
          earnedPoints: -rawCrm.earnedPoints,
          netPointDelta: -rawCrm.earnedPoints,
        }
      : rawCrm;

  const visibleTenders = useMemo(() => {
    const pmMap = new Map(payMethodsCfg.map((p) => [p.code, p]));
    const base = TENDERS.filter((t) => {
      if (t.key === "UNPAID_INVOICE") {
        return (
          effectivePerms.ISSUE_INVOICE !== false &&
          effectivePerms.TXN_SALES_INVOICE !== false &&
          (session?.roleLevel ?? 5) >= runtimePosParams.authorityThresholds.issueInvoice
        );
      }
      if (t.key === "OCTOPUS" && !terminalFlags.octopusEnabled) return false;
      const pm = pmMap.get(t.key);
      if (pm && !pm.active) return false;
      return true;
    }).map((t) => {
      if (t.key === "UNPAID_INVOICE") return t;
      const pm = pmMap.get(t.key);
      if (pm?.nameZh && pm.nameZh.trim() && pm.nameZh.trim() !== SEED_PAY_METHOD_ZH[t.key]) {
        return { ...t, zh: pm.nameZh.trim() };
      }
      return t;
    });
    const builtinKeys = new Set<string>(TENDERS.map((t) => t.key));
    const customExtras = payMethodsCfg
      .filter((pm) => pm.active && !builtinKeys.has(pm.code))
      .map((pm) => ({
        key: pm.code as TenderChoice,
        zh: pm.nameZh || pm.code,
        en: pm.nameEn || pm.code,
      }));
    return [...base, ...customExtras];
  }, [payMethodsCfg, effectivePerms, session?.roleLevel, runtimePosParams.authorityThresholds.issueInvoice, terminalFlags.octopusEnabled]);

  const octopusTargetAmount = remainingDue > 0 ? remainingDue : netPayableHkd;
  const octopusValidation = validateOctopusAmountHkd(octopusTargetAmount);
  const selectedLine = useMemo(
    () => (primaryLineId ? cart.find((c) => c.lineId === primaryLineId) ?? null : null),
    [cart, primaryLineId],
  );
  const grossAmount = totals.grossAmountHkd;
  const lineDiscountTotal = Number((totals.discountAmountHkd + promoResult.billDiscountHkd + appliedCouponDiscountHkd).toFixed(2));

  const cashTendered = Number(entryBuffer);
  const changeDue =
    tenderMode && selectedTender === "CASH" && cashTendered > remainingDue
      ? cashTendered - remainingDue
      : 0;

  const activeQuickMenu = useMemo(
    () => retailMenus.find((x) => x.id === activeMenuId) ?? retailMenus[0] ?? null,
    [retailMenus, activeMenuId],
  );

  const quickPickTabEntries = useMemo((): Array<{ id?: number; ft: number; label: string }> => {
    if (!activeQuickMenu) return [];
    const tabDef = LEGACY_BBG_TABS[activeQuickMenu.code] ?? {};
    const presentFts = Array.from(new Set(activeQuickMenu.buttons.map((b) => b.ft ?? 0))).sort((a, b) => a - b);
    const metaTabs = activeQuickMenu.tabs ?? [];
    if (metaTabs.length > 0) {
      if (quickPickEditMode || presentFts.length === 0) {
        return metaTabs.map((t) => ({ id: t.id, ft: t.ft, label: t.labelZh || t.labelEn || `頁 ${t.ft + 1}` }));
      }
      const allowedSet = new Set([...presentFts, activeFt]);
      return metaTabs
        .filter((t) => allowedSet.has(t.ft))
        .map((t) => ({ id: t.id, ft: t.ft, label: t.labelZh || t.labelEn || `頁 ${t.ft + 1}` }));
    }
    return presentFts.map((ft) => ({ ft, label: tabDef[ft] ?? `頁 ${ft + 1}` }));
  }, [activeQuickMenu, quickPickEditMode, activeFt]);

  async function refreshCatalogAndMenus() {
    try {
      const res = await fetch("/api/categories");
      if (res.ok) {
        const data = (await res.json()) as {
          categories?: Array<{ id: number; legacyC1: number; nameZh: string; nameEn: string; posMenu?: { id: number } | null }>;
          posMenus?: PosMenuGroup[];
        };
        if (Array.isArray(data.categories)) {
          setAllCategoriesMeta(data.categories);
          setStoreCategories(
            data.categories.map((c) => ({ legacyC1: c.legacyC1, nameZh: c.nameZh, nameEn: c.nameEn })),
          );
        }
        if (Array.isArray(data.posMenus)) {
          setPosMenus(data.posMenus);
          const retail = data.posMenus.filter((m) => m.code !== "BBG_92");
          setActiveMenuId((prev) =>
            prev !== null && retail.some((m) => m.id === prev) ? prev : (retail[0]?.id ?? null),
          );
        }
      }
    } catch {
      // ignore offline
    }
    if (rightPanel === "products") {
      void runProductSearch(productQuery, productPage);
    }
  }

  async function postPosQuickCategoryAction(payload: Record<string, unknown>) {
    setPosQuickBusy(true);
    try {
      const res = await fetch("/api/categories", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, managerPin: posQuickPin.trim() || undefined }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        error?: string;
        id?: number;
        legacyC1s1?: number;
        categories?: Array<{ id: number; legacyC1: number; nameZh: string; nameEn: string; posMenu?: { id: number } | null }>;
        posMenus?: PosMenuGroup[];
      };
      if (!res.ok) {
        if (res.status === 403) setPosQuickNeedsPin(true);
        setStatusMessage(data.error ?? "操作失敗 (需要 L4+ 權限)");
        return null;
      }
      setPosQuickNeedsPin(false);
      if (Array.isArray(data.categories)) {
        setAllCategoriesMeta(data.categories);
        setStoreCategories(
          data.categories.map((c) => ({ legacyC1: c.legacyC1, nameZh: c.nameZh, nameEn: c.nameEn })),
        );
      }
      if (Array.isArray(data.posMenus)) {
        setPosMenus(data.posMenus);
      }
      return data;
    } finally {
      setPosQuickBusy(false);
    }
  }

  useEffect(() => {
    if (!posQuickSlotModal || posQuickSlotModal.mode !== "existing") return;
    let cancelled = false;
    fetch(`/api/products?q=${encodeURIComponent(posQuickSlotModal.existingQuery)}&page=1&pageSize=20&active=active`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { items?: PosProduct[] } | null) => {
        if (!cancelled && Array.isArray(data?.items)) setPosQuickSlotSearchResults(data.items);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [posQuickSlotModal?.mode, posQuickSlotModal?.existingQuery]);

  async function openPosAddMenuCatModal() {
    await refreshCatalogAndMenus();
    setPosCatModalMode("existing");
    setPosCatNewZh("");
    setPosCatNewEn("");
    setPosCatModalOpen(true);
  }

  async function handleSavePosQuickSlot() {
    if (!posQuickSlotModal || !activeQuickMenu) return;
    if (posQuickSlotModal.mode === "existing") {
      if (!posQuickSlotModal.selectedProduct) {
        setStatusMessage("請先點選一件貨品");
        return;
      }
      const res = await postPosQuickCategoryAction({
        action: "upsert_pos_button",
        menuId: activeQuickMenu.id,
        productId: posQuickSlotModal.selectedProduct.id ?? posQuickSlotModal.selectedProduct.productId ?? undefined,
        sku: posQuickSlotModal.selectedProduct.sku,
        ft: activeFt,
        bli: posQuickSlotModal.slot,
        labelZh: posQuickSlotModal.labelZh.trim() || posQuickSlotModal.selectedProduct.nameZh,
        labelEn: posQuickSlotModal.labelEn.trim() || posQuickSlotModal.selectedProduct.nameEn,
        colorHex: posQuickSlotModal.colorHex || null,
      });
      if (res) {
        setStatusMessage(`已更新快捷按鈕 #${posQuickSlotModal.slot}`);
        setPosQuickSlotModal(null);
      }
      return;
    }

    if (!posQuickSlotModal.newSku.trim() || !posQuickSlotModal.newNameZh.trim()) {
      setStatusMessage("請填寫新貨品編碼 (SKU) 及中文名稱");
      return;
    }
    setPosQuickBusy(true);
    try {
      const targetC1 = activeQuickMenu.legacyC1 ?? 5;
      const res = await fetch("/api/products", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          barcode: posQuickSlotModal.newSku.trim(),
          ubc: posQuickSlotModal.newUbc.trim(),
          nameZh: posQuickSlotModal.newNameZh.trim(),
          nameEn: posQuickSlotModal.newNameZh.trim(),
          legacyC1: targetC1,
          legacyC1s1: activeFt,
          sellPriceHkd: Number(posQuickSlotModal.newPrice || 0),
          managerPin: posQuickPin.trim() || undefined,
          assignPosButton: {
            menuId: activeQuickMenu.id,
            ft: activeFt,
            bli: posQuickSlotModal.slot,
            labelZh: posQuickSlotModal.labelZh.trim() || posQuickSlotModal.newNameZh.trim(),
            labelEn: posQuickSlotModal.labelEn.trim() || posQuickSlotModal.newNameZh.trim(),
            colorHex: posQuickSlotModal.colorHex || null,
          },
        }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok) {
        if (res.status === 403) setPosQuickNeedsPin(true);
        setStatusMessage(data.error ?? "新增貨品並加入按鈕失敗");
        return;
      }
      setPosQuickNeedsPin(false);
      await refreshCatalogAndMenus();
      setStatusMessage(`已建立新貨品 ${posQuickSlotModal.newSku.trim()} 並加入快捷按鈕 #${posQuickSlotModal.slot}`);
      setPosQuickSlotModal(null);
    } finally {
      setPosQuickBusy(false);
    }
  }

  const quickPickSlots = useMemo(() => {
    const tabButtons = activeQuickMenu
      ? activeQuickMenu.buttons.filter((b) => (b.ft ?? 0) === activeFt)
      : products.slice(0, 25);
    const hasBli = tabButtons.some((b) => typeof b.bli === "number" && b.bli > 0);
    return Array.from({ length: 25 }, (_, idx) => {
      const slot = idx + 1;
      const item = hasBli ? (tabButtons.find((b) => b.bli === slot) ?? null) : (tabButtons[idx] ?? null);
      return { slot, item };
    });
  }, [activeQuickMenu, activeFt, products]);

  function selectQuickPickMenu(menu: PosMenuGroup) {
    setActiveMenuId(menu.id);
    setActiveFt(getMinFtForMenu(menu));
  }

  // ---- data helpers ---------------------------------------------------------
  const productSearchSeqRef = useRef(0);
  const customerSearchSeqRef = useRef(0);
  const staffSearchSeqRef = useRef(0);

  async function runProductSearch(q: string, page = 1) {
    const seq = ++productSearchSeqRef.current;
    setProductQuery(q);
    setPickerLoading(true);
    try {
      const res = await fetch(`/api/products?q=${encodeURIComponent(q)}&page=${page}&pageSize=12`);
      if (seq !== productSearchSeqRef.current) return;
      if (res.ok) {
        const data = (await res.json()) as { items: PosProduct[]; total: number; page: number };
        if (seq !== productSearchSeqRef.current) return;
        setProducts(data.items);
        setProductTotal(data.total);
        setProductPage(data.page);
      }
    } catch {
      // ignore offline
    } finally {
      if (seq === productSearchSeqRef.current) setPickerLoading(false);
    }
  }

  async function runCustomerSearch(
    q: string,
    page = 1,
    scopeOverride?: "all" | "id" | "name" | "phone",
    sortOverride?: "newest_id" | "points",
  ) {
    const seq = ++customerSearchSeqRef.current;
    const activeScope = scopeOverride ?? memberSearchScope;
    const activeSort = sortOverride ?? memberSortBy;
    setCustomerQuery(q);
    setPickerLoading(true);
    try {
      const params = new URLSearchParams({
        q,
        page: String(page),
        pageSize: "12",
        searchField: activeScope,
        sortBy: activeSort,
      });
      const res = await fetch(`/api/customers?${params.toString()}`);
      if (seq !== customerSearchSeqRef.current) return;
      if (res.ok) {
        const data = (await res.json()) as { customers: PosCustomer[]; total: number; page: number };
        if (seq !== customerSearchSeqRef.current) return;
        setCustomers(data.customers);
        setCustomerTotal(data.total);
        setCustomerPage(data.page);
      }
    } catch {
      // ignore offline
    } finally {
      if (seq === customerSearchSeqRef.current) setPickerLoading(false);
    }
  }

  async function runStaffSearch(q: string, page = 1) {
    const seq = ++staffSearchSeqRef.current;
    setStaffQuery(q);
    setPickerLoading(true);
    try {
      const res = await fetch(`/api/staff?q=${encodeURIComponent(q)}&page=${page}&pageSize=12`);
      if (seq !== staffSearchSeqRef.current) return;
      if (res.ok) {
        const data = (await res.json()) as { items: PosStaff[]; total: number; page: number };
        if (seq !== staffSearchSeqRef.current) return;
        setStaffItems(data.items);
        setStaffTotal(data.total);
        setStaffPage(data.page);
      }
    } catch {
      // ignore offline
    } finally {
      if (seq === staffSearchSeqRef.current) setPickerLoading(false);
    }
  }

  useEffect(() => {
    if (rightPanel === "products") void runProductSearch(productQuery, productPage);
    if (rightPanel === "members") void runCustomerSearch(customerQuery, customerPage);
    if (rightPanel === "staff") void runStaffSearch(staffQuery, staffPage);
  }, [rightPanel]);

  function showMsg(code: string, text: string) {
    setCompletedInvoiceNo(null);
    setMsg({ code, text });
  }

  function showLegacyMsg(code: string, values: Record<string, string | number> = {}) {
    showMsg(code, formatLegacyMessage(code, language, values));
  }

  // ---- cart & harp S/N & special pricing operations -------------------------
  function selectSingleLine(lineId: string | null) {
    setSelectedLineIds(lineId ? [lineId] : []);
    setAnchorLineId(lineId);
  }

  function handleCartRowClick(lineId: string, idx: number, e: React.MouseEvent) {
    if (e.shiftKey) {
      const anchorIdx = anchorLineId ? cart.findIndex((c) => c.lineId === anchorLineId) : -1;
      if (anchorIdx < 0) {
        selectSingleLine(lineId);
        return;
      }
      const lo = Math.min(anchorIdx, idx);
      const hi = Math.max(anchorIdx, idx);
      const rangeIds = cart.slice(lo, hi + 1).map((c) => c.lineId);
      if (e.ctrlKey || e.metaKey) {
        setSelectedLineIds((prev) => Array.from(new Set([...prev, ...rangeIds])));
      } else {
        setSelectedLineIds(rangeIds);
      }
      return;
    }
    if (e.ctrlKey || e.metaKey) {
      setSelectedLineIds((prev) =>
        prev.includes(lineId) ? prev.filter((id) => id !== lineId) : [...prev, lineId],
      );
      setAnchorLineId(lineId);
      return;
    }
    if (selectedLineIds.length === 1 && selectedLineIds[0] === lineId) {
      selectSingleLine(null);
    } else {
      selectSingleLine(lineId);
    }
  }

  function getSpecialPatchForProduct(item: PosProduct): {
    overrideUnitPriceHkd?: number;
    discountRate: number;
    isCustomerSpecialPrice?: boolean;
    isGradeDiscount?: boolean;
  } {
    const rule = customerSpecialPrices.find((r) => r.sku.toLowerCase() === item.sku.toLowerCase());
    if (rule && !item.isFixedPrice) {
      if (rule.pricingMode === "PRICE" && rule.specialPriceHkd !== null) {
        return {
          overrideUnitPriceHkd: rule.specialPriceHkd,
          discountRate: 0,
          isCustomerSpecialPrice: true,
        };
      }
      if (rule.pricingMode === "DISCOUNT" && rule.discountRate !== null && item.allowItemDiscount !== false) {
        return {
          discountRate: rule.discountRate,
          isCustomerSpecialPrice: true,
        };
      }
    }
    const gradeRate = selectedCustomer?.gradeDefaultDiscountRate ?? 0;
    if (gradeRate > 0 && !item.isFixedPrice && item.allowItemDiscount !== false) {
      return {
        discountRate: gradeRate,
        isGradeDiscount: true,
      };
    }
    return { discountRate: 0 };
  }

  function addItem(item: PosProduct, qty?: number, explicitSerialNo?: string, preserveEntryBuffer = false) {
    const addQty = qty ?? pendingQty;
    setOctopusApprovedInfo(null);
    const specialPatch = getSpecialPatchForProduct(item);

    if (explicitSerialNo && explicitSerialNo.trim() !== "") {
      const sn = explicitSerialNo.trim();
      const newLineId = makeLineId();
      setCart((prev) => [
        ...prev,
        {
          lineId: newLineId,
          item,
          quantity: 1,
          ...specialPatch,
          serialNo: sn,
        },
      ]);
      selectSingleLine(newLineId);
      setPendingQty(1);
      if (!preserveEntryBuffer) setEntryBuffer("");
      setStatusMessage(`已加入豎琴 ${item.sku}（S/N: ${sn}）`);
      return;
    }

    const usedSns = new Set(
      cart
        .map((c) => (c.serialNo ?? "").trim().toLowerCase())
        .filter(Boolean),
    );
    const itemUbcLower = item.ubc?.trim().toLowerCase() ?? "";
    const candidates = availableHarps.filter(
      (h) =>
        (h.sku.toLowerCase() === item.sku.toLowerCase() ||
          (itemUbcLower !== "" && Boolean(h.ubc) && h.ubc.toLowerCase() === itemUbcLower)) &&
        h.serialNo.trim() !== "" &&
        !usedSns.has(h.serialNo.trim().toLowerCase()),
    );

    if (candidates.length > 0) {
      const newLineId = makeLineId();
      setCart((prev) => [
        ...prev,
        {
          lineId: newLineId,
          item,
          quantity: 1,
          ...specialPatch,
        },
      ]);
      selectSingleLine(newLineId);
      setPendingQty(1);
      if (!preserveEntryBuffer) setEntryBuffer("");
      setHarpSnPrompt({ lineId: newLineId, item, candidates });
      return;
    }

    const existing = cart.find((x) => x.item.sku === item.sku && !x.serialNo);
    if (existing) {
      setCart((prev) =>
        prev.map((entry) =>
          entry.lineId === existing.lineId ? { ...entry, quantity: entry.quantity + addQty } : entry,
        ),
      );
      selectSingleLine(existing.lineId);
    } else {
      const newLineId = makeLineId();
      setCart((prev) => [
        ...prev,
        {
          lineId: newLineId,
          item,
          quantity: addQty,
          ...specialPatch,
        },
      ]);
      selectSingleLine(newLineId);
    }
    setPendingQty(1);
    if (!preserveEntryBuffer) setEntryBuffer("");
  }

  async function handleAddHarpFromPanel(harp: {
    sku: string;
    ubc: string;
    model: string;
    color: string;
    serialNo: string;
    sellingPriceHkd: number | null;
  }) {
    const code = harp.sku.trim() || harp.ubc.trim();
    let product = code ? await resolveProductByCode(code) : null;
    if (!product) {
      product = {
        sku: code || harp.serialNo || `HARP-${Date.now()}`,
        ubc: harp.ubc || code || "",
        nameZh: harp.model,
        nameEn: harp.model,
        colorName: harp.color || "",
        sizeName: "",
        categoryC1: 3,
        unitPriceHkd: harp.sellingPriceHkd ?? 0,
        excludeFromCrmBonus: false,
      };
    }
    setShowHarpPanel(false);
    addItem(product, 1, harp.serialNo || undefined);
  }

  function removeSelectedLines(idsOverride?: string[]) {
    if ((session?.roleLevel ?? 5) < runtimePosParams.authorityThresholds.cancelLine) {
      showMsg("026", `權限不足：取消項目需要 L${runtimePosParams.authorityThresholds.cancelLine}+`);
      return;
    }
    const ids = idsOverride ?? selectedLineIds;
    if (ids.length === 0) return;
    const idSet = new Set(ids);
    setOctopusApprovedInfo(null);
    setCart((prev) => prev.filter((c) => !idSet.has(c.lineId)));
    selectSingleLine(null);
    setStatusMessage(ids.length > 1 ? `已刪除已選 ${ids.length} 項貨品` : "已刪除所選貨品");
  }

  /** 數量 key: buffer applies to the selected line, else becomes the next-item quantity. */
  function applyQuantity() {
    const n = Math.max(1, parseInt(entryBuffer || "1", 10) || 1);
    if (selectedLine) {
      setOctopusApprovedInfo(null);
      setCart((prev) =>
        prev.map((c) => (c.lineId === selectedLine.lineId ? { ...c, quantity: n } : c)),
      );
    } else {
      setPendingQty(n);
      setStatusMessage(`數量設定為 ${n}（下一貨品）`);
    }
    setEntryBuffer("");
  }

  async function tryApplyCouponCode(rawCode: string, silentIfMissing = false): Promise<boolean> {
    const code = rawCode.trim().toUpperCase();
    if (!code) return false;
    setCouponBusy(true);
    try {
      const res = await fetch(
        `/api/erun-maint?section=validate_coupon&code=${encodeURIComponent(code)}&subtotal=${encodeURIComponent(String(preCouponPayableHkd))}`,
      );
      const body = (await res.json()) as { ok?: boolean; coupon?: AppliedCouponState; error?: string };
      if (!res.ok || !body.coupon) {
        if (!silentIfMissing) {
          setStatusMessage(body.error ?? `優惠券 ${code} 無效`);
        }
        return false;
      }
      setAppliedCoupon(body.coupon);
      setCouponInput("");
      setStatusMessage(`已套用優惠券 ${body.coupon.code}（減 ${formatHkd(body.coupon.faceValueHkd)}）`);
      return true;
    } catch {
      return false;
    } finally {
      setCouponBusy(false);
    }
  }

  function normalizePosInputCode(raw: string): string {
    return raw
      .replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
      .replace(/\u3000/g, " ")
      .trim();
  }

  async function resolveProductByCode(rawCode: string): Promise<PosProduct | null> {
    const code = normalizePosInputCode(rawCode);
    if (!code) return null;
    const lower = code.toLowerCase();
    let hit = products.find(
      (p) => p.sku.toLowerCase() === lower || Boolean(p.ubc && p.ubc.toLowerCase() === lower),
    );
    if (!hit) {
      try {
        const exactRes = await fetch(`/api/products?exactCode=${encodeURIComponent(code)}`);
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
        const res = await fetch(`/api/products?q=${encodeURIComponent(code)}&active=active&page=1&pageSize=200`);
        if (res.ok) {
          const data = (await res.json()) as { items: PosProduct[] };
          hit = data.items.find(
            (p) => p.sku.toLowerCase() === lower || Boolean(p.ubc && p.ubc.toLowerCase() === lower),
          );
        }
      } catch {
        // ignore offline/network error
      }
    }
    return hit ?? null;
  }

  /** Barcode / UBC entry & retailsf prefix operators (* / [ > = x). */
  async function commitBarcode(raw?: string) {
    const code = normalizePosInputCode(raw ?? entryBuffer);
    if (!code) return;

    const multiQtyMatch = code.match(/^\*(\d+)\*(.+)$/);
    if (multiQtyMatch) {
      const qty = Math.max(1, parseInt(multiQtyMatch[1]!, 10) || 1);
      const targetCode = multiQtyMatch[2]!.trim();
      setEntryBuffer("");
      if (!targetCode) return;
      const hit = await resolveProductByCode(targetCode);
      if (!hit) {
        showLegacyMsg("017", { barcode: targetCode });
        return;
      }
      addItem(hit, qty);
      return;
    }

    const qtyPrefixMatch = code.match(/^\*(\d+)$/);
    if (qtyPrefixMatch) {
      const n = Math.max(1, parseInt(qtyPrefixMatch[1]!, 10) || 1);
      setPendingQty(n);
      setEntryBuffer("");
      setStatusMessage(`起始數量設定為 ${n}（下一貨品）`);
      return;
    }

    const changeMatch = code.match(/^\/(\d+(?:\.\d+)?)$/);
    if (changeMatch) {
      const amt = Number(changeMatch[1]!);
      setTenderMode(true);
      setSelectedTender("CASH");
      setEntryBuffer(changeMatch[1]!);
      setStatusMessage(`找續計算：客付 ${formatHkd(amt)}`);
      return;
    }

    const itemDiscMatch = code.match(/^\[(\d+(?:\.\d+)?)$/);
    if (itemDiscMatch) {
      if (selectedLineIds.length === 0 || !selectedLine) {
        showLegacyMsg("021");
        return;
      }
      const targetLines = cart.filter((c) => selectedLineSet.has(c.lineId));
      const eligible = targetLines.filter((c) => !c.item.isFixedPrice && c.item.allowItemDiscount !== false);
      if (eligible.length === 0) {
        showLegacyMsg("026");
        return;
      }
      const pct = Number(itemDiscMatch[1]!);
      if (pct > 100) {
        showLegacyMsg("020");
        return;
      }
      const nextRate = Number((pct / 100).toFixed(4));
      setOctopusApprovedInfo(null);
      setCart((prev) =>
        prev.map((c) =>
          selectedLineSet.has(c.lineId) && !c.item.isFixedPrice && c.item.allowItemDiscount !== false
            ? { ...c, discountRate: nextRate, isCustomerSpecialPrice: false }
            : c,
        ),
      );
      setEntryBuffer("");
      setStatusMessage(
        eligible.length > 1
          ? `已選 ${eligible.length} 項項折 ${pct}%`
          : `${selectedLine.item.sku} 項折 ${pct}%`,
      );
      return;
    }

    const allDiscMatch = code.match(/^>(\d+(?:\.\d+)?)$/);
    if (allDiscMatch) {
      if (cart.length === 0) {
        showLegacyMsg("022");
        return;
      }
      const eligible = cart.filter((c) => !c.item.isFixedPrice && c.item.allowItemDiscount !== false);
      if (eligible.length === 0) {
        showLegacyMsg("026");
        return;
      }
      const pct = Number(allDiscMatch[1]!);
      if (pct > 100) {
        showLegacyMsg("020");
        return;
      }
      const rate = Number((pct / 100).toFixed(4));
      setOctopusApprovedInfo(null);
      setCart((prev) =>
        prev.map((c) =>
          c.item.isFixedPrice || c.item.allowItemDiscount === false ? c : { ...c, discountRate: rate },
        ),
      );
      setEntryBuffer("");
      setStatusMessage(`多項折 ${pct}% 已套用可折貨品`);
      return;
    }

    const chgQtyMatch = code.match(/^=(\d+)$/);
    if (chgQtyMatch) {
      const n = Math.max(1, parseInt(chgQtyMatch[1]!, 10) || 1);
      if (selectedLine) {
        setOctopusApprovedInfo(null);
        setCart((prev) =>
          prev.map((c) => (c.lineId === selectedLine.lineId ? { ...c, quantity: n } : c)),
        );
        setStatusMessage(`${selectedLine.item.sku} 數量改為 ${n}`);
      } else {
        setPendingQty(n);
        setStatusMessage(`數量設定為 ${n}（下一貨品）`);
      }
      setEntryBuffer("");
      return;
    }

    if (/^[xX]$/.test(code)) {
      if (selectedLineIds.length === 0) {
        showLegacyMsg("021");
        return;
      }
      removeSelectedLines();
      setEntryBuffer("");
      return;
    }

    setEntryBuffer("");
    const hit = await resolveProductByCode(code);
    if (!hit) {
      if (cart.length > 0 && code.includes("-") && (await tryApplyCouponCode(code, true))) {
        return;
      }
      try {
        const searchRes = await fetch(`/api/products?q=${encodeURIComponent(code)}&active=active&page=1&pageSize=12`);
        if (searchRes.ok) {
          const searchData = (await searchRes.json()) as { items: PosProduct[]; total: number };
          if (searchData.items.length === 1 && searchData.total === 1) {
            addItem(searchData.items[0]!, undefined, undefined, true);
            return;
          }
          if (searchData.items.length > 0) {
            setProducts(searchData.items);
            setProductTotal(searchData.total);
            setProductPage(1);
            setProductQuery(code);
            setRightPanel("products");
            setStatusMessage(`找到 ${searchData.total} 項符合「${code}」的貨品，請於右方清單點選加入`);
            return;
          }
        }
      } catch {
        // fall through to 017
      }
      showLegacyMsg("017", { barcode: code });
      return;
    }
    addItem(hit, undefined, undefined, true);
  }

  /** Item2 (貨品編號 / 名稱): add exact/unique match directly, or open right-hand 貨品 list on Enter. */
  async function commitProductQuery(raw?: string, keepQueryInput = false) {
    const q = normalizePosInputCode(raw ?? productQuery);
    if (!q) {
      setRightPanel("products");
      void runProductSearch("", 1);
      return;
    }
    if (!keepQueryInput) setProductQuery("");
    const exactHit = await resolveProductByCode(q);
    if (exactHit) {
      addItem(exactHit, undefined, undefined, true);
      return;
    }
    setPickerLoading(true);
    try {
      const res = await fetch(`/api/products?q=${encodeURIComponent(q)}&active=active&page=1&pageSize=12`);
      if (res.ok) {
        const data = (await res.json()) as { items: PosProduct[]; total: number; page: number };
        setProducts(data.items);
        setProductTotal(data.total);
        setProductPage(data.page);
        if (data.items.length === 1 && data.total === 1) {
          addItem(data.items[0]!, undefined, undefined, true);
          return;
        }
        if (!keepQueryInput) setProductQuery((cur) => cur || q);
        setRightPanel("products");
        if (data.items.length > 0) {
          setStatusMessage(`找到 ${data.total} 項符合「${q}」的貨品，請於右方清單點選加入`);
        } else {
          showLegacyMsg("017", { barcode: q });
        }
        return;
      }
    } catch {
      // ignore network error
    } finally {
      setPickerLoading(false);
    }
    showLegacyMsg("017", { barcode: q });
  }

  /** Next rate in the legacy discount cycle (safe under noUncheckedIndexedAccess). */
  function nextDiscount(current: number): number {
    const idx = LINE_DISCOUNTS.indexOf(current);
    return LINE_DISCOUNTS[(idx + 1) % LINE_DISCOUNTS.length] ?? 0;
  }

  /** 項折: apply numeric entryBuffer % if entered, else cycle selected line(s) discount rate. */
  function cycleLineDiscount() {
    if (selectedLineIds.length === 0 || !selectedLine) {
      showLegacyMsg("021");
      return;
    }
    const targetLines = cart.filter((c) => selectedLineSet.has(c.lineId));
    const eligible = targetLines.filter((c) => !c.item.isFixedPrice && c.item.allowItemDiscount !== false);
    if (eligible.length === 0) {
      showLegacyMsg("026");
      return;
    }
    const raw = entryBuffer.trim();
    if (raw !== "" && /^\d+(?:\.\d+)?$/.test(raw)) {
      const pct = Number(raw);
      if (pct > 100) {
        showLegacyMsg("020");
        return;
      }
      if (runtimePosParams.discReasonMandatory && pct > 0 && !selectedLine.notes?.trim() && !/\[優惠:/.test(notes)) {
        setStatusMessage("系統設定要求折扣必須選擇折扣原因（請於「優惠」面板點選折扣原因）");
        return;
      }
      const next = Number((pct / 100).toFixed(4));
      setOctopusApprovedInfo(null);
      setCart((prev) =>
        prev.map((c) =>
          selectedLineSet.has(c.lineId) && !c.item.isFixedPrice && c.item.allowItemDiscount !== false
            ? { ...c, discountRate: next, isCustomerSpecialPrice: false }
            : c,
        ),
      );
      setEntryBuffer("");
      setStatusMessage(
        eligible.length > 1
          ? `已選 ${eligible.length} 項項折 ${pct}%`
          : `${selectedLine.item.sku} 項折 ${pct}%`,
      );
      return;
    }
    const next = nextDiscount(eligible[0]!.discountRate);
    setOctopusApprovedInfo(null);
    setCart((prev) =>
      prev.map((c) =>
        selectedLineSet.has(c.lineId) && !c.item.isFixedPrice && c.item.allowItemDiscount !== false
          ? { ...c, discountRate: next, isCustomerSpecialPrice: false }
          : c,
      ),
    );
    setStatusMessage(
      eligible.length > 1
        ? `已選 ${eligible.length} 項項折 ${(next * 100).toFixed(0)}%`
        : `${selectedLine.item.sku} 項折 ${(next * 100).toFixed(0)}%`,
    );
  }

  /** 全單9折: one-click 10% discount across all discountable items in cart. */
  function applyWholeBillTenPercentOff() {
    if (cart.length === 0) {
      showLegacyMsg("022");
      return;
    }
    const eligible = cart.filter((c) => !c.item.isFixedPrice && c.item.allowItemDiscount !== false);
    if (eligible.length === 0) {
      showLegacyMsg("026");
      return;
    }
    setCart((prev) =>
      prev.map((line) =>
        !line.item.isFixedPrice && line.item.allowItemDiscount !== false
          ? { ...line, discountRate: 0.1 }
          : line,
      ),
    );
    setEntryBuffer("");
    setStatusMessage("全單9折 (10%) 已套用可折貨品");
  }

  /** 單折: apply numeric entryBuffer % if entered, else cycle one discount rate across discountable lines. */
  function applyBillDiscount() {
    if (cart.length === 0) {
      showLegacyMsg("022");
      return;
    }
    const eligible = cart.filter((c) => !c.item.isFixedPrice && c.item.allowItemDiscount !== false);
    if (eligible.length === 0) {
      showLegacyMsg("026");
      return;
    }
    const raw = entryBuffer.trim();
    if (raw !== "" && /^\d+(?:\.\d+)?$/.test(raw)) {
      const pct = Number(raw);
      if (pct > 100) {
        showLegacyMsg("020");
        return;
      }
      if (runtimePosParams.discReasonMandatory && pct > 0 && !/\[優惠:/.test(notes)) {
        setStatusMessage("系統設定要求折扣必須選擇折扣原因（請於「優惠」面板點選折扣原因）");
        return;
      }
      const rate = Number((pct / 100).toFixed(4));
      setOctopusApprovedInfo(null);
      setCart((prev) =>
        prev.map((c) =>
          c.item.isFixedPrice || c.item.allowItemDiscount === false ? c : { ...c, discountRate: rate },
        ),
      );
      setEntryBuffer("");
      setStatusMessage(`單折 ${pct}% 已套用可折貨品`);
      return;
    }
    const rate = nextDiscount(eligible[0]?.discountRate ?? 0);
    setOctopusApprovedInfo(null);
    setCart((prev) =>
      prev.map((c) =>
        c.item.isFixedPrice || c.item.allowItemDiscount === false ? c : { ...c, discountRate: rate },
      ),
    );
    setStatusMessage(`單折 ${(rate * 100).toFixed(0)}% 已套用可折貨品`);
  }

  /** Ctl-Z 改總價: solve uniform discount rate on discountable lines to hit target bill total. */
  function overrideBillTotal() {
    if (cart.length === 0) {
      showLegacyMsg("022");
      return;
    }
    const raw = entryBuffer.trim();
    const target = Number(raw);
    if (!raw || !Number.isFinite(target) || target < 0 || target > grossAmount) {
      showLegacyMsg("027");
      return;
    }
    let fixedSum = 0;
    let discGross = 0;
    for (const c of cart) {
      const lineGross = c.quantity * getLineUnitPrice(c);
      if (c.item.isFixedPrice || c.item.allowItemDiscount === false) fixedSum += lineGross;
      else discGross += lineGross;
    }
    if (discGross <= 0 || target < fixedSum) {
      showLegacyMsg("026");
      return;
    }
    const rate = Math.max(0, Math.min(1, Number((1 - (target - fixedSum) / discGross).toFixed(6))));
    setOctopusApprovedInfo(null);
    setCart((prev) =>
      prev.map((c) =>
        c.item.isFixedPrice || c.item.allowItemDiscount === false ? c : { ...c, discountRate: rate },
      ),
    );
    setEntryBuffer("");
    setStatusMessage(`改總價目標 ${formatHkd(target)}`);
  }

  function moveSelection(delta: -1 | 1) {
    if (cart.length === 0) return;
    const curIdx = primaryLineId ? cart.findIndex((c) => c.lineId === primaryLineId) : -1;
    const nextIdx =
      curIdx < 0
        ? delta > 0
          ? 0
          : cart.length - 1
        : Math.max(0, Math.min(cart.length - 1, curIdx + delta));
    selectSingleLine(cart[nextIdx]!.lineId);
  }

  const canMoveSelectedUp = useMemo(
    () =>
      selectedLineIds.length > 0 &&
      cart.some((c, i) => i > 0 && selectedLineSet.has(c.lineId) && !selectedLineSet.has(cart[i - 1]!.lineId)),
    [cart, selectedLineIds.length, selectedLineSet],
  );

  const canMoveSelectedDown = useMemo(
    () =>
      selectedLineIds.length > 0 &&
      cart.some(
        (c, i) =>
          i < cart.length - 1 && selectedLineSet.has(c.lineId) && !selectedLineSet.has(cart[i + 1]!.lineId),
      ),
    [cart, selectedLineIds.length, selectedLineSet],
  );

  function moveCartLineOrder(delta: -1 | 1) {
    if (selectedLineIds.length === 0 || cart.length < 2) return;
    if (delta < 0 ? !canMoveSelectedUp : !canMoveSelectedDown) return;
    setCart((prev) => {
      const copy = [...prev];
      let moved = false;
      if (delta < 0) {
        for (let i = 1; i < copy.length; i++) {
          if (selectedLineSet.has(copy[i]!.lineId) && !selectedLineSet.has(copy[i - 1]!.lineId)) {
            const tmp = copy[i - 1]!;
            copy[i - 1] = copy[i]!;
            copy[i] = tmp;
            moved = true;
          }
        }
      } else {
        for (let i = copy.length - 2; i >= 0; i--) {
          if (selectedLineSet.has(copy[i]!.lineId) && !selectedLineSet.has(copy[i + 1]!.lineId)) {
            const tmp = copy[i + 1]!;
            copy[i + 1] = copy[i]!;
            copy[i] = tmp;
            moved = true;
          }
        }
      }
      return moved ? copy : prev;
    });
    if (selectedLineIds.length > 1) {
      setStatusMessage(
        delta < 0
          ? `已上移 ${selectedLineIds.length} 項貨品次序`
          : `已下移 ${selectedLineIds.length} 項貨品次序`,
      );
    } else {
      setStatusMessage(delta < 0 ? "已上移項目次序" : "已下移項目次序");
    }
  }

  function resolveDropPosition(
    clientY: number,
    rect: DOMRect,
    movingIds: string[],
    targetIdx: number,
  ): "before" | "after" {
    const midY = rect.top + rect.height / 2;
    if (Math.abs(clientY - midY) <= 1.5 && movingIds.length > 0) {
      const movingSet = new Set(movingIds);
      const firstMovedIdx = cart.findIndex((c) => movingSet.has(c.lineId));
      if (firstMovedIdx >= 0 && firstMovedIdx < targetIdx) {
        return "after";
      }
      return "before";
    }
    return clientY < midY ? "before" : "after";
  }

  function reorderCartByDrop(
    movingIds: string[],
    targetLineId: string | null,
    position: "before" | "after" = "before",
  ) {
    if (movingIds.length === 0) return;
    const movingSet = new Set(movingIds);
    if (targetLineId && movingSet.has(targetLineId)) return;

    const orderedMovingIds = cart.filter((c) => movingSet.has(c.lineId)).map((c) => c.lineId);
    if (orderedMovingIds.length === 0) return;

    setCart((prev) => {
      const movedItems = prev.filter((c) => movingSet.has(c.lineId));
      if (movedItems.length === 0) return prev;
      const remaining = prev.filter((c) => !movingSet.has(c.lineId));
      let insertIdx = remaining.length;
      if (targetLineId) {
        const targetIdx = remaining.findIndex((c) => c.lineId === targetLineId);
        if (targetIdx < 0) return prev;
        insertIdx = position === "after" ? targetIdx + 1 : targetIdx;
      }
      const next = [...remaining];
      next.splice(insertIdx, 0, ...movedItems);
      return next;
    });

    if (orderedMovingIds.length > 1) {
      setSelectedLineIds(orderedMovingIds);
      setStatusMessage(`已調整 ${orderedMovingIds.length} 項貨品次序`);
    } else {
      selectSingleLine(orderedMovingIds[0]!);
      setStatusMessage("已調整項目次序");
    }
  }

  function sortCartByCode() {
    if (cart.length < 2) return;
    setCart((prev) =>
      [...prev].sort((a, b) =>
        (a.item.ubc || a.item.sku).localeCompare(b.item.ubc || b.item.sku, undefined, { numeric: true }),
      ),
    );
    setStatusMessage("已按貨碼排序貨品項目");
  }

  function saveLineModalEdit() {
    if (!editingLineState) return;
    const targetLine = cart.find((c) => c.lineId === editingLineState.lineId);
    if (!targetLine) {
      setEditingLineState(null);
      return;
    }
    const qty = Math.max(1, parseInt(editingLineState.qty || "1", 10) || 1);
    const parsedPrice = Number(editingLineState.price);
    if (!targetLine.item.isFixedPrice && Number.isFinite(parsedPrice) && parsedPrice > runtimePosParams.maxChgPriceAmt) {
      showMsg("023", `改價金額不可超過上限 ${formatHkd(runtimePosParams.maxChgPriceAmt)}`);
      return;
    }
    const pct = Number(editingLineState.discPct || "0");
    if (!targetLine.item.isFixedPrice && targetLine.item.allowItemDiscount !== false && pct > 100) {
      showLegacyMsg("020");
      return;
    }
    setOctopusApprovedInfo(null);
    setCart((prev) =>
      prev.map((c) => {
        if (c.lineId !== targetLine.lineId) return c;
        const nextPrice =
          !c.item.isFixedPrice && Number.isFinite(parsedPrice) && parsedPrice >= 0
            ? Number(parsedPrice.toFixed(2))
            : c.overrideUnitPriceHkd;
        const nextRate =
          !c.item.isFixedPrice && c.item.allowItemDiscount !== false && Number.isFinite(pct) && pct >= 0
            ? Number((pct / 100).toFixed(4))
            : c.discountRate;
        return {
          ...c,
          quantity: qty,
          overrideUnitPriceHkd: nextPrice !== c.item.unitPriceHkd ? nextPrice : undefined,
          discountRate: nextRate,
          isCustomerSpecialPrice: false,
          notes: editingLineState.notes.trim(),
          serialNo: editingLineState.serialNo.trim(),
        };
      }),
    );
    setEditingLineState(null);
    setStatusMessage(`已更新項目 ${targetLine.item.sku}`);
  }

  /** 送貨: toggle delivery order mode & sync draft/note tag. */
  function flagDelivery() {
    setIsDelivery((prev) => {
      const next = !prev;
      setDeliveryDraft((d) => ({
        ...d,
        enabled: next,
        scheduledDate: d.scheduledDate || getOffsetDateHkt(runtimePosParams.defaultDeliveryDays),
        recipientPhone: d.recipientPhone || selectedCustomer?.phone || "",
        deliveryAddress: d.deliveryAddress || selectedCustomer?.address || "",
      }));
      setNotes((cur) => {
        const cleaned = cur.replace(/^送貨\s*/, "").trim();
        return next ? `送貨 ${cleaned}`.trim() : cleaned;
      });
      setStatusMessage(next ? "此單已標記送貨（將會建立提貨單，可按「送貨設定」改期/改地址）" : "已取消送貨標記");
      return next;
    });
  }

  /** 改價: if keypad has a number, override unit price for selected line(s); if empty, open 浮動價格輸入 dialog. */
  function overridePrice() {
    if (selectedLineIds.length === 0 || !selectedLine) {
      showLegacyMsg("021");
      return;
    }
    const raw = entryBuffer.trim();
    if (!raw) {
      setEditingLineState({
        lineId: selectedLine.lineId,
        sku: selectedLine.item.sku,
        qty: String(selectedLine.quantity),
        price: String(getLineUnitPrice(selectedLine)),
        discPct: String(Number((selectedLine.discountRate * 100).toFixed(2))),
        notes: selectedLine.notes ?? "",
        serialNo: selectedLine.serialNo ?? "",
      });
      return;
    }
    const eligible = cart.filter((c) => selectedLineSet.has(c.lineId) && !c.item.isFixedPrice);
    if (eligible.length === 0) {
      showLegacyMsg("026");
      return;
    }
    const target = Number(raw);
    if (!Number.isFinite(target) || target < 0) {
      showLegacyMsg("023");
      return;
    }
    if (target > runtimePosParams.maxChgPriceAmt) {
      showMsg("023", `改價金額不可超過上限 ${formatHkd(runtimePosParams.maxChgPriceAmt)}`);
      return;
    }
    const rounded = Number(target.toFixed(2));
    setOctopusApprovedInfo(null);
    setCart((prev) =>
      prev.map((c) =>
        selectedLineSet.has(c.lineId) && !c.item.isFixedPrice
          ? { ...c, overrideUnitPriceHkd: rounded, discountRate: 0, isCustomerSpecialPrice: false }
          : c,
      ),
    );
    setEntryBuffer("");
    setStatusMessage(
      eligible.length > 1
        ? `已將所選 ${eligible.length} 項改價為 ${formatHkd(rounded)}`
        : `${selectedLine.item.sku} 改價為 ${formatHkd(rounded)}`,
    );
  }

  /** Legacy DiscountReason quick preset in 優惠 panel (respects 全單 vs 已選項目). */
  function applyPresetDiscount(label: string, rate: number) {
    if (cart.length === 0) {
      showLegacyMsg("022");
      return;
    }
    const applySelectedOnly = promoScope === "selected" && selectedLineIds.length > 0;
    const pool = applySelectedOnly ? cart.filter((c) => selectedLineSet.has(c.lineId)) : cart;
    const eligible = pool.filter((c) => !c.item.isFixedPrice && c.item.allowItemDiscount !== false);
    if (rate > 0 && eligible.length === 0) {
      showLegacyMsg("026");
      return;
    }
    setOctopusApprovedInfo(null);
    setCart((prev) =>
      prev.map((c) => {
        if (applySelectedOnly && !selectedLineSet.has(c.lineId)) return c;
        if (c.item.isFixedPrice || c.item.allowItemDiscount === false) return c;
        return { ...c, discountRate: rate, isCustomerSpecialPrice: false };
      }),
    );
    setNotes((cur) => {
      const stripped = cur.replace(/\[優惠:[^\]]+\]/g, "").trim();
      if (rate <= 0) return stripped;
      return [stripped, `[優惠:${label}]`].filter(Boolean).join(" ").slice(0, 500);
    });
    setStatusMessage(
      rate <= 0
        ? applySelectedOnly
          ? `已清除已選 ${eligible.length} 項折扣`
          : "已清除單項優惠折扣"
        : applySelectedOnly
          ? `已對已選 ${eligible.length} 項套用 ${label}（${(rate * 100).toFixed(0)}%）`
          : `已套用 ${label}（${(rate * 100).toFixed(0)}%）`,
    );
  }

  function applyCustomSelectedOffer() {
    if (selectedLineIds.length === 0) {
      showLegacyMsg("021");
      return;
    }
    const val = Number(selectedCustomOfferValue);
    if (!Number.isFinite(val) || val < 0) {
      setStatusMessage("請輸入有效的特別優惠金額或折扣百份比");
      return;
    }
    if (selectedCustomOfferMode === "PRICE") {
      const eligible = cart.filter((c) => selectedLineSet.has(c.lineId) && !c.item.isFixedPrice);
      if (eligible.length === 0) {
        showLegacyMsg("026");
        return;
      }
      const rounded = Number(val.toFixed(2));
      setOctopusApprovedInfo(null);
      setCart((prev) =>
        prev.map((c) =>
          selectedLineSet.has(c.lineId) && !c.item.isFixedPrice
            ? { ...c, overrideUnitPriceHkd: rounded, discountRate: 0, isCustomerSpecialPrice: false }
            : c,
        ),
      );
      setSelectedCustomOfferValue("");
      setStatusMessage(`已將已選 ${eligible.length} 項設定特價 ${formatHkd(rounded)}`);
      return;
    }
    if (val > 100) {
      showLegacyMsg("020");
      return;
    }
    const eligible = cart.filter(
      (c) => selectedLineSet.has(c.lineId) && !c.item.isFixedPrice && c.item.allowItemDiscount !== false,
    );
    if (eligible.length === 0) {
      showLegacyMsg("026");
      return;
    }
    const rate = Number((val / 100).toFixed(4));
    setOctopusApprovedInfo(null);
    setCart((prev) =>
      prev.map((c) =>
        selectedLineSet.has(c.lineId) && !c.item.isFixedPrice && c.item.allowItemDiscount !== false
          ? { ...c, discountRate: rate, isCustomerSpecialPrice: false }
          : c,
      ),
    );
    setSelectedCustomOfferValue("");
    setStatusMessage(`已對已選 ${eligible.length} 項套用特別折扣 ${val}%`);
  }

  async function persistDiscountPresets(nextPresets: DiscountPresetItem[]) {
    setSpecialPriceBusy(true);
    try {
      const res = await fetch("/api/customer-special-prices", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "presets", presets: nextPresets }),
      });
      const body = (await res.json()) as { presets?: DiscountPresetItem[]; error?: string };
      if (!res.ok) {
        setStatusMessage(body.error ?? "儲存快速優惠失敗");
        return false;
      }
      if (Array.isArray(body.presets)) setDiscountPresets(body.presets);
      setStatusMessage("已更新快速優惠選項");
      return true;
    } catch {
      setStatusMessage("儲存快速優惠失敗");
      return false;
    } finally {
      setSpecialPriceBusy(false);
    }
  }

  async function saveCustomerSpecialPriceRule() {
    if (!selectedCustomer?.id) {
      setStatusMessage("請先選擇會員，再新增或修改客戶特別優惠");
      return;
    }
    const sku = custSpecialSku.trim();
    const val = Number(custSpecialValue);
    if (!sku || !Number.isFinite(val) || val < 0) {
      setStatusMessage("請填寫貨碼及有效的特別價錢或折扣%");
      return;
    }
    setSpecialPriceBusy(true);
    try {
      const res = await fetch("/api/customer-special-prices", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "special_price",
          customerId: selectedCustomer.id,
          sku,
          pricingMode: custSpecialMode,
          specialPriceHkd: custSpecialMode === "PRICE" ? val : null,
          discountPct: custSpecialMode === "DISCOUNT" ? Math.min(100, val) : null,
          remarks: custSpecialRemarks.trim(),
        }),
      });
      const body = (await res.json()) as { error?: string };
      if (!res.ok) {
        setStatusMessage(body.error ?? "儲存客戶特別優惠失敗");
        return;
      }
      const listRes = await fetch(`/api/customer-special-prices?customerId=${selectedCustomer.id}`);
      if (listRes.ok) {
        const listBody = (await listRes.json()) as { items?: CustomerSpecialPriceRecord[] };
        const rules = Array.isArray(listBody.items) ? listBody.items : [];
        setCustomerSpecialPrices(rules);
        applyCustomerSpecialRulesToCart(rules, selectedCustomer.gradeDefaultDiscountRate ?? 0);
      }
      setShowSpecialPriceForm(false);
      setCustSpecialSku("");
      setCustSpecialValue("");
      setCustSpecialRemarks("");
      setStatusMessage(
        `已儲存會員 ${selectedCustomer.nameZh || selectedCustomer.nameEn} 的 ${sku} 特別優惠`,
      );
    } catch {
      setStatusMessage("儲存客戶特別優惠失敗");
    } finally {
      setSpecialPriceBusy(false);
    }
  }

  async function removeCustomerSpecialPriceRule(id: number) {
    if (!selectedCustomer?.id) return;
    setSpecialPriceBusy(true);
    try {
      const res = await fetch(`/api/customer-special-prices?id=${id}`, { method: "DELETE" });
      if (!res.ok) return;
      const nextRules = customerSpecialPrices.filter((r) => r.id !== id);
      setCustomerSpecialPrices(nextRules);
      applyCustomerSpecialRulesToCart(nextRules, selectedCustomer.gradeDefaultDiscountRate ?? 0);
      setStatusMessage("已刪除客戶特別優惠");
    } catch {
      setStatusMessage("刪除客戶特別優惠失敗");
    } finally {
      setSpecialPriceBusy(false);
    }
  }

  /** 選價: price enquiry for the buffered code or the selected line. */
  async function priceEnquiry() {
    const code = entryBuffer.trim();
    if (code) {
      const localHit = products.find(
        (p) => p.sku.toLowerCase() === code.toLowerCase() || (p.ubc && p.ubc.toLowerCase() === code.toLowerCase()),
      );
      if (localHit) {
        showLegacyMsg("025", {
          barcode: localHit.sku,
          name: localHit.nameZh || localHit.nameEn,
          price: formatHkd(localHit.unitPriceHkd),
        });
        return;
      }
      try {
        const res = await fetch(`/api/products?exactCode=${encodeURIComponent(code)}`);
        if (res.ok) {
          const data = (await res.json()) as { item: PosProduct | null };
          if (data.item) {
            showLegacyMsg("025", {
              barcode: data.item.sku,
              name: data.item.nameZh || data.item.nameEn,
              price: formatHkd(data.item.unitPriceHkd),
            });
            return;
          }
        }
      } catch {
        // ignore network failure
      }
      showLegacyMsg("017", { barcode: code });
      return;
    }
    const item = selectedLine?.item ?? null;
    if (!item) {
      showLegacyMsg("024");
      return;
    }
    showLegacyMsg("025", {
      barcode: item.sku,
      name: item.nameZh || item.nameEn,
      price: formatHkd(item.unitPriceHkd),
    });
  }

  /** Clear keypad buffer, pending quantity and line selection without holding bill. */
  function clearTillSelection() {
    setEntryBuffer("");
    setPendingQty(1);
    selectSingleLine(null);
    setDocType("RETAIL_SALE");
    setStatusMessage("");
  }

  /** Cancel current draft bill completely without holding it. */
  function resetDraftState(statusText: string) {
    setCart([]);
    setAppliedSplits([]);
    setAppliedCoupon(null);
    setCouponInput("");
    setDraftBillRef(`POS-${Date.now()}`);
    setSelectedCustomer(null);
    setSelectedSalesperson(null);
    setEditingInvoiceNo(null);
    setAmendMode("in_place");
    setEditingExistingPaidHkd(0);
    setDepositTargetInvoice(null);
    setIsDelivery(false);
    setDeliveryDraft({
      enabled: false,
      scheduledDate: getTodayHkt(),
      recipientPhone: "",
      deliveryAddress: "",
      remarks: "",
    });
    setTenderMode(false);
    setOctopusApprovedInfo(null);
    setOctopusLockCardId(null);
    setApprovalCode("");
    setCardLast4("");
    setDepositMode("NONE");
    setDepositAmount("");
    setNotes("");
    clearTillSelection();
    setStatusMessage(statusText);
  }

  function cancelCurrentBill() {
    resetDraftState("已取消本單");
  }

  function exitDepositTopUpMode() {
    const invNo = depositTargetInvoice?.invoiceNo ?? "";
    resetDraftState(invNo ? `已保留原單 ${invNo}（結束加訂）` : "已結束加訂模式");
  }

  /** 重選 (Command4(6)): open fmholdbill dialog when cart is active, else reset selection. */
  function reselect() {
    if (cart.length > 0 && !submitting) {
      if ((session?.roleLevel ?? 5) < runtimePosParams.authorityThresholds.holdBill) {
        showMsg("026", `權限不足：擱置/留單需要 L${runtimePosParams.authorityThresholds.holdBill}+`);
        return;
      }
      setShowHoldDialog(true);
      return;
    }
    clearTillSelection();
  }

  /** 退售: toggle return mode (XC=9). */
  function toggleReturnMode() {
    setDocType((prev) => (prev === "SALES_RETURN" ? "RETAIL_SALE" : "SALES_RETURN"));
  }

  function loadQueriedBill(detail: ReceiptDetail, action: "modify" | "reorder" | "copy_new") {
    const isHeldBill = (detail.bill.status ?? "").toLowerCase() === "held";
    const isDepositTopUp =
      action === "reorder" &&
      detail.bill.balanceDueHkd > 0.005 &&
      !["CANCELLED", "VOIDED"].includes((detail.bill.status ?? "").toUpperCase());

    setAppliedCoupon(null);
    setCouponInput("");
    setDraftBillRef(`POS-${Date.now()}`);

    setCart(
      detail.lines.filter((line) => !line.cancelled && line.dk > 0).map((line) => ({
        lineId: makeLineId(),
        item: {
          sku: line.sku,
          ubc: line.ubc ?? "",
          nameZh: line.nameZh,
          nameEn: line.nameEn,
          colorName: line.colorName ?? "",
          sizeName: line.sizeName ?? "",
          categoryC1: line.categoryC1,
          unitPriceHkd: line.unitPriceHkd,
          excludeFromCrmBonus: false,
        },
        quantity: line.quantity,
        discountRate: line.discountRate,
        fixedDiscountHkd: line.lineDiscountAmountHkd ?? 0,
        skipAutoPromo: !isHeldBill,
        lockCustomerPricing: !isHeldBill,
        notes: line.notes ?? "",
        serialNo: line.serialNo ?? "",
      })),
    );
    setDocType(detail.bill.docType as BillDocType);
    selectSingleLine(null);
    const billStaffId = (detail.bill as { staffId?: number | null }).staffId ?? null;
    if (billStaffId) {
      const hitStaff = staffItems.find((s) => s.id === billStaffId) ?? null;
      setSelectedSalesperson(hitStaff);
    } else {
      setSelectedSalesperson(null);
    }
    if (detail.bill.customer?.id) {
      setSelectedCustomer({
        id: detail.bill.customer.id,
        legacyId: detail.bill.customer.legacyId,
        nameZh: detail.bill.customer.nameZh,
        nameEn: detail.bill.customer.nameEn,
        phone: detail.bill.customer.phone,
        address: detail.bill.customer.address ?? "",
        pointsBalance: detail.bill.customer.pointsBalance ?? 0,
      });
    } else {
      setSelectedCustomer(null);
    }
    const hasDelivery = Boolean(detail.bill.delivery) || detail.bill.deliveryStatus === "pending";
    setIsDelivery(hasDelivery);
    setDeliveryDraft({
      enabled: hasDelivery,
      scheduledDate: detail.bill.delivery?.scheduledDate || getTodayHkt(),
      recipientPhone: detail.bill.delivery?.recipientPhone || detail.bill.customer?.phone || "",
      deliveryAddress: detail.bill.delivery?.deliveryAddress || detail.bill.customer?.address || "",
      remarks: detail.bill.delivery?.remarks || "",
    });
    setAppliedSplits([]);
    setEntryBuffer("");
    setDepositAmount("");
    setDepositMode("NONE");
    if (isDepositTopUp) {
      setDepositTargetInvoice({
        invoiceNo: detail.bill.invoiceNo,
        netAmountHkd: detail.bill.netAmountHkd,
        alreadyPaidHkd: detail.bill.paidAmountHkd,
        balanceDueHkd: detail.bill.balanceDueHkd,
      });
      setEditingInvoiceNo(null);
      setAmendMode("in_place");
      setEditingExistingPaidHkd(0);
      setTenderMode(true);
      setSelectedTender("CASH");
      setNotes(detail.bill.notes ?? "");
      setWorkspaceMode("retail");
      setSideMenu("buttons");
      setRightPanel("quickpick");
      setShowBillQuery(false);
      setStatusMessage(
        `加訂原單 ${detail.bill.invoiceNo}：已付 ${formatHkd(detail.bill.paidAmountHkd)}，尚欠餘額 ${formatHkd(detail.bill.balanceDueHkd)}`,
      );
      return;
    }

    setDepositTargetInvoice(null);
    setTenderMode(false);
    if (action === "modify") {
      setEditingInvoiceNo(detail.bill.invoiceNo);
      setAmendMode("in_place");
      setEditingExistingPaidHkd(detail.bill.paidAmountHkd);
      setNotes(detail.bill.notes ?? "");
      if (detail.bill.paidAmountHkd > 0 && detail.bill.balanceDueHkd > 0.005) {
        setSelectedTender("UNPAID_INVOICE");
      } else {
        setSelectedTender("CASH");
      }
      setStatusMessage(
        detail.bill.paidAmountHkd > 0
          ? `修改單據 ${detail.bill.invoiceNo}（保留原單號及已付訂金 ${formatHkd(detail.bill.paidAmountHkd)}）`
          : `修改單據 ${detail.bill.invoiceNo}（保留原單號）`,
      );
    } else {
      setEditingInvoiceNo(null);
      setAmendMode("in_place");
      setEditingExistingPaidHkd(0);
      setSelectedTender("CASH");
      setNotes(action === "copy_new" ? `分拆/複製原單 ${detail.bill.invoiceNo}` : `加訂原單 ${detail.bill.invoiceNo}`);
      setStatusMessage(
        action === "copy_new"
          ? `已複製 ${detail.bill.invoiceNo} 為新單草稿`
          : `加訂單據 ${detail.bill.invoiceNo} 已載入收銀台`,
      );
    }
    setWorkspaceMode("retail");
    setSideMenu("buttons");
    setRightPanel("quickpick");
    setShowBillQuery(false);
  }

  function handlePartialOrDepositPayment() {
    if (cart.length === 0 || remainingDue <= 0) return;
    const raw = entryBuffer.trim();
    if (!raw) {
      setPay2Amount(String(remainingDue));
      setShowPayMethod2(true);
      return;
    }
    const rawAmt = Number(raw);
    if (!Number.isFinite(rawAmt) || rawAmt <= 0) {
      setStatusMessage("請輸入有效的落訂／部分付款金額");
      return;
    }
    const depTender = (selectedTender === "UNPAID_INVOICE" ? "CASH" : selectedTender) as TenderCode;
    if (depTender !== "CASH" && rawAmt > remainingDue + 0.001) {
      setStatusMessage(`非現金付款不可超過尚欠餘額 ${formatHkd(remainingDue)}`);
      return;
    }
    const appliedAmt = Math.min(Number(rawAmt.toFixed(2)), remainingDue);
    if (depTender === "OCTOPUS") {
      if (octopusLockCardId) {
        showLegacyMsg("100", { cardId: octopusLockCardId });
        return;
      }
      const octoCheck = validateOctopusAmountHkd(appliedAmt);
      if (!octoCheck.ok) {
        showMsg("102", octoCheck.reason);
        return;
      }
    }
    setAppliedSplits((prev) => [
      ...prev,
      {
        id: `sp-${Date.now()}-${prev.length}`,
        tenderCode: depTender,
        amountHkd: appliedAmt,
        approvalCode: approvalCode.trim() || undefined,
        cardLast4: cardLast4.length === 4 ? cardLast4 : undefined,
        octopusCardId: depTender === "OCTOPUS" ? octopusApprovedInfo?.cardId : undefined,
        octopusDeviceId: depTender === "OCTOPUS" ? octopusApprovedInfo?.deviceId : undefined,
        octopusRemainingHkd: depTender === "OCTOPUS" ? octopusApprovedInfo?.remainingHkd : undefined,
        remarks:
          depTender === "CASH" && rawAmt > appliedAmt
            ? `Cash tendered ${rawAmt}`
            : depTender === "OCTOPUS" && !octopusApprovedInfo
              ? "Standalone Octopus terminal"
              : !depositTargetInvoice
                ? "Deposit / partial payment"
                : undefined,
      },
    ]);
    setEntryBuffer("");
    setApprovalCode("");
    setCardLast4("");
    setOctopusApprovedInfo(null);
    if (!depositTargetInvoice && remainingDue - appliedAmt > 0.005) {
      setSelectedTender("UNPAID_INVOICE");
      setStatusMessage(
        `已加入 ${depTender} ${formatHkd(appliedAmt)}（按「完成」可留尾數落訂，或揀選第二付款方式付清餘額）`,
      );
    } else {
      setStatusMessage(`已加入 ${depTender} ${formatHkd(appliedAmt)}`);
    }
  }

  async function openCashDrawerNoSale() {
    if (!bridgeToken) {
      setStatusMessage("請先登入再開啟錢柜");
      return;
    }
    try {
      const res = await fetch(`${bridgeUrl}/drawer/open`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Bridge-Token": bridgeToken },
        body: JSON.stringify({ requestId: `nosale-${Date.now()}`, reason: "NO_SALE_AUTH" }),
      });
      setStatusMessage(res.ok ? "錢柜已開啟（No Sale）" : `錢柜開啟失敗 (${res.status})`);
    } catch {
      // Standalone till mode: no local bridge process required
      setStatusMessage("錢柜已開啟（No Sale）");
    }
  }

  async function saveFxRates() {
    const rmb = Number(fxRmbInput);
    const usd = Number(fxUsdInput);
    if (!Number.isFinite(rmb) || rmb <= 0 || !Number.isFinite(usd) || usd <= 0) {
      setStatusMessage("請輸入大於 0 的有效匯率");
      return;
    }
    try {
      const res = await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          key: "fx_rates",
          shopId: 0,
          value: { HKD: 1, RMB: Number(rmb.toFixed(6)), USD: Number(usd.toFixed(6)), updatedAtIso: new Date().toISOString() },
        }),
      });
      if (res.ok) {
        setShowFxModal(false);
        setStatusMessage(`已儲存外幣匯率：1 HKD = ${rmb} RMB / ${usd} USD`);
      } else {
        const d = (await res.json().catch(() => ({}))) as { error?: string };
        setStatusMessage(d.error ?? "儲存外幣匯率失敗");
      }
    } catch {
      setStatusMessage("儲存外幣匯率失敗");
    }
  }

  async function openFloatModal() {
    floatDirtyRef.current = false;
    setShowFloatModal(true);
    try {
      const today = getTodayHkt();
      const res = await fetch(`/api/day-end?date=${encodeURIComponent(today)}`);
      if (!res.ok) return;
      const d = (await res.json()) as {
        openingFloatHkd?: number;
        openingFloatInfo?: {
          amountHkd: number;
          carriedForward: boolean;
          anchorDate: string | null;
          anchorAmountHkd: number;
          carriedNetCashHkd: number;
          carriedVarianceHkd: number;
          carriedBankInCashHkd: number;
        };
      };
      if (d.openingFloatInfo) {
        setOpeningFloatInfo(d.openingFloatInfo);
        if (!floatDirtyRef.current) {
          setFloatInput(String(d.openingFloatInfo.amountHkd));
        }
      } else if (typeof d.openingFloatHkd === "number" && Number.isFinite(d.openingFloatHkd) && !floatDirtyRef.current) {
        setFloatInput(String(d.openingFloatHkd));
      }
    } catch {
      // keep existing value when offline
    }
  }

  async function saveOpeningFloat() {
    const amountHkd = Number(floatInput);
    if (!Number.isFinite(amountHkd) || amountHkd < 0) return;
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Hong_Kong" }).format(new Date());
    try {
      const res = await fetch("/api/day-end", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "SET_FLOAT", businessDate: today, amountHkd }),
      });
      if (res.ok) {
        setOpeningFloatInfo({
          amountHkd,
          carriedForward: false,
          anchorDate: today,
          anchorAmountHkd: amountHkd,
          carriedNetCashHkd: 0,
          carriedVarianceHkd: 0,
          carriedBankInCashHkd: 0,
        });
        floatDirtyRef.current = false;
        setShowFloatModal(false);
        setStatusMessage(`今日銀頭已設定為 ${formatHkd(amountHkd)}`);
      } else {
        const d = (await res.json().catch(() => ({}))) as { error?: string };
        setStatusMessage(d.error ?? "設定銀頭失敗");
      }
    } catch {
      setStatusMessage("設定銀頭失敗");
    }
  }

  async function flushOfflineOutbox() {
    const raw = localStorage.getItem(OFFLINE_QUEUE_KEY);
    const queued = raw ? (JSON.parse(raw) as unknown[]) : [];
    if (queued.length === 0) {
      setStatusMessage("離線佇列沒有待重送單據");
      return;
    }
    const remaining: unknown[] = [];
    let synced = 0;
    let droppedInvalid = 0;
    for (const item of queued) {
      try {
        const res = await fetch("/api/bills", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(item),
        });
        if (res.ok) synced++;
        else if (res.status >= 400 && res.status < 500) droppedInvalid++;
        else remaining.push(item);
      } catch {
        remaining.push(item);
      }
    }
    localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(remaining));
    setOutboxCount(remaining.length);
    setStatusMessage(
      `已重送 ${synced} 筆離線單據，剩餘 ${remaining.length} 筆${droppedInvalid > 0 ? `（略過 ${droppedInvalid} 筆失效資料）` : ""}`,
    );
  }

  // ---- Octopus bridge (deduct first, simulate fallback for 100022 test / E2E mock)
  async function callOctopusBridge(outcome: "APPROVE" | "INCOMPLETE_100022") {
    if (!octopusValidation.ok) {
      setStatusMessage(octopusValidation.reason);
      return;
    }
    try {
      const reqId = `req-${Date.now()}`;
      const cardVal = octopusCardIdInput.trim() || "88419204";
      let res: Response;
      if (outcome === "APPROVE") {
        res = await fetch(`${bridgeUrl}/octopus/deduct`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Bridge-Token": bridgeToken },
          body: JSON.stringify({
            requestId: reqId,
            billRef: draftBillRef,
            amountCents: octopusValidation.amountCents,
            expectedRetryCardId: octopusLockCardId ?? cardVal,
          }),
        });
        if (res.status === 404) {
          res = await fetch(`${bridgeUrl}/octopus/simulate`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Bridge-Token": bridgeToken },
            body: JSON.stringify({
              requestId: reqId,
              billRef: draftBillRef,
              amountCents: octopusValidation.amountCents,
              cardId: cardVal,
              simulateOutcome: outcome,
            }),
          });
        }
      } else {
        res = await fetch(`${bridgeUrl}/octopus/simulate`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Bridge-Token": bridgeToken },
          body: JSON.stringify({
            requestId: reqId,
            billRef: draftBillRef,
            amountCents: octopusValidation.amountCents,
            cardId: cardVal,
            simulateOutcome: outcome,
          }),
        });
      }
      const data = (await res.json()) as {
        type: string;
        cardId?: string;
        deviceId?: string;
        remainingValueCents?: number;
        lockedCardId?: string;
        promptEn?: string;
        message?: string;
      };
      if (res.status === 409 && data.type === "OCTOPUS_INCOMPLETE_100022") {
        setOctopusLockCardId(data.lockedCardId ?? octopusCardIdInput);
        setOctopusApprovedInfo(null);
        setStatusMessage(data.promptEn ?? "Octopus 100022 incomplete tap — retry same card.");
        return;
      }
      if (!res.ok || data.type === "OCTOPUS_BRIDGE_READY") {
        setStatusMessage(data.message ?? "獨立八達通機模式：請於八達通機收費後直接按「完成」入帳");
        return;
      }
      setOctopusLockCardId(null);
      setOctopusApprovedInfo({
        cardId: data.cardId ?? octopusCardIdInput,
        deviceId: data.deviceId ?? "RWL-01",
        remainingHkd: Number(((data.remainingValueCents ?? 0) / 100).toFixed(2)),
      });
      setStatusMessage(
        `八達通已收費 (卡 ${data.cardId}，餘額 ${formatHkd((data.remainingValueCents ?? 0) / 100)})`,
      );
    } catch {
      setStatusMessage("獨立八達通機模式：可直接按「完成」入帳");
    }
  }

  // ---- submit (supports completed, held, supersede/amend, split tender, delivery)
  async function submitBill(mode: "completed" | "held" = "completed") {
    if (cart.length === 0 || submitting) return;
    if (!session) {
      showLegacyMsg("401");
      return;
    }
    if (mode === "completed" && !crm.redemptionAllowed) {
      showLegacyMsg("044");
      return;
    }
    if (mode === "completed" && octopusLockCardId) {
      showLegacyMsg("100", { cardId: octopusLockCardId });
      return;
    }
    if (mode === "held" && depositTargetInvoice) {
      exitDepositTopUpMode();
      return;
    }
    if (mode === "completed" && depositTargetInvoice) {
      const paymentsToPost: Array<{
        clientIdempotencyKey: string;
        tenderCode: TenderCode;
        amountHkd: number;
        approvalCode?: string;
        cardLast4?: string;
        octopusCardId?: string;
        octopusDeviceId?: string;
        octopusRemainingHkd?: number;
        remarks?: string;
      }> = [];

      for (const sp of appliedSplits) {
        paymentsToPost.push({
          clientIdempotencyKey: `dep-${depositTargetInvoice.invoiceNo}-${sp.id}`.slice(0, 64),
          tenderCode: sp.tenderCode,
          amountHkd: sp.amountHkd,
          approvalCode: sp.approvalCode,
          cardLast4: sp.cardLast4,
          octopusCardId: sp.octopusCardId,
          octopusDeviceId: sp.octopusDeviceId,
          octopusRemainingHkd: sp.octopusRemainingHkd,
          remarks: sp.remarks ?? "Additional deposit",
        });
      }

      const hasExplicitDepositEntry =
        entryBuffer.trim() !== "" ||
        (selectedTender === "UNPAID_INVOICE" && depositMode !== "NONE" && Number(depositAmount) > 0) ||
        (selectedTender === "OCTOPUS" && Boolean(octopusApprovedInfo));

      if (remainingDue > 0.005 && (appliedSplits.length === 0 || hasExplicitDepositEntry)) {
        if (selectedTender === "UNPAID_INVOICE") {
          const depAmt = Number(depositAmount);
          if (!runtimePosParams.allowZeroDeposit && (depositMode === "NONE" || !Number.isFinite(depAmt) || depAmt <= 0)) {
            showMsg("102", "系統設定不允許零訂金開立發票，請先輸入訂金");
            return;
          }
          if (depositMode !== "NONE" && Number.isFinite(depAmt) && depAmt > 0) {
            const rawDepAmt = Number(depAmt.toFixed(2));
            if (depositMode !== "CASH" && rawDepAmt > remainingDue + 0.005) {
              showMsg("102", `非現金訂金不可超過尚欠餘額 ${formatHkd(remainingDue)}`);
              return;
            }
            const appliedDepAmt = Math.min(rawDepAmt, remainingDue);
            if (depositMode === "OCTOPUS") {
              if (octopusLockCardId) {
                showLegacyMsg("100", { cardId: octopusLockCardId });
                return;
              }
              const octoCheck = validateOctopusAmountHkd(appliedDepAmt);
              if (!octoCheck.ok) {
                showMsg("102", octoCheck.reason);
                return;
              }
            }
            paymentsToPost.push({
              clientIdempotencyKey: `pmt-${Date.now()}-dep`,
              tenderCode: depositMode,
              amountHkd: appliedDepAmt,
              approvalCode: approvalCode.trim() || undefined,
              cardLast4: cardLast4.length === 4 ? cardLast4 : undefined,
              octopusCardId: depositMode === "OCTOPUS" ? octopusApprovedInfo?.cardId : undefined,
              octopusDeviceId: depositMode === "OCTOPUS" ? octopusApprovedInfo?.deviceId : undefined,
              octopusRemainingHkd: depositMode === "OCTOPUS" ? octopusApprovedInfo?.remainingHkd : undefined,
              remarks: "Additional deposit",
            });
          }
        } else if (selectedTender === "OCTOPUS") {
          const entered = entryBuffer.trim() ? Number(entryBuffer) : remainingDue;
          if (!Number.isFinite(entered) || entered <= 0) {
            showMsg("102", "請輸入有效的加訂／續付金額");
            return;
          }
          const payAmt = Math.min(Number(entered.toFixed(2)), remainingDue);
          const octoCheck = validateOctopusAmountHkd(payAmt);
          if (!octoCheck.ok) {
            showMsg("102", octoCheck.reason);
            return;
          }
          if (!octopusApprovedInfo && entryBuffer.trim() === "" && appliedSplits.length === 0) {
            const confirmed = window.confirm(
              `確認以「八達通」收取全數餘額 ${formatHkd(remainingDue)} 並完成此單？\n（如已完成分期加訂、暫不付清餘額，請按「取消」並點擊下方「離開加訂」）`,
            );
            if (!confirmed) return;
          }
          paymentsToPost.push({
            clientIdempotencyKey: `pmt-${Date.now()}-oct`,
            tenderCode: "OCTOPUS",
            amountHkd: payAmt,
            octopusCardId: octopusApprovedInfo?.cardId,
            octopusDeviceId: octopusApprovedInfo?.deviceId,
            octopusRemainingHkd: octopusApprovedInfo?.remainingHkd,
            remarks: octopusApprovedInfo ? "Additional deposit" : "Additional deposit (Standalone Octopus)",
          });
        } else {
          const entered = entryBuffer.trim() ? Number(entryBuffer) : remainingDue;
          if (!Number.isFinite(entered) || entered <= 0) {
            showMsg("102", "請輸入有效的加訂／續付金額");
            return;
          }
          if (entryBuffer.trim() === "" && appliedSplits.length === 0) {
            const tenderLabel = TENDERS.find((t) => t.key === selectedTender)?.zh ?? selectedTender;
            const confirmed = window.confirm(
              `確認以「${tenderLabel}」收取全數餘額 ${formatHkd(remainingDue)} 並完成此單？\n（如已完成分期加訂、暫不付清餘額，請按「取消」並點擊「離開加訂」）`,
            );
            if (!confirmed) return;
          }
          const payAmt = Math.min(Number(entered.toFixed(2)), remainingDue);
          paymentsToPost.push({
            clientIdempotencyKey: `pmt-${Date.now()}-settle`,
            tenderCode: selectedTender as TenderCode,
            amountHkd: payAmt,
            approvalCode: approvalCode.trim() || undefined,
            cardLast4: cardLast4.length === 4 ? cardLast4 : undefined,
            remarks:
              selectedTender === "CASH" && entered > payAmt
                ? `Additional deposit (Cash tendered ${entered})`
                : "Additional deposit",
          });
        }
      }

      if (paymentsToPost.length === 0) {
        showMsg("102", "請輸入本次加訂金額或選擇付款方式");
        return;
      }

      setSubmitting(true);
      try {
        let latestStatus = "partial";
        let latestBalance = depositTargetInvoice.balanceDueHkd;
        let latestNet = depositTargetInvoice.netAmountHkd;
        for (const payment of paymentsToPost) {
          const res = await fetch(
            `/api/invoices/${encodeURIComponent(depositTargetInvoice.invoiceNo)}/payments`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(payment),
            },
          );
          const data = (await res.json()) as {
            paymentStatus?: string;
            balanceDueHkd?: number;
            error?: string;
          };
          if (!res.ok) {
            showMsg("500", data.error ?? "記錄加訂收款失敗！");
            return;
          }
          latestStatus = data.paymentStatus ?? latestStatus;
          if (typeof data.balanceDueHkd === "number") {
            latestBalance = data.balanceDueHkd;
            setDepositTargetInvoice((prev) => (prev ? { ...prev, balanceDueHkd: latestBalance } : null));
          }
          setAppliedSplits((prev) =>
            prev.filter((sp) => `dep-${depositTargetInvoice.invoiceNo}-${sp.id}`.slice(0, 64) !== payment.clientIdempotencyKey),
          );
        }

        const settledNo = depositTargetInvoice.invoiceNo;
        setRecentDocs((prev) => [
          {
            invoiceNo: settledNo,
            docType,
            paymentStatus: latestStatus,
            netAmountHkd: latestNet,
            balanceDueHkd: latestBalance,
          },
          ...prev,
        ]);
        setCart([]);
        selectSingleLine(null);
        setTenderMode(false);
        setAppliedSplits([]);
        setDepositTargetInvoice(null);
        setIsDelivery(false);
        setOctopusApprovedInfo(null);
        setApprovalCode("");
        setCardLast4("");
        setDepositMode("NONE");
        setDepositAmount("");
        setNotes("");
        setEditingInvoiceNo(null);
        setSelectedSalesperson(null);
        setEntryBuffer("");
        showLegacyMsg("000", {
          invoiceNo: settledNo,
          status: latestStatus.toUpperCase(),
          balance: formatHkd(latestBalance),
        });
        setCompletedInvoiceNo(settledNo);
      } catch {
        setStatusMessage("落訂／續付入帳失敗，請檢查網絡連線");
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (
      mode === "completed" &&
      remainingDue > 0.005 &&
      selectedTender === "CASH" &&
      entryBuffer.trim() !== "" &&
      (!Number.isFinite(cashTendered) || cashTendered < remainingDue)
    ) {
      showLegacyMsg("102");
      return;
    }

    const effectiveDocType: BillDocType =
      mode === "held"
        ? docType
        : selectedTender === "UNPAID_INVOICE" && docType !== "SALES_RETURN"
          ? "SALES_INVOICE"
          : docType;

    const initialPayments = [];
    if (mode === "completed") {
      for (const sp of appliedSplits) {
        initialPayments.push({
          clientIdempotencyKey: `pmt-${Date.now()}-${sp.id}`,
          tenderCode: sp.tenderCode,
          amountHkd: sp.amountHkd,
          approvalCode: sp.approvalCode,
          cardLast4: sp.cardLast4,
          octopusCardId: sp.octopusCardId,
          octopusDeviceId: sp.octopusDeviceId,
          octopusRemainingHkd: sp.octopusRemainingHkd,
          remarks: sp.remarks,
        });
      }
      if (remainingDue > 0.005) {
        if (selectedTender === "UNPAID_INVOICE") {
          const depAmt = Number(depositAmount);
          if (!runtimePosParams.allowZeroDeposit && (depositMode === "NONE" || !Number.isFinite(depAmt) || depAmt <= 0)) {
            showMsg("102", "系統設定不允許零訂金開立發票，請先輸入訂金");
            return;
          }
          if (depositMode !== "NONE" && Number.isFinite(depAmt) && depAmt > 0) {
            const rawDepAmt = Number(depAmt.toFixed(2));
            if (depositMode !== "CASH" && rawDepAmt > remainingDue + 0.005) {
              showMsg("102", `非現金訂金不可超過尚欠餘額 ${formatHkd(remainingDue)}`);
              return;
            }
            const appliedDepAmt = Math.min(rawDepAmt, remainingDue);
            if (depositMode === "OCTOPUS") {
              if (octopusLockCardId) {
                showLegacyMsg("100", { cardId: octopusLockCardId });
                return;
              }
              const octoCheck = validateOctopusAmountHkd(appliedDepAmt);
              if (!octoCheck.ok) {
                showMsg("102", octoCheck.reason);
                return;
              }
            }
            initialPayments.push({
              clientIdempotencyKey: `pmt-${Date.now()}`,
              tenderCode: depositMode,
              amountHkd: appliedDepAmt,
              approvalCode: approvalCode.trim() || undefined,
              cardLast4: cardLast4.length === 4 ? cardLast4 : undefined,
              octopusCardId: depositMode === "OCTOPUS" ? octopusApprovedInfo?.cardId : undefined,
              octopusDeviceId: depositMode === "OCTOPUS" ? octopusApprovedInfo?.deviceId : undefined,
              octopusRemainingHkd: depositMode === "OCTOPUS" ? octopusApprovedInfo?.remainingHkd : undefined,
              remarks: "Initial invoice deposit",
            });
          }
        } else if (selectedTender === "OCTOPUS") {
          const octoCheck = validateOctopusAmountHkd(remainingDue);
          if (!octoCheck.ok) {
            showMsg("102", octoCheck.reason);
            return;
          }
          initialPayments.push({
            clientIdempotencyKey: `pmt-${Date.now()}`,
            tenderCode: "OCTOPUS" as const,
            amountHkd: remainingDue,
            octopusCardId: octopusApprovedInfo?.cardId,
            octopusDeviceId: octopusApprovedInfo?.deviceId,
            octopusRemainingHkd: octopusApprovedInfo?.remainingHkd,
            remarks: octopusApprovedInfo ? undefined : "Standalone Octopus terminal",
          });
        } else {
          initialPayments.push({
            clientIdempotencyKey: `pmt-${Date.now()}`,
            tenderCode: selectedTender as TenderCode,
            amountHkd: remainingDue,
            approvalCode: approvalCode.trim() || undefined,
            cardLast4: cardLast4.length === 4 ? cardLast4 : undefined,
            remarks:
              selectedTender === "CASH" && cashTendered > remainingDue
                ? `Cash tendered ${cashTendered}`
                : undefined,
          });
        }
      }
    }

    const payload = {
      clientIdempotencyKey: `bill-${crypto.randomUUID()}`,
      shopId: storeContext?.shopId ?? session.shopId ?? 1,
      terminalId: storeContext?.terminalId,
      salespersonId: selectedSalesperson?.id,
      docType: effectiveDocType,
      status: mode,
      amendInvoiceNo: editingInvoiceNo && amendMode === "in_place" ? editingInvoiceNo : undefined,
      supersedeInvoiceNo: editingInvoiceNo && amendMode === "supersede" ? editingInvoiceNo : undefined,
      createDeliveryOrder: mode === "completed" && isDelivery,
      deliveryInfo:
        mode === "completed" && isDelivery
          ? {
              scheduledDate: deliveryDraft.scheduledDate || undefined,
              recipientPhone: deliveryDraft.recipientPhone || undefined,
              deliveryAddress: deliveryDraft.deliveryAddress || undefined,
              remarks: deliveryDraft.remarks || undefined,
            }
          : undefined,
      customerId: selectedCustomer?.id,
      customerCurrentPoints: selectedCustomer?.pointsBalance ?? 0,
      billDiscountHkd: mode === "completed" ? promoResult.billDiscountHkd : 0,
      couponCode: mode === "completed" && appliedCouponDiscountHkd > 0 && appliedCoupon ? appliedCoupon.code : undefined,
      lines: cart.map((c, idx) => {
        const lineCouponShare = mode === "completed" ? (lineCouponShares[idx] ?? 0) : 0;
        const effectiveRate =
          mode === "held"
            ? c.discountRate
            : promoRules.length > 0
              ? (promoResult.lines[idx]?.discountRate ?? c.discountRate)
              : c.discountRate;
        return {
          sku: c.item.sku,
          nameZh: c.item.nameZh,
          nameEn: c.item.nameEn,
          categoryC1: c.item.categoryC1,
          quantity: c.quantity,
          unitPriceHkd: getLineUnitPrice(c),
          discountRate: effectiveRate,
          lineDiscountAmountHkd: Number(((c.fixedDiscountHkd ?? 0) + lineCouponShare).toFixed(2)),
          isFixedPrice: Boolean(c.item.isFixedPrice),
          excludeFromCrmBonus: Boolean(c.item.excludeFromCrmBonus),
          notes: c.notes?.trim() || undefined,
          serialNo: c.serialNo?.trim() || undefined,
        };
      }),
      initialPayments,
      notes:
        [
          notes.trim(),
          mode === "completed" && appliedCouponDiscountHkd > 0 && appliedCoupon ? `[優惠券:${appliedCoupon.code}]` : "",
        ]
          .filter(Boolean)
          .join(" ")
          .trim()
          .slice(0, 500) || undefined,
    };

    setSubmitting(true);
    try {
      const res = await fetch("/api/bills", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as SavedDocSummary & { error?: string };
      if (!res.ok) {
        showMsg("500", data.error ?? "儲存帳單失敗！");
        return;
      }

      const hasCash = initialPayments.some((p) => p.tenderCode === "CASH");
      if (mode === "completed" && hasCash && bridgeToken) {
        fetch(`${bridgeUrl}/drawer/open`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Bridge-Token": bridgeToken },
          body: JSON.stringify({ requestId: payload.clientIdempotencyKey, reason: "CASH_SALE" }),
        }).catch(() => {});
      }

      setRecentDocs((prev) => [data, ...prev]);
      setDraftBillRef(`POS-${Date.now()}`);
      setCart([]);
      selectSingleLine(null);
      setTenderMode(false);
      void refreshAvailableHarps();
      setAppliedSplits([]);
      setIsDelivery(false);
      setOctopusApprovedInfo(null);
      setApprovalCode("");
      setCardLast4("");
      setDepositAmount("");
      setNotes("");
      setAppliedCoupon(null);
      setCouponInput("");
      setEditingInvoiceNo(null);
      setAmendMode("in_place");
      setEditingExistingPaidHkd(0);
      setDeliveryDraft({
        enabled: false,
        scheduledDate: getTodayHkt(),
        recipientPhone: "",
        deliveryAddress: "",
        remarks: "",
      });
      setSelectedSalesperson(null);
      setEntryBuffer("");
      if (mode === "held") {
        setStatusMessage(`暫停單 ${data.invoiceNo} 已儲存（於查單 [暫停單] 恢復）`);
      } else if (printerOnOff && printerConfig?.detailSettings?.printOnComplete) {
        router.push(`/invoices/${encodeURIComponent(data.invoiceNo)}/print?format=thermal&autoprint=1`);
      } else {
        showLegacyMsg("000", {
          invoiceNo: data.invoiceNo,
          status: data.paymentStatus.toUpperCase(),
          balance: formatHkd(data.balanceDueHkd),
        });
        setCompletedInvoiceNo(data.invoiceNo);
      }
    } catch {
      const existingRaw = localStorage.getItem(OFFLINE_QUEUE_KEY);
      const queued = existingRaw ? (JSON.parse(existingRaw) as unknown[]) : [];
      queued.push(payload);
      localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(queued));
      setOutboxCount(queued.length);
      resetDraftState("單據已暫存至離線佇列，恢復連線後可重送");
      showLegacyMsg("999");
    } finally {
      setSubmitting(false);
    }
  }

  async function executeLogout() {
    allowNextUnload();
    setPosUnsavedWork(false);
    await fetch("/api/auth/logout", { method: "POST" }).catch(() => {});
    if (authRequired) {
      router.push("/login");
      router.refresh();
      return;
    }
    cancelCurrentBill();
    setStatusMessage("開發模式已停用登入 — 已重設收銀台");
    router.push("/");
    router.refresh();
  }

  useEffect(() => {
    function handleLegacyKeys(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        return;
      }
      const modalOpen = Boolean(
        msg ||
          supportKind ||
          officeTxnType ||
          activeReport ||
          showPassword ||
          showPrinter ||
          workspaceMode === "inventory" ||
          showHarpPanel ||
          harpSnPrompt ||
          showBillQuery ||
          showAbout ||
          showFloatModal ||
          showHoldDialog ||
          showPayMethod2 ||
          quickMemberModal ||
          editingLineState ||
          showDepositManagerNo ||
          showDeliverySetupModal ||
          showExitConfirm ||
          catalogModal ||
          posCatModalOpen ||
          posTabModalOpen ||
          posQuickSlotModal ||
          posConfirmAction,
      );
      if (modalOpen) return;
      const tag = (event.target as HTMLElement | null)?.tagName;
      const inEditable = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
      if (!inEditable && workspaceMode === "retail") {
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a" && cart.length > 0) {
          event.preventDefault();
          setSelectedLineIds(cart.map((c) => c.lineId));
          setAnchorLineId(cart[0]?.lineId ?? null);
          setStatusMessage(`已全選 ${cart.length} 項貨品`);
          return;
        }
        if (event.key === "Delete" && selectedLineIds.length > 0) {
          event.preventDefault();
          removeSelectedLines();
          return;
        }
      }
      if (event.altKey && event.key === "ArrowUp") {
        event.preventDefault();
        moveCartLineOrder(-1);
        return;
      }
      if (event.altKey && event.key === "ArrowDown") {
        event.preventDefault();
        moveCartLineOrder(1);
        return;
      }
      if (event.ctrlKey && event.key.toLowerCase() === "w") {
        event.preventDefault();
        priceEnquiry();
      } else if (event.ctrlKey && event.key.toLowerCase() === "t") {
        event.preventDefault();
        setWorkspaceMode("retail");
        setSideMenu("otherTxn");
      } else if (event.ctrlKey && event.key.toLowerCase() === "z") {
        event.preventDefault();
        overrideBillTotal();
      } else if (event.key === "F1") {
        event.preventDefault();
        setWorkspaceMode("retail");
        setRightPanel("image");
        setSideMenu("info");
        setTenderMode(false);
      } else if (event.key === "F2") {
        event.preventDefault();
        moveSelection(-1);
      } else if (event.key === "F3") {
        event.preventDefault();
        moveSelection(1);
      } else if (event.key === "F4") {
        event.preventDefault();
        overridePrice();
      } else if (event.key === "F5") {
        event.preventDefault();
        setTenderMode((value) => !value);
      } else if (event.key === "F6") {
        event.preventDefault();
        setTenderMode(true);
        setPay2Amount(String(remainingDue));
        setShowPayMethod2(true);
      } else if (event.key === "F8") {
        event.preventDefault();
        reselect();
      } else if (event.key === "F9") {
        event.preventDefault();
        clearTillSelection();
        setTenderMode(false);
        setWorkspaceMode("retail");
        setRightPanel("image");
        setSideMenu("info");
      } else if (event.key === "F12") {
        event.preventDefault();
        void submitBill();
      }
    }
    window.addEventListener("keydown", handleLegacyKeys);
    return () => window.removeEventListener("keydown", handleLegacyKeys);
  });

  // ===========================================================================
  //  RENDER — legacy VB6 chrome
  // ===========================================================================

  const dateStr = `${clock.getMonth() + 1}/${clock.getDate()}`;
  const timeStr = `${String(clock.getHours()).padStart(2, "0")}:${String(clock.getMinutes()).padStart(2, "0")}`;
  const modeLabel =
    workspaceMode === "priceCheck"
      ? "查價"
      : docType === "SALES_RETURN"
        ? "退售"
        : docType === "PETTY_PAYOUT"
          ? "Payout"
          : "零售";

  const toolbarBtn =
    "flex w-[62px] flex-col items-center gap-0.5 border-r border-[#d4d0c8] px-1 py-1.5 text-[11px] leading-tight text-black hover:bg-[#e5e1d5] active:bg-[#d4d0c8]";
  const sideBtn =
    "flex w-full flex-col items-center gap-0.5 border-b border-[#d4d0c8] py-2 text-[11px] text-black hover:bg-[#e5e1d5]";
  const fnBtn =
    "flex flex-1 flex-col items-center justify-center gap-0.5 border-r border-[#aca899] py-1 text-[13px] text-black";
  const panelBtn =
    "w-full border border-[#aca899] bg-[#f0f0f0] px-2 py-1.5 text-left text-[12px] text-black hover:bg-[#e5e1d5] active:bg-[#d4d0c8]";

  function renderSideMenu() {
    if (sideMenu === "info") {
      return (
        <div className="flex w-14 shrink-0 flex-col border-l border-[#aca899] bg-[#f0f0f0]">
          <button
            type="button"
            className={sideBtn}
            style={rightPanel === "info" ? { background: "#fff8dc" } : undefined}
            onClick={() => {
              setWorkspaceMode("retail");
              setRightPanel("info");
            }}
            title="資訊"
          >
            <LegacyIcon name="info" className="h-5 w-5" />
            <span>資訊</span>
          </button>
          <button
            type="button"
            className={sideBtn}
            onClick={() => {
              setWorkspaceMode("retail");
              setRightPanel("image");
            }}
            title="離開"
          >
            <LegacyIcon name="exit" className="h-5 w-5" />
            <span>離開</span>
          </button>
          <button
            type="button"
            className={sideBtn}
            style={rightPanel === "image" ? { background: "#fff8dc" } : undefined}
            onClick={() => {
              setWorkspaceMode("retail");
              setRightPanel("image");
            }}
            title="影像"
          >
            <LegacyIcon name="image" className="h-5 w-5" />
            <span>影像</span>
          </button>
          <button
            type="button"
            className={sideBtn}
            style={rightPanel === "promo" ? { background: "#fff8dc" } : undefined}
            onClick={() => {
              setWorkspaceMode("retail");
              setRightPanel("promo");
            }}
            title="優惠"
          >
            <LegacyIcon name="promo" className="h-5 w-5" />
            <span>優惠</span>
          </button>
          <button
            type="button"
            className={sideBtn}
            style={rightPanel === "products" ? { background: "#fff8dc" } : undefined}
            onClick={() => {
              setWorkspaceMode("retail");
              setRightPanel("products");
            }}
            title="貨品"
          >
            <LegacyIcon name="products" className="h-5 w-5" />
            <span>貨品</span>
          </button>
          <button
            type="button"
            className={sideBtn}
            style={rightPanel === "members" ? { background: "#fff8dc" } : undefined}
            onClick={() => {
              setWorkspaceMode("retail");
              setRightPanel("members");
            }}
            title="會員"
          >
            <LegacyIcon name="members" className="h-5 w-5" />
            <span>會員</span>
          </button>
          <button
            type="button"
            className={sideBtn}
            style={rightPanel === "staff" ? { background: "#fff8dc" } : undefined}
            onClick={() => {
              setWorkspaceMode("retail");
              setRightPanel("staff");
            }}
            title="職員"
          >
            <LegacyIcon name="staff" className="h-5 w-5" />
            <span>職員</span>
          </button>
        </div>
      );
    }

    if (sideMenu === "otherTxn") {
      return (
        <div className="flex w-[96px] shrink-0 flex-col gap-1 border-l border-[#aca899] bg-[#f0f0f0] p-1">
          <div className="border-b border-[#aca899] bg-[#e8eef5] px-1 py-1 text-center text-[12px] font-bold text-black">
            交易選項
          </div>
          <button type="button" className={panelBtn} onClick={() => setSideMenu("info")}>
            離開
          </button>
          {(
            [
              ["GOODS_RECEIPT", "到貨"],
              ["SALES_RETURN", "退貨"],
              ["STOCK_TRANSFER_OUT", "轉出"],
              ["WRITE_OFF", "報銷"],
              ["STOCK_ADJUSTMENT", "調整"],
              ["PETTY_PAYOUT", "Petty Cash"],
            ] as Array<[OfficeDocType, string]>
          ).map(([type, label]) => (
            <button key={type} type="button" className={panelBtn} onClick={() => setOfficeTxnType(type)}>
              {label}
            </button>
          ))}
        </div>
      );
    }

    if (sideMenu === "cashier") {
      return (
        <div className="flex w-[96px] shrink-0 flex-col gap-1 border-l border-[#aca899] bg-[#f0f0f0] p-1">
          <div className="border-b border-[#aca899] bg-[#e8eef5] px-1 py-1 text-center text-[12px] font-bold text-black">
            收銀選項
          </div>
          <button type="button" className={panelBtn} onClick={() => setSideMenu("info")}>
            離開
          </button>
          <button
            type="button"
            className={`${panelBtn} flex items-center gap-1`}
            onClick={() => void openFloatModal()}
          >
            <LegacyIcon name="cashier" className="h-4 w-4 shrink-0" />
            <span>銀頭</span>
          </button>
          <button type="button" className={panelBtn} onClick={() => void openCashDrawerNoSale()}>
            開柜
          </button>
          <button type="button" className={panelBtn} onClick={() => router.push("/backoffice/day-end")}>
            轉更/日結
          </button>
          <button
            type="button"
            className={panelBtn}
            onClick={() => setShowFxModal(true)}
          >
            上數落價
          </button>
          {outboxCount > 0 ? (
            <button type="button" className={panelBtn} onClick={() => void flushOfflineOutbox()}>
              離線單據重送 ({outboxCount})
            </button>
          ) : null}
        </div>
      );
    }

    if (sideMenu === "manager") {
      return (
        <div className="flex w-[96px] shrink-0 flex-col gap-1 border-l border-[#aca899] bg-[#f0f0f0] p-1">
          <div className="border-b border-[#aca899] bg-[#e8eef5] px-1 py-1 text-center text-[12px] font-bold text-black">
            經理選項
          </div>
          <button type="button" className={panelBtn} onClick={() => setSideMenu("info")}>
            離開
          </button>
          <button type="button" className={panelBtn} onClick={() => setShowPrinter(true)}>
            印表機設定
          </button>
          <button
            type="button"
            className={panelBtn}
            title="貨品、分類與 POS 按鈕整合管理"
            onClick={() => setCatalogModal({ tab: "products" })}
          >
            維修 / 貨品管理
          </button>
          <button
            type="button"
            className={panelBtn}
            onClick={() => setCatalogModal({ tab: "categories" })}
          >
            分類管理
          </button>
          <button type="button" className={panelBtn} onClick={() => router.push("/backoffice/staff")}>
            職員管理
          </button>
          <button type="button" className={panelBtn} onClick={() => router.push("/backoffice/promotions")}>
            折扣公式 / 優惠券
          </button>
          <button type="button" className={panelBtn} onClick={() => router.push("/backoffice/work")}>
            BOS 工作
          </button>
          <button type="button" className={panelBtn} onClick={() => router.push("/backoffice/settings")}>
            系統設定
          </button>
          <button type="button" className={panelBtn} onClick={() => setShowPassword(true)}>
            更改密碼
          </button>
        </div>
      );
    }

    if (sideMenu === "salesData") {
      return (
        <div className="flex w-[108px] shrink-0 flex-col gap-1 border-l border-[#aca899] bg-[#f0f0f0] p-1">
          <div className="border-b border-[#aca899] bg-[#e8eef5] px-1 py-1 text-center text-[12px] font-bold text-black">
            營業數據
          </div>
          <button
            type="button"
            className={panelBtn}
            onClick={() => {
              setSideMenu("info");
              setWorkspaceMode("retail");
            }}
          >
            離開
          </button>
          <button type="button" className={panelBtn} onClick={() => setWorkspaceMode("receiptHourly")}>
            時飛
          </button>
          <button type="button" className={panelBtn} onClick={() => setWorkspaceMode("receiptItem")}>
            項飛
          </button>
          <button type="button" className={panelBtn} onClick={() => setSideMenu("historicalData")}>
            歷史數據
          </button>
          <button
            type="button"
            className={panelBtn}
            onClick={() => {
              setCenterTab("allstat");
              setActiveReport("center");
            }}
          >
            報表中心
          </button>
          <button
            type="button"
            className={panelBtn}
            onClick={() => {
              setCenterTab("legacy_excel");
              setActiveReport("center");
            }}
          >
            舊版報表
          </button>
          <button
            type="button"
            className={panelBtn}
            onClick={() => {
              setCenterTab("dayend_pack");
              setActiveReport("center");
            }}
          >
            埋數報表
          </button>
        </div>
      );
    }

    if (sideMenu === "historicalData") {
      return (
        <div className="flex w-[108px] shrink-0 flex-col gap-1 border-l border-[#aca899] bg-[#f0f0f0] p-1">
          <div className="border-b border-[#aca899] bg-[#e8eef5] px-1 py-1 text-center text-[12px] font-bold text-black">
            歷史數據
          </div>
          <button type="button" className={panelBtn} onClick={() => setSideMenu("salesData")}>
            返回
          </button>
          <button type="button" className={panelBtn} onClick={() => setWorkspaceMode("salesStats")}>
            銷售統計
          </button>
          <button type="button" className={panelBtn} onClick={() => setWorkspaceMode("memberStats")}>
            會員統計
          </button>
          <button type="button" className={panelBtn} onClick={() => setWorkspaceMode("staffStats")}>
            職員統計
          </button>
          <button type="button" className={panelBtn} onClick={() => setWorkspaceMode("monthlyBusiness")}>
            本月生意
          </button>
          <button type="button" className={panelBtn} onClick={() => setWorkspaceMode("monthlyItem")}>
            本月項飛
          </button>
        </div>
      );
    }

    if (sideMenu === "support") {
      return (
        <div className="flex w-[96px] shrink-0 flex-col gap-1 border-l border-[#aca899] bg-[#f0f0f0] p-1">
          <div className="border-b border-[#aca899] bg-[#e8eef5] px-1 py-1 text-center text-[12px] font-bold text-black">
            支援
          </div>
          <button type="button" className={panelBtn} onClick={() => setSideMenu("info")}>
            離開
          </button>
          <button type="button" className={panelBtn} onClick={() => setSupportKind("support")}>
            系統支援
          </button>
          <button type="button" className={panelBtn} onClick={() => setSupportKind("internet")}>
            互聯網
          </button>
          <button type="button" className={panelBtn} onClick={() => setSupportKind("ip")}>
            IP
          </button>
          <button type="button" className={panelBtn} onClick={() => setSupportKind("helper")}>
            小幫手
          </button>
          <button type="button" className={panelBtn} onClick={() => setSupportKind("manual")}>
            用戶手冊
          </button>
          <button type="button" className={panelBtn} onClick={() => setShowAbout(true)}>
            關於軟件
          </button>
        </div>
      );
    }

    // sideMenu === "buttons" (show all categories on one page)
    return (
      <div className="flex w-[142px] shrink-0 flex-col gap-0.5 border-l border-[#aca899] bg-[#f0f0f0] p-1">
        <button
          type="button"
          className={`${panelBtn} py-1 text-[11px] font-bold`}
          onClick={() => {
            setSideMenu("info");
            setRightPanel("image");
          }}
        >
          返回
        </button>
        <div
          data-testid="quickpick-category-list"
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
        {/* Outside quickpick-category-list to preserve exact category button count */}
        <div className="mt-1 space-y-0.5 border-t border-[#aca899] pt-1">
          <div className="grid grid-cols-2 gap-0.5">
            <button
              type="button"
              data-testid="pos-add-menu-cat"
              title="新增 POS 右面按鈕分類"
              onClick={() => void openPosAddMenuCatModal()}
              className="border border-[#15803d] bg-[#dcfce7] py-1 text-[12px] font-bold leading-none text-[#166534] hover:bg-[#bbf7d0]"
            >
              +
            </button>
            <button
              type="button"
              data-testid="pos-remove-menu-cat"
              title="移除當前 POS 右面按鈕分類"
              disabled={!activeQuickMenu || posQuickBusy}
              onClick={() => {
                if (!activeQuickMenu) return;
                const target = activeQuickMenu;
                setPosConfirmAction({
                  title: "移除 POS 按鈕分類",
                  message: `確定從 POS 右面按鈕欄移除「${target.titleZh}」？（不會刪除主分類或貨品）`,
                  onConfirm: async () => {
                    const res = await postPosQuickCategoryAction({
                      action: "delete_pos_menu",
                      menuId: target.id,
                    });
                    if (res) {
                      const remaining = (res.posMenus ?? []).filter((m) => m.code !== "BBG_92");
                      setActiveMenuId(remaining[0]?.id ?? null);
                      setActiveFt(getMinFtForMenu(remaining[0]));
                      setStatusMessage(`已移除按鈕分類：${target.titleZh}`);
                    }
                  },
                });
              }}
              className="border border-[#b91c1c] bg-[#fee2e2] py-1 text-[12px] font-bold leading-none text-[#991b1b] hover:bg-[#fecaca] disabled:opacity-40"
            >
              −
            </button>
          </div>
          <button
            type="button"
            data-testid="pos-open-catalog-mgr"
            onClick={() =>
              setCatalogModal({
                tab: "pos_buttons",
                initialMenuId: activeQuickMenu?.id ?? null,
                initialFt: activeFt,
              })
            }
            className="w-full border border-[#7f9db9] bg-white py-0.5 text-[10px] font-bold text-[#0a246a] hover:bg-[#dbeafe]"
          >
            貨品/分類管理
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col select-none print:static print:inset-auto print:h-auto print:bg-white"
      style={{ background: "#f0f0f0", fontFamily: VB_FONT }}
    >
      {/* ── 1. top toolbar ─────────────────────────────────────────────── */}
      <div className="flex items-stretch border-b border-[#aca899] bg-[#f0f0f0] print:hidden">
        <button type="button" className={toolbarBtn} onClick={() => setShowExitConfirm(true)} title="登出">
          <LegacyIcon name="logout" className="h-5 w-5" />
          登出
        </button>
        <button
          type="button"
          className={toolbarBtn}
          style={showBillQuery ? { background: "#fff8dc" } : undefined}
          onClick={() => setShowBillQuery(true)}
          title="查單"
        >
          <LegacyIcon name="billQuery" className="h-5 w-5" />
          查單
        </button>
        <div className="my-1 w-px bg-[#aca899]" aria-hidden="true" />
        <button
          type="button"
          className={toolbarBtn}
          style={workspaceMode === "inventory" ? { background: "#fff8dc" } : undefined}
          onClick={() => setWorkspaceMode((w) => (w === "inventory" ? "retail" : "inventory"))}
          title="存貨"
        >
          <LegacyIcon name="stock" className="h-5 w-5" />
          存貨
        </button>
        <button
          type="button"
          className={toolbarBtn}
          style={showHarpPanel ? { background: "#fff8dc" } : undefined}
          onClick={() => setShowHarpPanel(true)}
          title="豎琴"
        >
          <svg className="h-5 w-5" viewBox="0 0 24 24" aria-hidden="true">
            <path
              d="M6 3 C10 7, 13 11, 16 9 C18 7.5, 20 5, 21 3 C19 10, 17 15, 13 18 C9 20, 6 21, 4 22 C7 17, 10 13, 10 9 C10 6.5, 8 4.5, 5 3.5 Z"
              fill="#7c4a1e"
            />
            <line x1="8" y1="6" x2="8" y2="19" stroke="#d4af37" strokeWidth="1" />
            <line x1="11" y1="8" x2="11" y2="17" stroke="#d4af37" strokeWidth="1" />
            <line x1="14" y1="9" x2="14" y2="15" stroke="#d4af37" strokeWidth="1" />
          </svg>
          豎琴
        </button>
        <div className="my-1 w-px bg-[#aca899]" aria-hidden="true" />
        <button
          type="button"
          className={toolbarBtn}
          style={
            workspaceMode === "retail" && docType === "RETAIL_SALE" && sideMenu === "info"
              ? { background: "#fff8dc" }
              : workspaceMode === "priceCheck"
                ? { background: "#fff3c4" }
                : undefined
          }
          onClick={() => {
            if (
              workspaceMode === "retail" &&
              docType === "RETAIL_SALE" &&
              sideMenu === "info" &&
              (rightPanel === "image" || rightPanel === "info")
            ) {
              setWorkspaceMode("priceCheck");
              setTenderMode(false);
              return;
            }
            setDocType("RETAIL_SALE");
            setWorkspaceMode("retail");
            setSideMenu("info");
            setRightPanel("image");
            setTenderMode(false);
          }}
          title="零售"
        >
          <LegacyIcon name="retail" className="h-5 w-5" />
          零售
        </button>
        <button
          type="button"
          className={toolbarBtn}
          style={sideMenu === "otherTxn" ? { background: "#fff8dc" } : undefined}
          onClick={() => {
            setWorkspaceMode("retail");
            setSideMenu("otherTxn");
          }}
          title="其他交易"
        >
          <LegacyIcon name="otherTxn" className="h-5 w-5" />
          其他交易
        </button>
        <div className="my-1 w-px bg-[#aca899]" aria-hidden="true" />
        <button
          type="button"
          className={toolbarBtn}
          style={sideMenu === "cashier" ? { background: "#fff8dc" } : undefined}
          onClick={() => {
            setWorkspaceMode("retail");
            setSideMenu("cashier");
          }}
          title="收銀員"
        >
          <LegacyIcon name="cashier" className="h-5 w-5" />
          收銀員
        </button>
        <button
          type="button"
          className={toolbarBtn}
          style={sideMenu === "manager" ? { background: "#fff8dc" } : undefined}
          onClick={() => {
            setWorkspaceMode("retail");
            setSideMenu("manager");
          }}
          title="經理"
        >
          <LegacyIcon name="manager" className="h-5 w-5" />
          經理
        </button>
        <button
          type="button"
          className={toolbarBtn}
          style={sideMenu === "salesData" || sideMenu === "historicalData" ? { background: "#fff8dc" } : undefined}
          onClick={() => {
            if (!["receiptHourly", "receiptItem"].includes(workspaceMode)) {
              setWorkspaceMode("retail");
            }
            setSideMenu("salesData");
          }}
          title="營業數據"
        >
          <LegacyIcon name="bdata" className="h-5 w-5" />
          營業數據
        </button>
        <button
          type="button"
          className={toolbarBtn}
          style={sideMenu === "support" ? { background: "#fff8dc" } : undefined}
          onClick={() => {
            setWorkspaceMode("retail");
            setSideMenu("support");
          }}
          title="支援"
        >
          <LegacyIcon name="support" className="h-5 w-5" />
          支援
        </button>
        <div className="my-1 w-px bg-[#aca899]" aria-hidden="true" />
        <button
          type="button"
          className={toolbarBtn}
          style={sideMenu === "buttons" ? { background: "#fff8dc" } : undefined}
          onClick={() => {
            setWorkspaceMode("retail");
            setSideMenu("buttons");
            setRightPanel("quickpick");
          }}
          title="按鈕"
        >
          <LegacyIcon name="buttons" className="h-5 w-5" />
          按鈕
        </button>
        <button
          type="button"
          className={toolbarBtn}
          style={rightPanel === "info" && sideMenu === "info" ? { background: "#fff8dc" } : undefined}
          onClick={() => {
            setWorkspaceMode("retail");
            setSideMenu("info");
            setRightPanel("info");
          }}
          title="資訊"
        >
          <LegacyIcon name="info" className="h-5 w-5" />
          資訊
        </button>
        <div className="ml-auto flex items-center pr-3">
          <ERunWordmark />
        </div>
      </div>

      {/* ── 2. status strip ────────────────────────────────────────────── */}
      <div className="flex items-center border-b border-[#d4d0c8] bg-[#f0f0f0] text-[12px] text-black print:hidden">
        <span className="border-r border-[#d4d0c8] px-2 py-0.5">
          {storeContext?.shopNameEn ?? "Central"}({storeContext?.legacySn ?? 1})
        </span>
        <span className="border-r border-[#d4d0c8] px-2 py-0.5">{session?.displayName ?? "未登入"}</span>
        <span suppressHydrationWarning className="border-r border-[#d4d0c8] px-2 py-0.5">{dateStr}</span>
        <span suppressHydrationWarning className="border-r border-[#d4d0c8] px-2 py-0.5">{timeStr}</span>
        {selectedCustomer ? (
          <span className="border-r border-[#d4d0c8] px-2 py-0.5">
            會員：{selectedCustomer.nameZh || selectedCustomer.nameEn}（{selectedCustomer.pointsBalance} 分）
          </span>
        ) : null}
        {selectedSalesperson ? (
          <span className="border-r border-[#d4d0c8] bg-[#e8eef5] px-2 py-0.5">
            銷售員：{selectedSalesperson.displayName}
          </span>
        ) : null}
        {isDelivery ? <span className="border-r border-[#d4d0c8] bg-[#fff3c4] px-2 py-0.5 font-bold">送貨</span> : null}
        {editingInvoiceNo ? <span className="px-2 py-0.5 text-[#c00000]">修改：{editingInvoiceNo}</span> : null}
        <span className="ml-auto px-2 py-0.5 font-bold">{modeLabel}</span>
      </div>

      {/* ── 3. main area ───────────────────────────────────────────────── */}
      {workspaceMode === "inventory" ? (
        <div className="flex min-h-0 flex-1 overflow-hidden print:overflow-visible">
          <StockPanel embedded onClose={() => setWorkspaceMode("retail")} />
        </div>
      ) : workspaceMode === "priceCheck" ? (
        <div className="flex min-h-0 flex-1 overflow-hidden print:overflow-visible">
          <PriceCheckWorkspace
            entryBuffer={entryBuffer}
            onEntryBufferChange={setEntryBuffer}
            productQuery={productQuery}
            onProductQueryChange={setProductQuery}
            onSwitchToRetail={() => {
              setEntryBuffer("");
              setWorkspaceMode("retail");
            }}
            onOpenQuickPick={() => {
              setEntryBuffer("");
              setWorkspaceMode("retail");
              setSideMenu("buttons");
              setRightPanel("quickpick");
            }}
            onAddItemToCart={(p) => {
              addItem(p);
              setWorkspaceMode("retail");
            }}
          />
        </div>
      ) : workspaceMode === "monthlyBusiness" || workspaceMode === "monthlyItem" ? (
        <div className="flex min-h-0 flex-1 overflow-hidden print:overflow-visible">
          <div className="min-w-0 flex-1">
            <LegacyReceiptReportView
              kind={workspaceMode}
              shopLabel={`${storeContext?.shopNameEn ?? "Central"}(${storeContext?.legacySn ?? 1})`}
              staffName={session?.displayName ?? "收銀員"}
              staffCode={String(session?.staffId ?? 1)}
              onExit={() => setWorkspaceMode("retail")}
              onOpenTabularReport={() => {
                if (workspaceMode === "monthlyBusiness") {
                  setActiveReport("history");
                } else {
                  setCenterTab("items");
                  setActiveReport("center");
                }
              }}
            />
          </div>
          <div className="flex print:hidden">{renderSideMenu()}</div>
        </div>
      ) : workspaceMode === "salesStats" ||
        workspaceMode === "memberStats" ||
        workspaceMode === "staffStats" ? (
        <div className="flex min-h-0 flex-1 overflow-hidden print:overflow-visible">
          <div className="min-w-0 flex-1">
            <LegacyStatsWorkspace
              kind={
                workspaceMode === "salesStats"
                  ? "sales"
                  : workspaceMode === "memberStats"
                    ? "member"
                    : "staff"
              }
              categories={storeCategories}
              onOpenFullStatsModal={() => setActiveReport("stats")}
            />
          </div>
          <div className="flex print:hidden">{renderSideMenu()}</div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1">
          {/* left: receipt view (時飛/項飛) OR retail input + grid + totals + tender + 6 function buttons */}
          <div className="flex min-w-0 flex-1 flex-col">
            {workspaceMode === "receiptHourly" || workspaceMode === "receiptItem" ? (
              <LegacyReceiptReportView
                kind={workspaceMode === "receiptHourly" ? "hourly" : "item"}
                shopLabel={`${storeContext?.shopNameEn ?? "Central"}(${storeContext?.legacySn ?? 1})`}
                staffName={session?.displayName ?? "收銀員"}
                staffCode={String(session?.staffId ?? 1)}
                onExit={() => setWorkspaceMode("retail")}
                onOpenTabularReport={() =>
                  setActiveReport(workspaceMode === "receiptHourly" ? "hourly" : "items")
                }
              />
            ) : (
              <>
                <div className="flex items-center gap-1 border-b border-[#d4d0c8] p-1">
                  <button
                    type="button"
                    title="查價模式"
                    onClick={() => setWorkspaceMode("priceCheck")}
                    className="border border-[#c99e00] bg-[#ffe650] px-1.5 py-0.5 text-[11px] font-bold text-[#003399] hover:bg-[#ffdf22]"
                  >
                    查價
                  </button>
                  <span className="text-[11px] text-[#555]">Item1</span>
                  <AutoSuggestInput
                    theme="legacy"
                    name="posBarcode"
                    autoComplete="on"
                    suggestKind="product"
                    minChars={2}
                    historyKey="pos_barcode"
                    value={entryBuffer}
                    onChange={(e) => setEntryBuffer(e.target.value)}
                    onValueSelect={(val) => {
                      void commitBarcode(val);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                        void commitBarcode();
                      }
                    }}
                    placeholder="條碼"
                    className="w-36 border border-[#aca899] bg-white px-1 py-1 text-[13px]"
                  />
                  <span className="text-[11px] text-[#555]">Item2</span>
                  <AutoSuggestInput
                    theme="legacy"
                    name="posProductQuery"
                    autoComplete="on"
                    suggestKind="product"
                    historyKey="pos_prod_query"
                    value={productQuery}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (val.trim() !== "") setRightPanel("products");
                      void runProductSearch(val, 1);
                    }}
                    onValueSelect={(val) => {
                      void commitProductQuery(val, true);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                        void commitProductQuery();
                      }
                    }}
                    placeholder="貨品編號 / 名稱"
                    className="min-w-0 flex-1 border border-[#aca899] bg-white px-1 py-1 text-[13px]"
                  />
                  <button
                    type="button"
                    className="border border-[#aca899] bg-[#f0f0f0] px-2 py-1"
                    title="查單"
                    onClick={() => setShowBillQuery(true)}
                  >
                    🧾
                  </button>
                  <button
                    type="button"
                    className="border border-[#aca899] bg-[#f0f0f0] px-2 py-1"
                    title="上一筆"
                    onClick={() => moveSelection(-1)}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    className="border border-[#aca899] bg-[#f0f0f0] px-2 py-1"
                    title="下一筆"
                    onClick={() => moveSelection(1)}
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    disabled={!canMoveSelectedUp}
                    onClick={() => moveCartLineOrder(-1)}
                    className="border border-[#aca899] bg-[#f0f0f0] px-1.5 py-1 text-[11px] hover:bg-white disabled:opacity-40"
                    title="上移項目 (Alt+↑)"
                  >
                    上移
                  </button>
                  <button
                    type="button"
                    disabled={!canMoveSelectedDown}
                    onClick={() => moveCartLineOrder(1)}
                    className="border border-[#aca899] bg-[#f0f0f0] px-1.5 py-1 text-[11px] hover:bg-white disabled:opacity-40"
                    title="下移項目 (Alt+↓)"
                  >
                    下移
                  </button>
                  <button
                    type="button"
                    disabled={cart.length < 2}
                    onClick={sortCartByCode}
                    className="border border-[#aca899] bg-[#f0f0f0] px-1.5 py-1 text-[11px] hover:bg-white disabled:opacity-40"
                    title="按貨碼排序"
                  >
                    排序
                  </button>
                  <button
                    type="button"
                    className="border border-[#aca899] bg-[#f0f0f0] px-2 py-1"
                    title="鍵盤"
                    onClick={() => {
                      setWorkspaceMode("retail");
                      setSideMenu("buttons");
                      setRightPanel("quickpick");
                    }}
                  >
                    ⌨️
                  </button>
                  <button
                    type="button"
                    className="border border-[#aca899] bg-[#f0f0f0] px-2 py-1"
                    title="輸入"
                    onClick={() => {
                      if (entryBuffer.trim()) void commitBarcode();
                      else if (productQuery.trim()) void commitProductQuery();
                    }}
                  >
                    ➡️
                  </button>
                </div>

                {/* In-place Amend Mode Banner & Delivery Setup Bar */}
                {editingInvoiceNo ? (
                  <div
                    data-testid="amend-mode-banner"
                    className="flex flex-wrap items-center justify-between gap-2 border-b border-[#d4d0c8] bg-[#fff8dc] px-2 py-1 text-[11px] text-black"
                  >
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-[#c00000]">修改原單：{editingInvoiceNo}</span>
                      {editingExistingPaidHkd > 0 ? (
                        <span className="font-mono text-[#0a7a2f]">
                          已付訂金 {formatHkd(editingExistingPaidHkd)}（保留）
                        </span>
                      ) : null}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <select
                        aria-label="修改單號模式"
                        value={amendMode}
                        onChange={(e) => {
                          const next = e.target.value as "in_place" | "copy_new" | "supersede";
                          setAmendMode(next);
                        }}
                        className="border border-[#7f9db9] bg-white px-1.5 py-0.5 text-[11px]"
                      >
                        <option value="in_place">保留原單號 (預設)</option>
                        <option value="copy_new">另開新單 / 分拆發票 (保留原單)</option>
                        <option value="supersede">作廢原單重開新單 (Revise)</option>
                      </select>
                      {editingExistingPaidHkd > 0 ? (
                        <button
                          type="button"
                          onClick={() => setShowDepositManagerNo(editingInvoiceNo)}
                          className="border border-[#0a246a] bg-[#dbeafe] px-2 py-0.5 text-[11px] font-bold text-[#0a246a] hover:bg-white"
                        >
                          加訂/改訂/取消訂
                        </button>
                      ) : null}
                    </div>
                  </div>
                ) : null}

                {isDelivery ? (
                  <div
                    data-testid="delivery-draft-bar"
                    className="flex flex-wrap items-center justify-between gap-2 border-b border-[#d4d0c8] bg-[#e6f0fa] px-2 py-1 text-[11px] text-black"
                  >
                    <div className="truncate">
                      <strong className="text-[#0a246a]">送貨設定：</strong>
                      <span className="font-mono">{deliveryDraft.scheduledDate || getTodayHkt()}</span>
                      {" · "}
                      <span className="font-mono">{deliveryDraft.recipientPhone || selectedCustomer?.phone || "未填電話"}</span>
                      {" · "}
                      <span>{deliveryDraft.deliveryAddress || selectedCustomer?.address || "未填地址"}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowDeliverySetupModal(true)}
                      className="shrink-0 border border-[#0a246a] bg-white px-2 py-0.5 text-[11px] font-bold text-[#0a246a] hover:bg-[#dbeafe]"
                    >
                      送貨設定 (改期/改地址)
                    </button>
                  </div>
                ) : null}

                {/* Multi-select shortcut banner when 2+ lines selected */}
                {selectedLineIds.length > 1 ? (
                  <div
                    data-testid="multi-select-bar"
                    className="flex flex-wrap items-center justify-between gap-2 border-b border-[#316ac5] bg-[#dbeafe] px-2 py-1 text-[11px] text-[#0a246a]"
                  >
                    <span className="font-bold">已選取 {selectedLineIds.length} 項（可拖曳調整位置 / Ctrl+Click / Shift+Click）</span>
                    <div className="flex flex-wrap items-center gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedLineIds(cart.map((c) => c.lineId));
                          setAnchorLineId(cart[0]?.lineId ?? null);
                        }}
                        className="border border-[#7f9db9] bg-white px-2 py-0.5 hover:bg-[#eff6ff]"
                      >
                        全選 ({cart.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setRightPanel("promo");
                          setPromoScope("selected");
                        }}
                        className="border border-[#0a246a] bg-[#fff8dc] px-2 py-0.5 font-bold hover:bg-[#fef08a]"
                      >
                        對已選套用優惠
                      </button>
                      <button
                        type="button"
                        onClick={() => removeSelectedLines()}
                        className="border border-[#991b1b] bg-[#fee2e2] px-2 py-0.5 font-bold text-[#991b1b] hover:bg-[#fecaca]"
                      >
                        刪除已選 ({selectedLineIds.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => selectSingleLine(null)}
                        className="border border-[#7f9db9] bg-white px-2 py-0.5 hover:bg-[#eff6ff]"
                      >
                        取消選取
                      </button>
                    </div>
                  </div>
                ) : null}

                {/* item grid — 條碼 | 貨品 | 顏色 | 尺碼 | 數量 | 單價 | % | 價錢 */}
                <div
                  className="min-h-0 flex-1 overflow-auto bg-[#dfe7f0]"
                  onDragOver={(e) => {
                    if (draggedLineIds.length === 0) return;
                    e.preventDefault();
                    e.dataTransfer.dropEffect = "move";
                    const rect = e.currentTarget.getBoundingClientRect();
                    if (e.clientY - rect.top < 48) {
                      e.currentTarget.scrollTop -= 14;
                    } else if (rect.bottom - e.clientY < 36) {
                      e.currentTarget.scrollTop += 14;
                    }
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    const rawIds = e.dataTransfer.getData("text/plain");
                    const movingIds =
                      draggedLineIds.length > 0
                        ? draggedLineIds
                        : rawIds
                          ? rawIds.split(",").filter(Boolean)
                          : [];
                    if (movingIds.length > 0) {
                      reorderCartByDrop(movingIds, null, "after");
                    }
                    setDraggedLineIds([]);
                    setDragOverTarget(null);
                  }}
                >
                  <table className="w-full border-collapse text-[12px]">
                    <thead className="sticky top-0">
                      <tr className="bg-[#e8eef5] text-left text-black">
                        <th className="border-b border-[#aca899] px-2 py-1 font-normal">貨碼</th>
                        <th className="border-b border-[#aca899] px-2 py-1 font-normal">貨品</th>
                        <th className="border-b border-[#aca899] px-2 py-1 font-normal">顏色</th>
                        <th className="border-b border-[#aca899] px-2 py-1 font-normal">尺碼</th>
                        <th className="border-b border-[#aca899] px-2 py-1 text-right font-normal">數量</th>
                        <th className="border-b border-[#aca899] px-2 py-1 text-right font-normal">單價</th>
                        <th className="border-b border-[#aca899] px-2 py-1 text-right font-normal">%</th>
                        <th className="border-b border-[#aca899] px-2 py-1 text-right font-normal">價錢</th>
                      </tr>
                    </thead>
                    <tbody>
                      {cart.map((line, idx) => {
                        const net = totals.lines[idx]?.netHkd ?? 0;
                        const active = selectedLineSet.has(line.lineId);
                        const isDragged = draggedLineSet.has(line.lineId);
                        const isDropBefore =
                          dragOverTarget?.lineId === line.lineId && dragOverTarget.position === "before";
                        const isDropAfter =
                          dragOverTarget?.lineId === line.lineId && dragOverTarget.position === "after";
                        return (
                          <tr
                            key={line.lineId}
                            data-line-id={line.lineId}
                            data-selected={active ? "true" : "false"}
                            draggable
                            onDragStart={(e) => {
                              const movingIds = selectedLineSet.has(line.lineId)
                                ? cart.filter((c) => selectedLineSet.has(c.lineId)).map((c) => c.lineId)
                                : [line.lineId];
                              setDraggedLineIds(movingIds);
                              setDragOverTarget(null);
                              e.dataTransfer.effectAllowed = "move";
                              e.dataTransfer.setData("text/plain", movingIds.join(","));
                              if (movingIds.length > 1) {
                                const ghost = document.createElement("div");
                                ghost.textContent = `移動已選取 ${movingIds.length} 項貨品`;
                                ghost.style.position = "fixed";
                                ghost.style.top = "-9999px";
                                ghost.style.left = "-9999px";
                                ghost.style.padding = "6px 12px";
                                ghost.style.background = "#1d4ed8";
                                ghost.style.color = "#ffffff";
                                ghost.style.fontSize = "12px";
                                ghost.style.fontWeight = "700";
                                ghost.style.borderRadius = "4px";
                                ghost.style.boxShadow = "0 4px 12px rgba(0,0,0,0.28)";
                                ghost.style.whiteSpace = "nowrap";
                                ghost.style.pointerEvents = "none";
                                document.body.appendChild(ghost);
                                e.dataTransfer.setDragImage(ghost, 16, 16);
                                window.requestAnimationFrame(() => ghost.remove());
                              }
                            }}
                            onDragOver={(e) => {
                              e.preventDefault();
                              e.dataTransfer.dropEffect = "move";
                              if (draggedLineSet.has(line.lineId)) {
                                if (dragOverTarget) setDragOverTarget(null);
                                return;
                              }
                              const pos = resolveDropPosition(
                                e.clientY,
                                e.currentTarget.getBoundingClientRect(),
                                draggedLineIds,
                                idx,
                              );
                              if (dragOverTarget?.lineId !== line.lineId || dragOverTarget.position !== pos) {
                                setDragOverTarget({ lineId: line.lineId, position: pos });
                              }
                            }}
                            onDrop={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              const rawIds = e.dataTransfer.getData("text/plain");
                              const movingIds =
                                draggedLineIds.length > 0
                                  ? draggedLineIds
                                  : rawIds
                                    ? rawIds.split(",").filter(Boolean)
                                    : [];
                              if (movingIds.length > 0) {
                                const pos =
                                  dragOverTarget?.lineId === line.lineId
                                    ? dragOverTarget.position
                                    : resolveDropPosition(
                                        e.clientY,
                                        e.currentTarget.getBoundingClientRect(),
                                        movingIds,
                                        idx,
                                      );
                                reorderCartByDrop(movingIds, line.lineId, pos);
                              }
                              setDraggedLineIds([]);
                              setDragOverTarget(null);
                            }}
                            onDragEnd={() => {
                              setDraggedLineIds([]);
                              setDragOverTarget(null);
                            }}
                            onMouseDown={(e) => {
                              if (e.shiftKey || e.ctrlKey || e.metaKey) e.preventDefault();
                            }}
                            onClick={(e) => handleCartRowClick(line.lineId, idx, e)}
                            onDoubleClick={() =>
                              setEditingLineState({
                                lineId: line.lineId,
                                sku: line.item.sku,
                                qty: String(line.quantity),
                                price: String(getLineUnitPrice(line)),
                                discPct: String(Number((line.discountRate * 100).toFixed(2))),
                                notes: line.notes ?? "",
                                serialNo: line.serialNo ?? "",
                              })
                            }
                            title={`點選單行；Ctrl+點選多選；Shift+點選連選；拖曳單項或多項調整次序；雙擊修改（條碼: ${line.item.sku}）`}
                            className={`cursor-grab active:cursor-grabbing ${active ? "bg-[#316ac5] text-white" : idx % 2 ? "bg-[#e9eff6]" : "bg-[#dfe7f0]"} ${isDragged ? "opacity-50" : ""} ${isDropBefore ? "shadow-[inset_0_3px_0_0_#1d4ed8]" : ""} ${isDropAfter ? "shadow-[inset_0_-3px_0_0_#1d4ed8]" : ""}`}
                          >
                            <td className="px-2 py-1 font-mono" title={`條碼: ${line.item.sku}`}>
                              <div>{line.item.ubc || line.item.sku}</div>
                              {line.item.ubc && line.item.ubc !== line.item.sku ? (
                                <div className={`text-[10px] ${active ? "text-[#dbeafe]" : "text-[#666]"}`}>
                                  {line.item.sku}
                                </div>
                              ) : null}
                            </td>
                            <td className="px-2 py-1">
                              <div>
                                {line.item.nameZh || line.item.nameEn}
                                {line.isCustomerSpecialPrice ? (
                                  <span
                                    className={`ml-1 border px-1 text-[9px] font-bold ${
                                      active
                                        ? "border-white bg-[#1e40af] text-[#fef08a]"
                                        : "border-[#b45309] bg-[#fef3c7] text-[#92400e]"
                                    }`}
                                  >
                                    客戶特價
                                  </span>
                                ) : null}
                              </div>
                              {line.serialNo || line.notes ? (
                                <div className={`text-[10px] ${active ? "text-[#ffe6a0]" : "text-[#444]"}`}>
                                  {line.serialNo ? `S/N:${line.serialNo}` : ""}
                                  {line.serialNo && line.notes ? " · " : ""}
                                  {line.notes ?? ""}
                                </div>
                              ) : null}
                            </td>
                            <td className="px-2 py-1">{line.item.colorName || "-"}</td>
                            <td className="px-2 py-1">
                              {line.item.sizeName ||
                                (line.item.buttonLabelZh && line.item.buttonLabelZh !== line.item.nameZh
                                  ? line.item.buttonLabelZh
                                  : "-")}
                            </td>
                            <td className="px-2 py-1 text-right font-mono">{line.quantity}</td>
                            <td className="px-2 py-1 text-right font-mono">{formatHkd(getLineUnitPrice(line))}</td>
                            <td className="px-2 py-1 text-right font-mono">
                              {line.discountRate > 0 ? `${(line.discountRate * 100).toFixed(0)}` : ""}
                            </td>
                            <td className="px-2 py-1 text-right font-mono">{formatHkd(net)}</td>
                          </tr>
                        );
                      })}
                      {cart.length === 0
                        ? Array.from({ length: 12 }).map((_, i) => (
                            <tr key={i} className={i % 2 ? "bg-[#e9eff6]" : "bg-[#dfe7f0]"}>
                              <td className="px-2 py-1" colSpan={8}>
                                &nbsp;
                              </td>
                            </tr>
                          ))
                        : null}
                    </tbody>
                  </table>
                </div>

                {/* 客付/應找 (tender mode) + totals strip */}
                <div className="flex items-stretch border-t border-[#d4d0c8]">
                  {tenderMode ? (
                    <div className="w-52 border-r border-[#d4d0c8] p-1 text-[12px] text-black">
                      <div className="flex justify-between">
                        <span>客付</span>
                        <span>{TENDERS.find((t) => t.key === selectedTender)?.zh ?? ""}</span>
                        <span className="font-mono">
                          {selectedTender === "CASH" ? entryBuffer || "0.0" : formatHkd(remainingDue)}
                        </span>
                      </div>
                      <div className="mt-2 flex items-end justify-between">
                        <span className="font-bold text-[#2e7ec2]">應找</span>
                        <span className="font-mono text-[20px] font-bold text-[#2e7ec2]">
                          {formatHkd(changeDue)}
                        </span>
                      </div>
                    </div>
                  ) : null}
                  <div className="ml-auto flex items-end gap-5 px-3 py-1 text-[12px] text-black">
                    <div className="text-right">
                      <div className="text-[#2e7ec2]">金額</div>
                      <div className="font-mono">{formatHkd(grossAmount)}</div>
                    </div>
                    <div className="text-right">
                      <div className="text-[#2e7ec2]">單折</div>
                      <div className="font-mono">{formatHkd(lineDiscountTotal)}</div>
                    </div>
                    <div className="text-right">
                      <div className="text-[#2e7ec2]">會員折扣/調整</div>
                      <div className="font-mono">
                        {crm.redeemedPoints > 0 ? `-${crm.redeemedPoints}分` : "0"}
                      </div>
                    </div>
                    <div className="text-right">
                      <div className="flex items-center justify-end gap-1 text-[14px] font-bold">
                        <span className="text-[11px] text-[#003399]">▸</span>
                        <span>總計</span>
                      </div>
                      <div className="font-mono text-[26px] font-bold leading-none">
                        {netPayableHkd === 0 ? "$0.0" : formatHkd(netPayableHkd)}
                      </div>
                    </div>
                  </div>
                </div>

                {/* ── 4. tender panel (方法) inside left column ────────── */}
                {tenderMode ? (
                  <div className="border-t border-[#aca899] bg-[#f0f0f0] p-1">
                    {depositTargetInvoice ? (
                      <div
                        data-testid="deposit-topup-banner"
                        className="mb-1 flex flex-wrap items-center justify-between gap-2 border border-[#2e7ec2] bg-[#e6f0fa] px-2 py-1 text-[11px] text-black"
                      >
                        <span>
                          <strong>加訂模式</strong> · 原單 <span className="font-mono font-bold">{depositTargetInvoice.invoiceNo}</span>
                        </span>
                        <span className="font-mono">
                          總額 {formatHkd(depositTargetInvoice.netAmountHkd)} ｜ 已付訂金{" "}
                          <strong className="text-[#0a7a2f]">{formatHkd(depositTargetInvoice.alreadyPaidHkd)}</strong>
                        </span>
                      </div>
                    ) : null}
                    <div className="flex flex-wrap items-center gap-1.5 pb-1 text-[11px] text-black">
                      <span>
                        尚欠餘額：
                        <strong className="font-mono text-[#c00000]">{formatHkd(remainingDue)}</strong>
                      </span>
                      {appliedSplits.map((sp) => (
                        <span
                          key={sp.id}
                          className="inline-flex items-center gap-1 border border-[#7f9db9] bg-white px-1.5 py-0.5 font-mono"
                        >
                          {sp.tenderCode} {formatHkd(sp.amountHkd)}
                          <button
                            type="button"
                            onClick={() =>
                              setAppliedSplits((prev) => prev.filter((x) => x.id !== sp.id))
                            }
                            className="text-[#c00000]"
                          >
                            ×
                          </button>
                        </span>
                      ))}
                      <button
                        type="button"
                        onClick={handlePartialOrDepositPayment}
                        disabled={remainingDue <= 0 || cart.length === 0}
                        className="ml-auto border border-[#7f9db9] bg-[#fff8dc] px-2.5 py-0.5 text-[11px] font-bold text-black hover:bg-[#ffefb5] disabled:opacity-40"
                      >
                        落訂 / 部分付款 (付款二)
                      </button>
                      {(depositTargetInvoice || editingInvoiceNo) ? (
                        <button
                          type="button"
                          onClick={() =>
                            setShowDepositManagerNo(
                              depositTargetInvoice?.invoiceNo ?? editingInvoiceNo!,
                            )
                          }
                          className="border border-[#0a246a] bg-[#dbeafe] px-2 py-0.5 text-[11px] font-bold text-[#0a246a] hover:bg-white"
                        >
                          加訂/改訂/取消訂
                        </button>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap items-stretch gap-1">
                      {visibleTenders.map((t) => (
                        <button
                          key={t.key}
                          type="button"
                          onClick={() => setSelectedTender(t.key)}
                          className={`flex min-w-[76px] flex-1 items-center justify-center border px-1.5 py-1.5 text-[12px] ${
                            selectedTender === t.key
                              ? "border-[#316ac5] bg-[#316ac5] font-bold text-white"
                              : "border-[#aca899] bg-white text-black hover:bg-[#e5e1d5]"
                          }`}
                        >
                          <span className="font-bold">{t.zh}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null}

                {/* ── 5. function key row directly under LEFT pane ─────── */}
                <div className="flex border-t border-[#aca899] bg-[#f0f0f0]">
                  {selectedLineIds.length > 0 ? (
                    <button
                      type="button"
                      className={fnBtn}
                      onClick={() => removeSelectedLines()}
                      title="取消項目"
                    >
                      <svg className="h-5 w-5" viewBox="0 0 24 24" aria-hidden="true">
                        <path
                          d="M5 5l14 14M19 5L5 19"
                          stroke="#d0523c"
                          strokeWidth="3.5"
                          strokeLinecap="round"
                        />
                      </svg>
                      {selectedLineIds.length > 1 ? `取消項目 (${selectedLineIds.length})` : "取消項目"}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className={fnBtn}
                      style={docType === "SALES_RETURN" ? { background: "#ffd7d7" } : undefined}
                      onClick={toggleReturnMode}
                      title="退售"
                    >
                      <svg className="h-5 w-9" viewBox="0 0 36 20" aria-hidden="true">
                        <text x="18" y="15" textAnchor="middle" fontSize="12" fontWeight="700" fill="#c9543d">
                          VOID
                        </text>
                      </svg>
                      退售
                    </button>
                  )}
                  <button
                    type="button"
                    className={fnBtn}
                    disabled={!depositTargetInvoice}
                    style={
                      depositTargetInvoice
                        ? { background: "#e6f0fa", color: "#0a246a", fontWeight: 700 }
                        : { opacity: 0.35, cursor: "not-allowed" }
                    }
                    onClick={exitDepositTopUpMode}
                    title="離開加訂"
                  >
                    <LegacyIcon name="exit" className="h-5 w-5" />
                    離開加訂
                  </button>
                  <button type="button" className={fnBtn} onClick={overridePrice} title="改價">
                    <svg className="h-5 w-5" viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M3 12l8.5-8.5H20v8.5L11.5 20.5 3 12z" fill="#4f9d69" />
                      <circle cx="16.5" cy="7.5" r="1.5" fill="#fff" />
                      <path d="M13 21l2-5 6-6 2 2-6 6-4 3z" fill="#2e7ec2" />
                    </svg>
                    改價
                  </button>
                  <button
                    type="button"
                    className={fnBtn}
                    style={tenderMode ? { background: "#d7e7ff" } : undefined}
                    onClick={() => setTenderMode((v) => !v)}
                    title="方法"
                  >
                    <svg className="h-5 w-5" viewBox="0 0 24 24" aria-hidden="true">
                      <rect x="3" y="4" width="13" height="8" rx="1" fill="#4f9d69" />
                      <rect x="2" y="11" width="12" height="9" rx="1.5" fill="#2e7ec2" />
                      <rect x="4" y="15" width="4" height="2" fill="#e6f0fa" />
                      <ellipse cx="18" cy="18" rx="4" ry="2" fill="#d9a441" />
                      <ellipse cx="18" cy="15" rx="4" ry="2" fill="#e5b857" />
                    </svg>
                    方法
                  </button>
                  <button type="button" className={fnBtn} onClick={reselect} title="重選">
                    <svg className="h-5 w-5" viewBox="0 0 24 24" aria-hidden="true">
                      <circle cx="12" cy="12" r="9" fill="none" stroke="#c9543d" strokeWidth="3.2" />
                      <path d="M6.5 6.5l11 11" stroke="#c9543d" strokeWidth="3.2" strokeLinecap="round" />
                    </svg>
                    重選
                  </button>
                  <button
                    type="button"
                    className={`${fnBtn} border-r-0`}
                    disabled={cart.length === 0 || submitting}
                    style={cart.length === 0 || submitting ? { opacity: 0.35, cursor: "not-allowed" } : undefined}
                    onClick={() => void submitBill("completed")}
                    title="完成"
                  >
                    <svg className="h-5 w-5" viewBox="0 0 24 24" aria-hidden="true">
                      <circle cx="12" cy="12" r="10" fill="#4f9d69" />
                      <path
                        d="M7.5 12.2l3 3.1 6-6.3"
                        fill="none"
                        stroke="#fff"
                        strokeWidth="2.6"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                    {submitting ? "儲存中…" : "完成"}
                  </button>
                </div>
              </>
            )}
          </div>

          {/* right: panel area + keypad */}
          <div className="flex w-[42%] min-w-[430px] flex-col border-l border-[#aca899] print:hidden">
            {/* panel area */}
            <div className="min-h-0 flex-1 overflow-auto bg-white">
              {rightPanel === "quickpick" ? (
                <div className="p-1.5">
                  <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1 border-b border-[#aca899] pb-1">
                    <div className="flex flex-wrap items-center gap-0.5">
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
                      <button
                        type="button"
                        data-testid="pos-add-subtab"
                        title="新增副分類分頁"
                        disabled={!activeQuickMenu}
                        onClick={() => {
                          setPosTabNewZh("");
                          setPosTabNewEn("");
                          setPosTabModalOpen(true);
                        }}
                        className="border border-[#15803d] bg-[#dcfce7] px-1.5 py-0.5 text-[11px] font-bold leading-none text-[#166534] hover:bg-[#bbf7d0] disabled:opacity-40"
                      >
                        +
                      </button>
                      <button
                        type="button"
                        data-testid="pos-remove-subtab"
                        title="刪除當前副分類分頁"
                        disabled={!activeQuickMenu || !quickPickTabEntries.find((t) => t.ft === activeFt)?.id}
                        onClick={() => {
                          const targetTab = quickPickTabEntries.find((t) => t.ft === activeFt);
                          if (!targetTab?.id) return;
                          setPosConfirmAction({
                            title: "刪除副分類分頁",
                            message: `確定刪除分頁「${targetTab.label}」及此分頁下的快捷按鈕？`,
                            onConfirm: async () => {
                              const res = await postPosQuickCategoryAction({
                                action: "delete_subcategory",
                                id: targetTab.id,
                              });
                              if (res) {
                                const updatedMenu = (res.posMenus ?? []).find((m) => m.id === activeQuickMenu?.id);
                                setActiveFt(getMinFtForMenu(updatedMenu));
                                setStatusMessage(`已刪除分頁：${targetTab.label}`);
                              }
                            },
                          });
                        }}
                        className="border border-[#b91c1c] bg-[#fee2e2] px-1.5 py-0.5 text-[11px] font-bold leading-none text-[#991b1b] hover:bg-[#fecaca] disabled:opacity-40"
                      >
                        −
                      </button>
                    </div>
                    <div className="flex items-center gap-0.5">
                      <button
                        type="button"
                        data-testid="pos-add-quickpick-item"
                        title="新增貨品到此分頁按鈕"
                        disabled={!activeQuickMenu}
                        onClick={() => {
                          const firstEmpty = quickPickSlots.find((s) => !s.item)?.slot ?? 1;
                          setPosQuickSlotModal({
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
                            newPrice: "0",
                          });
                        }}
                        className="border border-[#15803d] bg-[#dcfce7] px-1.5 py-0.5 text-[10px] font-bold text-[#166534] hover:bg-[#bbf7d0] disabled:opacity-40"
                      >
                        + 加貨品
                      </button>
                      <button
                        type="button"
                        data-testid="pos-toggle-quickpick-edit"
                        title="切換按鈕編輯 / 刪除模式"
                        disabled={!activeQuickMenu}
                        onClick={() => setQuickPickEditMode((v) => !v)}
                        className={`border px-1.5 py-0.5 text-[10px] font-bold ${
                          quickPickEditMode
                            ? "border-[#991b1b] bg-[#fee2e2] text-[#991b1b]"
                            : "border-[#aca899] bg-[#f0f0f0] text-black hover:bg-white"
                        }`}
                      >
                        {quickPickEditMode ? "完成編輯" : "− 刪改按鈕"}
                      </button>
                    </div>
                  </div>
                  <div className="grid grid-cols-5 gap-1">
                    {quickPickSlots.map(({ slot, item }) =>
                      item ? (
                        <div key={`${activeQuickMenu?.id ?? 0}-${activeFt}-${slot}-${item.sku}`} className="relative">
                          <button
                            type="button"
                            onClick={() => {
                              if (quickPickEditMode) {
                                setPosQuickSlotModal({
                                  slot,
                                  mode: "existing",
                                  existingQuery: item.sku,
                                  selectedProduct: item,
                                  labelZh: item.buttonLabelZh || item.nameZh,
                                  labelEn: item.buttonLabelEn || item.nameEn,
                                  colorHex: item.colorHex ?? "",
                                  newSku: "",
                                  newUbc: "",
                                  newNameZh: "",
                                  newPrice: "0",
                                });
                              } else {
                                addItem(item);
                              }
                            }}
                            className={`flex h-14 w-full flex-col justify-between overflow-hidden border px-1 py-0.5 text-left text-[10px] leading-tight text-black ${
                              quickPickEditMode
                                ? "border-[#b45309] bg-[#fff8dc] hover:bg-[#fef08a]"
                                : "border-[#aca899] bg-[#e6e4dc] hover:bg-[#fff3c4] active:bg-[#ffe899]"
                            }`}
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
                          {quickPickEditMode && activeQuickMenu ? (
                            <button
                              type="button"
                              data-testid={`pos-remove-quickpick-slot-${slot}`}
                              title="移除此快捷按鈕"
                              onClick={(e) => {
                                e.stopPropagation();
                                void postPosQuickCategoryAction({
                                  action: "delete_pos_button",
                                  menuId: activeQuickMenu.id,
                                  ft: activeFt,
                                  bli: slot,
                                }).then((res) => {
                                  if (res) setStatusMessage(`已移除快捷按鈕 #${slot} (${item.sku})`);
                                });
                              }}
                              className="absolute right-0.5 top-0.5 flex h-4 w-4 items-center justify-center border border-[#991b1b] bg-[#fee2e2] text-[11px] font-bold leading-none text-[#991b1b] hover:bg-[#fecaca]"
                            >
                              −
                            </button>
                          ) : null}
                        </div>
                      ) : quickPickEditMode && activeQuickMenu ? (
                        <button
                          key={`empty-edit-${slot}`}
                          type="button"
                          onClick={() =>
                            setPosQuickSlotModal({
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
                              newPrice: "0",
                            })
                          }
                          className="flex h-14 items-center justify-center border border-dashed border-[#15803d] bg-[#f0fdf4] text-[14px] font-bold text-[#15803d] hover:bg-[#dcfce7]"
                          title={`新增貨品至位置 #${slot}`}
                        >
                          +
                        </button>
                      ) : (
                        <div key={`empty-${slot}`} className="h-14" aria-hidden="true" />
                      ),
                    )}
                  </div>
                </div>
              ) : null}

              {rightPanel === "products" ? (
                <LegacyPicker
                  title="貨品"
                  suggestKind="product"
                  items={products}
                  total={productTotal}
                  page={productPage}
                  pageSize={12}
                  query={productQuery}
                  loading={pickerLoading}
                  getKey={(product) => product.sku}
                  headerActions={
                    <>
                      <button
                        type="button"
                        title="新增貨品"
                        onClick={() => setCatalogModal({ tab: "products", initialCreateNew: true })}
                        className="border border-[#aca899] bg-[#dcfce7] px-1.5 py-0.5 text-[11px] font-bold text-[#166534] hover:bg-[#bbf7d0]"
                      >
                        +
                      </button>
                      <button
                        type="button"
                        title="修改貨品"
                        onClick={() =>
                          setCatalogModal({
                            tab: "products",
                            initialProductSku: selectedLine?.item.sku ?? products[0]?.sku ?? null,
                          })
                        }
                        className="border border-[#aca899] bg-[#f0f0f0] px-1.5 py-0.5 text-[11px] hover:bg-white"
                      >
                        ✏️
                      </button>
                      <button
                        type="button"
                        title="分類及按鈕管理"
                        onClick={() => setCatalogModal({ tab: "categories" })}
                        className="border border-[#aca899] bg-[#e6f0fa] px-1.5 py-0.5 text-[10px] font-bold text-[#0a246a] hover:bg-white"
                      >
                        分類
                      </button>
                    </>
                  }
                  columns={[
                    { header: "貨碼(*)", render: (product) => product.ubc || product.sku },
                    { header: "貨品", render: (product) => product.nameZh || product.nameEn },
                    { header: "顏色", render: (product) => product.colorName || "-" },
                    { header: "單價", numeric: true, render: (product) => formatHkd(product.unitPriceHkd) },
                  ]}
                  onQueryChange={(query) => void runProductSearch(query, 1)}
                  onPageChange={(page) => void runProductSearch(productQuery, page)}
                  onCommitQuery={(q) => void commitProductQuery(q, true)}
                  onSelect={addItem}
                />
              ) : null}

              {rightPanel === "members" ? (
                <LegacyPicker
                  title="會員"
                  suggestKind="customer"
                  valueField={
                    memberSearchScope === "phone"
                      ? "phone"
                      : memberSearchScope === "name"
                        ? "nameZh"
                        : "legacyId"
                  }
                  items={customers}
                  total={customerTotal}
                  page={customerPage}
                  pageSize={12}
                  query={customerQuery}
                  loading={pickerLoading}
                  selectedKey={selectedCustomer?.id}
                  getKey={(customer) => customer.id}
                  matchItem={(customer, qLower) =>
                    customer.legacyId.toLowerCase() === qLower ||
                    (customer.phone ?? "").toLowerCase() === qLower ||
                    (customer.nameZh ?? "").toLowerCase() === qLower ||
                    (customer.nameEn ?? "").toLowerCase() === qLower
                  }
                  onCommitQuery={(rawQ) => {
                    const clean = rawQ.trim();
                    if (!clean) {
                      void runCustomerSearch("", 1);
                      return;
                    }
                    const qLower = clean.toLowerCase();
                    const localHit = customers.find(
                      (c) =>
                        c.legacyId.toLowerCase() === qLower ||
                        (c.phone ?? "").toLowerCase() === qLower ||
                        (c.nameZh ?? "").toLowerCase() === qLower ||
                        (c.nameEn ?? "").toLowerCase() === qLower,
                    );
                    if (localHit) {
                      setSelectedCustomer(localHit);
                      setCustomerQuery(clean);
                      setStatusMessage(`會員：${localHit.nameZh || localHit.nameEn}`);
                      return;
                    }
                    void (async () => {
                      setCustomerQuery(clean);
                      setPickerLoading(true);
                      try {
                        const params = new URLSearchParams({
                          q: clean,
                          page: "1",
                          pageSize: "12",
                          searchField: memberSearchScope,
                          sortBy: memberSortBy,
                        });
                        const res = await fetch(`/api/customers?${params.toString()}`);
                        if (!res.ok) return;
                        const data = (await res.json()) as { customers: PosCustomer[]; total: number; page: number };
                        setCustomers(data.customers);
                        setCustomerTotal(data.total);
                        setCustomerPage(data.page);
                        const exact =
                          data.customers.find(
                            (c) =>
                              c.legacyId.toLowerCase() === qLower ||
                              (c.phone ?? "").toLowerCase() === qLower ||
                              (c.nameZh ?? "").toLowerCase() === qLower ||
                              (c.nameEn ?? "").toLowerCase() === qLower,
                          ) ?? (data.customers.length === 1 ? data.customers[0] : undefined);
                        if (exact) {
                          setSelectedCustomer(exact);
                          setStatusMessage(`會員：${exact.nameZh || exact.nameEn}`);
                        }
                      } catch {
                        // ignore offline
                      } finally {
                        setPickerLoading(false);
                      }
                    })();
                  }}
                  headerActions={
                    <>
                      <button
                        type="button"
                        title="新增會員"
                        onClick={() => setQuickMemberModal({ mode: "add" })}
                        className="border border-[#aca899] bg-[#f0f0f0] px-1.5 py-0.5 text-[11px] font-bold hover:bg-white"
                      >
                        +
                      </button>
                      <button
                        type="button"
                        title="修改會員"
                        disabled={!selectedCustomer && customers.length === 0}
                        onClick={() =>
                          setQuickMemberModal({
                            mode: "edit",
                            customer: selectedCustomer ?? customers[0] ?? null,
                          })
                        }
                        className="border border-[#aca899] bg-[#f0f0f0] px-1.5 py-0.5 text-[11px] hover:bg-white disabled:opacity-40"
                      >
                        ✏️
                      </button>
                      <button
                        type="button"
                        title="會員積分詳情"
                        disabled={!selectedCustomer && customers.length === 0}
                        onClick={() =>
                          setQuickMemberModal({
                            mode: "detail",
                            customer: selectedCustomer ?? customers[0] ?? null,
                          })
                        }
                        className="border border-[#aca899] bg-[#f0f0f0] px-1.5 py-0.5 text-[11px] hover:bg-white disabled:opacity-40"
                      >
                        🪪
                      </button>
                      <button
                        type="button"
                        title="切換會員排序"
                        onClick={() => {
                          const nextSort = memberSortBy === "newest_id" ? "points" : "newest_id";
                          setMemberSortBy(nextSort);
                          void runCustomerSearch(customerQuery, 1, memberSearchScope, nextSort);
                        }}
                        className="border border-[#aca899] bg-white px-1.5 py-0.5 text-[10px] hover:bg-[#e5e1d5]"
                      >
                        {memberSortBy === "newest_id" ? "排序:最新編號" : "排序:積分"}
                      </button>
                      <select
                        aria-label="會員搜尋範圍"
                        value={memberSearchScope}
                        onChange={(e) => {
                          const nextScope = e.target.value as "all" | "id" | "name" | "phone";
                          setMemberSearchScope(nextScope);
                          void runCustomerSearch(customerQuery, 1, nextScope, memberSortBy);
                        }}
                        className="border border-[#aca899] bg-white px-1 py-0.5 text-[10px]"
                      >
                        <option value="all">...▼</option>
                        <option value="id">號碼</option>
                        <option value="name">姓名</option>
                        <option value="phone">電話</option>
                      </select>
                    </>
                  }
                  columns={[
                    { header: "號碼", render: (customer) => customer.legacyId },
                    { header: "姓名", render: (customer) => customer.nameZh || customer.nameEn },
                    { header: "電話", render: (customer) => customer.phone || "-" },
                    { header: "積分", numeric: true, render: (customer) => customer.pointsBalance },
                  ]}
                  onQueryChange={(query) => void runCustomerSearch(query, 1)}
                  onPageChange={(page) => void runCustomerSearch(customerQuery, page)}
                  onSelect={(customer) => {
                    const deselect = selectedCustomer?.id === customer.id;
                    setSelectedCustomer(deselect ? null : customer);
                    setStatusMessage(
                      deselect ? "已取消會員" : `會員：${customer.nameZh || customer.nameEn}`,
                    );
                  }}
                />
              ) : null}

              {rightPanel === "staff" ? (
                <LegacyPicker
                  title="職員"
                  suggestKind="staff_login"
                  items={staffItems}
                  total={staffTotal}
                  page={staffPage}
                  pageSize={12}
                  query={staffQuery}
                  loading={pickerLoading}
                  selectedKey={selectedSalesperson?.id ?? session?.staffId}
                  getKey={(member) => member.id}
                  matchItem={(member, qLower) =>
                    String(member.legacyId ?? "").toLowerCase() === qLower ||
                    member.displayName.toLowerCase() === qLower
                  }
                  onCommitQuery={(rawQ) => {
                    const clean = rawQ.trim();
                    if (!clean) {
                      void runStaffSearch("", 1);
                      return;
                    }
                    const qLower = clean.toLowerCase();
                    const localHit = staffItems.find(
                      (m) =>
                        String(m.legacyId ?? "").toLowerCase() === qLower ||
                        m.displayName.toLowerCase() === qLower,
                    );
                    if (localHit) {
                      setSelectedSalesperson(localHit);
                      setStaffQuery(clean);
                      setStatusMessage(`銷售職員：${localHit.displayName} · L${localHit.roleLevel}`);
                      return;
                    }
                    void (async () => {
                      setStaffQuery(clean);
                      setPickerLoading(true);
                      try {
                        const res = await fetch(`/api/staff?q=${encodeURIComponent(clean)}&page=1&pageSize=12`);
                        if (!res.ok) return;
                        const data = (await res.json()) as { items: PosStaff[]; total: number; page: number };
                        setStaffItems(data.items);
                        setStaffTotal(data.total);
                        setStaffPage(data.page);
                        const exact =
                          data.items.find(
                            (m) =>
                              String(m.legacyId ?? "").toLowerCase() === qLower ||
                              m.displayName.toLowerCase() === qLower,
                          ) ?? (data.items.length === 1 ? data.items[0] : undefined);
                        if (exact) {
                          setSelectedSalesperson(exact);
                          setStatusMessage(`銷售職員：${exact.displayName} · L${exact.roleLevel}`);
                        }
                      } catch {
                        // ignore offline
                      } finally {
                        setPickerLoading(false);
                      }
                    })();
                  }}
                  columns={[
                    { header: "號碼", render: (member) => member.legacyId ?? member.id },
                    { header: "姓名", render: (member) => member.displayName },
                    { header: "電話", render: (member) => member.phone || "-" },
                    { header: "卡號", render: (member) => member.cardNo || "-" },
                    { header: "級別", numeric: true, render: (member) => `L${member.roleLevel}` },
                  ]}
                  onQueryChange={(query) => void runStaffSearch(query, 1)}
                  onPageChange={(page) => void runStaffSearch(staffQuery, page)}
                  onSelect={(member) => {
                    const deselect = selectedSalesperson?.id === member.id;
                    setSelectedSalesperson(deselect ? null : member);
                    setStatusMessage(
                      deselect
                        ? "已重設銷售職員為登入收銀員"
                        : `銷售職員：${member.displayName} · L${member.roleLevel}`,
                    );
                  }}
                />
              ) : null}

              {rightPanel === "promo" ? (
                <div className="p-2 text-[12px] text-black">
                  <div className="border-b border-[#aca899] bg-[#e8eef5] px-2 py-1 text-center font-bold">
                    優惠
                  </div>
                  <div className="mt-2 space-y-2">
                    <div className="space-y-0.5 text-[11px]">
                      <div>本單賺取積分：+{crm.earnedPoints} 分 ｜ 兌換：-{crm.redeemedPoints} 分</div>
                      <div>
                        會員：
                        <strong>
                          {selectedCustomer
                            ? `${selectedCustomer.nameZh || selectedCustomer.nameEn}（結餘 ${selectedCustomer.pointsBalance} 分）`
                            : "未選擇"}
                        </strong>
                      </div>
                    </div>

                    {/* Scope selector: Whole bill vs Multi-selected rows */}
                    <div className="border-t border-[#d4d0c8] pt-2">
                      <div className="mb-1 flex items-center justify-between gap-1 text-[11px]">
                        <span className="font-bold">套用範圍：</span>
                        <div className="flex gap-1">
                          <button
                            type="button"
                            onClick={() => setPromoScope("bill")}
                            className={`border px-2 py-0.5 ${
                              promoScope === "bill"
                                ? "border-[#0a246a] bg-[#316ac5] font-bold text-white"
                                : "border-[#aca899] bg-[#f0f0f0] text-black"
                            }`}
                          >
                            套用全單
                          </button>
                          <button
                            type="button"
                            disabled={selectedLineIds.length === 0}
                            onClick={() => setPromoScope("selected")}
                            className={`border px-2 py-0.5 disabled:opacity-40 ${
                              promoScope === "selected" && selectedLineIds.length > 0
                                ? "border-[#0a246a] bg-[#316ac5] font-bold text-white"
                                : "border-[#aca899] bg-[#f0f0f0] text-black"
                            }`}
                          >
                            只套用已選 ({selectedLineIds.length} 項)
                          </button>
                        </div>
                      </div>

                      {selectedLineIds.length > 0 ? (
                        <div className="mb-1.5 flex items-center gap-1 border border-[#7f9db9] bg-[#eef4ff] p-1 text-[11px]">
                          <select
                            aria-label="已選項目特別優惠類型"
                            value={selectedCustomOfferMode}
                            onChange={(e) => setSelectedCustomOfferMode(e.target.value as "PRICE" | "DISCOUNT")}
                            className="border border-[#7f9db9] bg-white px-1 py-0.5 text-[11px]"
                          >
                            <option value="PRICE">特價 HK$</option>
                            <option value="DISCOUNT">折扣 %</option>
                          </select>
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            placeholder={selectedCustomOfferMode === "PRICE" ? "特別單價" : "折扣%"}
                            value={selectedCustomOfferValue}
                            onChange={(e) => setSelectedCustomOfferValue(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                applyCustomSelectedOffer();
                              }
                            }}
                            className="w-20 border border-[#7f9db9] bg-white px-1.5 py-0.5 font-mono text-[11px]"
                          />
                          <button
                            type="button"
                            onClick={applyCustomSelectedOffer}
                            className="border border-[#0a246a] bg-[#fff8dc] px-2 py-0.5 font-bold hover:bg-[#fef08a]"
                          >
                            套用至已選
                          </button>
                        </div>
                      ) : null}

                      <div className="mb-1 flex items-center justify-between">
                        <span className="font-bold">快速折扣原因（DiscountReason）：</span>
                        <button
                          type="button"
                          onClick={() => setEditingPresets((v) => !v)}
                          className="border border-[#7f9db9] bg-white px-1.5 py-0.5 text-[10px] text-[#0a246a] hover:bg-[#eef4ff]"
                        >
                          {editingPresets ? "收起編輯" : "+ 新增/修改快速優惠"}
                        </button>
                      </div>

                      <div className="grid grid-cols-2 gap-1">
                        {discountPresets.map((preset) => (
                          <div key={preset.id} className="flex items-stretch gap-0.5">
                            <button
                              type="button"
                              onClick={() => applyPresetDiscount(preset.label, preset.rate)}
                              className="flex-1 border border-[#aca899] bg-[#f0f0f0] px-2 py-1 text-left text-[11px] text-black hover:bg-[#e5e1d5]"
                            >
                              {preset.label}
                            </button>
                            {editingPresets ? (
                              <button
                                type="button"
                                title="刪除此快速優惠"
                                disabled={specialPriceBusy}
                                onClick={() => {
                                  const next = discountPresets.filter((p) => p.id !== preset.id);
                                  if (next.length > 0) void persistDiscountPresets(next);
                                }}
                                className="border border-[#991b1b] bg-[#fee2e2] px-1.5 text-[10px] font-bold text-[#991b1b]"
                              >
                                ×
                              </button>
                            ) : null}
                          </div>
                        ))}
                        <button
                          type="button"
                          onClick={() => applyPresetDiscount("清除折扣 (0%)", 0)}
                          className="border border-[#aca899] bg-[#f0f0f0] px-2 py-1 text-left text-[11px] text-black hover:bg-[#e5e1d5]"
                        >
                          清除折扣 (0%)
                        </button>
                      </div>

                      {editingPresets ? (
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            if (specialPriceBusy) return;
                            const pct = Number(newPresetPct);
                            const lbl = newPresetLabel.trim();
                            if (!lbl || !Number.isFinite(pct) || pct < 0 || pct > 100) return;
                            const next = [
                              ...discountPresets,
                              { id: `custom_${Date.now()}`, label: lbl, rate: Number((pct / 100).toFixed(4)) },
                            ];
                            void persistDiscountPresets(next).then((ok) => {
                              if (ok) {
                                setNewPresetLabel("");
                                setNewPresetPct("");
                              }
                            });
                          }}
                          className="mt-1.5 flex items-center gap-1 border border-[#aca899] bg-[#f9f9f6] p-1.5 text-[11px]"
                        >
                          <input
                            type="text"
                            placeholder="名稱如：特定VIP 88折"
                            value={newPresetLabel}
                            onChange={(e) => setNewPresetLabel(e.target.value)}
                            className="min-w-0 flex-1 border border-[#7f9db9] bg-white px-1.5 py-0.5"
                          />
                          <input
                            type="number"
                            min="0"
                            max="100"
                            step="0.5"
                            placeholder="折%"
                            value={newPresetPct}
                            onChange={(e) => setNewPresetPct(e.target.value)}
                            className="w-14 border border-[#7f9db9] bg-white px-1.5 py-0.5 font-mono"
                          />
                          <button
                            type="submit"
                            disabled={specialPriceBusy}
                            className="border border-[#0a246a] bg-[#316ac5] px-2 py-0.5 font-bold text-white"
                          >
                            新增
                          </button>
                        </form>
                      ) : null}
                    </div>

                    {/* Customer-specific special product pricing */}
                    <div className="border-t border-[#d4d0c8] pt-2">
                      <div className="mb-1 flex items-center justify-between">
                        <span className="font-bold text-[#0a246a]">客戶專屬特別價錢：</span>
                        {selectedCustomer ? (
                          <button
                            type="button"
                            onClick={() => {
                              setShowSpecialPriceForm((v) => !v);
                              if (!showSpecialPriceForm && selectedLine && !custSpecialSku) {
                                setCustSpecialSku(selectedLine.item.sku);
                              }
                            }}
                            className="border border-[#0a246a] bg-[#fff8dc] px-1.5 py-0.5 text-[10px] font-bold text-[#0a246a] hover:bg-[#fef08a]"
                          >
                            {showSpecialPriceForm ? "取消" : "+ 新增/修改客戶特價"}
                          </button>
                        ) : null}
                      </div>

                      {!selectedCustomer ? (
                        <div className="text-[11px] text-[#666]">
                          請先於「會員」面板選擇客戶，即可設定該客專屬貨品特價或折扣（結帳時自動套用）。
                        </div>
                      ) : (
                        <>
                          {showSpecialPriceForm ? (
                            <form
                              onSubmit={(e) => {
                                e.preventDefault();
                                if (!specialPriceBusy) void saveCustomerSpecialPriceRule();
                              }}
                              className="mb-2 space-y-1 border border-[#7f9db9] bg-[#f8fafc] p-1.5 text-[11px]"
                            >
                              <div className="flex gap-1">
                                <input
                                  type="text"
                                  name="custSpecialSku"
                                  placeholder="貨碼 SKU (如 HCSPN003)"
                                  value={custSpecialSku}
                                  onChange={(e) => setCustSpecialSku(e.target.value)}
                                  className="min-w-0 flex-1 border border-[#7f9db9] bg-white px-1.5 py-0.5 font-mono"
                                />
                                {selectedLine ? (
                                  <button
                                    type="button"
                                    onClick={() => setCustSpecialSku(selectedLine.item.sku)}
                                    className="border border-[#7f9db9] bg-white px-1.5 py-0.5 text-[10px]"
                                  >
                                    帶入所選貨品
                                  </button>
                                ) : null}
                              </div>
                              <div className="flex gap-1">
                                <select
                                  name="custSpecialMode"
                                  aria-label="客戶特價類型"
                                  value={custSpecialMode}
                                  onChange={(e) => setCustSpecialMode(e.target.value as "PRICE" | "DISCOUNT")}
                                  className="border border-[#7f9db9] bg-white px-1.5 py-0.5"
                                >
                                  <option value="PRICE">特別單價 (HK$)</option>
                                  <option value="DISCOUNT">特別折扣 (%)</option>
                                </select>
                                <input
                                  type="number"
                                  name="custSpecialValue"
                                  min="0"
                                  step="0.01"
                                  placeholder={custSpecialMode === "PRICE" ? "金額 HK$" : "折扣%"}
                                  value={custSpecialValue}
                                  onChange={(e) => setCustSpecialValue(e.target.value)}
                                  className="w-24 border border-[#7f9db9] bg-white px-1.5 py-0.5 font-mono"
                                />
                              </div>
                              <div className="flex gap-1">
                                <input
                                  type="text"
                                  name="custSpecialRemarks"
                                  placeholder="備註 (可留空)"
                                  value={custSpecialRemarks}
                                  onChange={(e) => setCustSpecialRemarks(e.target.value)}
                                  className="min-w-0 flex-1 border border-[#7f9db9] bg-white px-1.5 py-0.5"
                                />
                                <button
                                  type="submit"
                                  disabled={specialPriceBusy}
                                  className="border border-[#0a246a] bg-[#316ac5] px-2.5 py-0.5 font-bold text-white"
                                >
                                  儲存客戶特價
                                </button>
                              </div>
                            </form>
                          ) : null}

                          {customerSpecialPrices.length === 0 ? (
                            <div className="text-[11px] text-[#666]">此會員暫未設定專屬貨品特價</div>
                          ) : (
                            <div className="max-h-32 space-y-1 overflow-auto">
                              {customerSpecialPrices.map((sp) => (
                                <div
                                  key={sp.id}
                                  className="flex items-center justify-between gap-1 border border-[#d4d0c8] bg-[#fffef5] px-1.5 py-1 text-[11px]"
                                >
                                  <div className="min-w-0 flex-1 truncate">
                                    <span className="font-mono font-bold text-[#0a246a]">{sp.sku}</span>{" "}
                                    <span>{sp.productNameZh || sp.productNameEn}</span>
                                    <div className="font-mono text-[10px] text-[#92400e]">
                                      {sp.pricingMode === "PRICE" && sp.specialPriceHkd !== null
                                        ? `特價 ${formatHkd(sp.specialPriceHkd)}（原價 ${formatHkd(sp.regularPriceHkd)}）`
                                        : `特別折扣 ${((sp.discountRate ?? 0) * 100).toFixed(1)}%`}
                                      {sp.remarks ? ` · ${sp.remarks}` : ""}
                                    </div>
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setCustSpecialSku(sp.sku);
                                      setCustSpecialMode(sp.pricingMode);
                                      setCustSpecialValue(
                                        sp.pricingMode === "PRICE"
                                          ? String(sp.specialPriceHkd ?? "")
                                          : String(Number(((sp.discountRate ?? 0) * 100).toFixed(2))),
                                      );
                                      setCustSpecialRemarks(sp.remarks);
                                      setShowSpecialPriceForm(true);
                                    }}
                                    className="border border-[#7f9db9] bg-white px-1.5 py-0.5 text-[10px]"
                                  >
                                    改
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void removeCustomerSpecialPriceRule(sp.id)}
                                    className="border border-[#991b1b] bg-[#fee2e2] px-1.5 py-0.5 text-[10px] text-[#991b1b]"
                                  >
                                    刪
                                  </button>
                                </div>
                              ))}
                            </div>
                          )}
                        </>
                      )}
                    </div>

                    {/* Coupon Redemption (eRunMaint frmCoupon) */}
                    <div className="mt-2 border-t border-[#d4d0c8] pt-2">
                      <div className="mb-1 font-bold text-[#0a246a]">優惠券兌換 (Coupon)：</div>
                      {appliedCoupon ? (
                        <div className="flex items-center justify-between gap-2 border border-emerald-400 bg-emerald-50 px-2 py-1 text-[11px]">
                          <span className="font-mono font-bold text-emerald-900">
                            {appliedCoupon.code} (-{formatHkd(appliedCouponDiscountHkd)})
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              setAppliedCoupon(null);
                              setStatusMessage("已移除優惠券");
                            }}
                            className="border border-rose-400 bg-white px-1.5 py-0.5 text-[10px] text-rose-700 hover:bg-rose-50"
                          >
                            移除
                          </button>
                        </div>
                      ) : (
                        <div className="flex items-center gap-1">
                          <input
                            type="text"
                            name="posCouponCode"
                            value={couponInput}
                            onChange={(e) => setCouponInput(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                                e.preventDefault();
                                if (couponBusy) return;
                                if (cart.length === 0) {
                                  setStatusMessage("請先加入貨品再套用優惠券");
                                  return;
                                }
                                void tryApplyCouponCode(couponInput);
                              }
                            }}
                            placeholder="輸入或掃描券碼 (e.g. HARP-00001-XXXX)"
                            className="min-w-0 flex-1 border border-[#7f9db9] bg-white px-1.5 py-0.5 font-mono text-[11px]"
                          />
                          <button
                            type="button"
                            disabled={couponBusy || cart.length === 0}
                            onClick={() => void tryApplyCouponCode(couponInput)}
                            className="border border-[#0a246a] bg-[#dbeafe] px-2 py-0.5 text-[11px] font-bold text-[#0a246a] hover:bg-white disabled:opacity-40"
                          >
                            套用優惠券
                          </button>
                        </div>
                      )}
                    </div>

                    {promoResult.applied.length > 0 ? (
                      <div className="mt-2 border-t border-[#d4d0c8] pt-1">
                        <div className="font-bold">已套用推廣優惠：</div>
                        {promoResult.applied.map((a) => (
                          <div key={a.ruleId} className="flex justify-between text-[#0a7a2f]">
                            <span>
                              {a.name} ({a.code})
                            </span>
                            <span>-{formatHkd(a.discountHkd)}</span>
                          </div>
                        ))}
                      </div>
                    ) : null}
                    {cart.length === 0 ? <div className="text-[#808080]">（空單暫無優惠）</div> : null}
                  </div>
                </div>
              ) : null}

              {rightPanel === "image" ? (
                <div className="flex h-full flex-col bg-white">
                  <div className="border-b border-[#aca899] bg-[#e8eef5] px-2 py-1 text-center text-[12px] font-bold text-black">
                    影像
                  </div>
                  <div className="flex flex-1 items-center justify-center p-4">
                    <HarpCentreLogo />
                  </div>
                </div>
              ) : null}

              {rightPanel === "info" ? (
                <div className="p-2 text-[12px] text-black">
                  <div className="border-b border-[#aca899] bg-[#e8eef5] px-2 py-1 text-center font-bold">
                    資訊
                  </div>
                  <div className="mt-2 space-y-1">
                    <div>
                      分店：{storeContext?.shopNameEn ?? "Central"}({storeContext?.legacySn ?? 1})
                    </div>
                    <div>終端機：{storeContext?.legacyMn ?? 1}</div>
                    <div>收銀員：{session?.displayName ?? "未登入"}</div>
                    <div>版本：HK Harp Centre POS v2</div>
                    <div>資料庫：MySQL 8.4（連線正常）</div>
                    <div>
                      硬體：八達通 {terminalFlags.octopusEnabled ? "啟用" : "停用"} · PAX EDC {terminalFlags.integratedPaxEdcEnabled ? "連線" : "獨立終端"}
                    </div>
                    <div>
                      湊整：L{runtimePosParams.roundLevel} ({runtimePosParams.billItemRound}/{runtimePosParams.billTotalRound}) · 改價上限 {formatHkd(runtimePosParams.maxChgPriceAmt)}
                    </div>
                  </div>
                  <div className="mt-3 flex flex-wrap gap-1 border-t border-[#d4d0c8] pt-2">
                    <button
                      type="button"
                      onClick={() => router.push("/invoices")}
                      className="border border-[#aca899] bg-[#f0f0f0] px-2 py-1 text-[11px] hover:bg-[#e5e1d5]"
                    >
                      發票及應收帳
                    </button>
                    <button
                      type="button"
                      onClick={() => router.push("/backoffice/products")}
                      className="border border-[#aca899] bg-[#f0f0f0] px-2 py-1 text-[11px] hover:bg-[#e5e1d5]"
                    >
                      後台維護
                    </button>
                    <button
                      type="button"
                      onClick={() => router.push("/backoffice/work")}
                      className="border border-[#aca899] bg-[#f0f0f0] px-2 py-1 text-[11px] hover:bg-[#e5e1d5]"
                    >
                      BOS 工作
                    </button>
                    <button
                      type="button"
                      onClick={() => router.push("/backoffice/staff")}
                      className="border border-[#aca899] bg-[#f0f0f0] px-2 py-1 text-[11px] hover:bg-[#e5e1d5]"
                    >
                      職員管理
                    </button>
                  </div>
                </div>
              ) : null}
            </div>

          {/* octopus / card / deposit sub-panels sit above keypad when active */}
          {tenderMode && selectedTender === "OCTOPUS" ? (
            <div className="border-t border-[#aca899] bg-[#fff4e5] p-2 text-[12px] text-black">
              <div className="font-bold">八達通付款（{bridgeUrl}）</div>
              <div className="mt-0.5 text-[11px] text-[#555]">
                如使用獨立八達通機，可直接按「完成」入帳；如有連接讀卡器，可按「拍卡收費」。
              </div>
              <div className="mt-1">
                十仙規則：{" "}
                {octopusValidation.ok ? (
                  <span className="text-[#0a7a2f]">有效（{octopusValidation.amountCents}¢）</span>
                ) : (
                  <span className="text-[#c00000]">{octopusValidation.reason}</span>
                )}
              </div>
              <div className="mt-1 flex items-center gap-1">
                <AutoSuggestInput
                  theme="legacy"
                  name="octopusCardId"
                  autoComplete="on"
                  suggestions={["88419204", "88001234", "91234567"]}
                  historyKey="pos_octo_card"
                  value={octopusCardIdInput}
                  onChange={(e) => setOctopusCardIdInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      void callOctopusBridge("APPROVE");
                    }
                  }}
                  className="w-28 border border-[#aca899] bg-white px-1 py-0.5 font-mono"
                />
                <button
                  type="button"
                  onClick={() => void callOctopusBridge("APPROVE")}
                  className="border border-[#aca899] bg-[#f0f0f0] px-2 py-0.5 hover:bg-[#e5e1d5]"
                >
                  拍卡收費
                </button>
                <button
                  type="button"
                  onClick={() => void callOctopusBridge("INCOMPLETE_100022")}
                  className="border border-[#aca899] bg-[#f0f0f0] px-2 py-0.5 hover:bg-[#e5e1d5]"
                >
                  測試 100022
                </button>
              </div>
              {octopusLockCardId ? (
                <div className="mt-1 bg-[#ffd7d7] p-1 font-bold text-[#c00000]">
                  +++請勿取消交易+++ 已鎖定卡 {octopusLockCardId}，請重拍同一張卡。
                </div>
              ) : null}
              {octopusApprovedInfo ? (
                <div className="mt-1 bg-[#d7ffd7] p-1 text-[#0a7a2f]">
                  已批准：卡 {octopusApprovedInfo.cardId}，餘額 {formatHkd(octopusApprovedInfo.remainingHkd)}
                </div>
              ) : null}
            </div>
          ) : null}

          {tenderMode && (["VISA", "MASTERCARD", "UNIONPAY", "AMEX", "ALIPAY", "WECHAT_PAY"] as TenderChoice[]).includes(selectedTender) ? (
            <div className="border-t border-[#aca899] bg-[#eef4ff] p-2 text-[12px] text-black">
              <div className="flex items-center justify-between font-bold">
                <span>信用卡 / 電子錢包（{terminalFlags.integratedPaxEdcEnabled ? "PAX 連線模式" : "獨立終端機"}）</span>
              </div>
              <div className="mt-1 flex items-center gap-2">
                <label>
                  批核碼
                  <AutoSuggestInput
                    theme="legacy"
                    name="approvalCode"
                    autoComplete="on"
                    suggestKind="payment_ref"
                    historyKey="pos_approval_code"
                    value={approvalCode}
                    maxLength={16}
                    onChange={(e) => setApprovalCode(e.target.value.slice(0, 16))}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.nativeEvent.isComposing && cart.length > 0 && !submitting) {
                        e.preventDefault();
                        void submitBill("completed");
                      }
                    }}
                    className="ml-1 w-24 border border-[#aca899] bg-white px-1 py-0.5 font-mono"
                  />
                </label>
                <label>
                  卡號尾四位
                  <AutoSuggestInput
                    theme="legacy"
                    name="cardLast4"
                    autoComplete="cc-number"
                    historyKey="pos_card_last4"
                    value={cardLast4}
                    maxLength={4}
                    onChange={(e) => setCardLast4(e.target.value.replace(/\D/g, ""))}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.nativeEvent.isComposing && cart.length > 0 && !submitting) {
                        e.preventDefault();
                        void submitBill("completed");
                      }
                    }}
                    className="ml-1 w-16 border border-[#aca899] bg-white px-1 py-0.5 font-mono"
                  />
                </label>
              </div>
            </div>
          ) : null}

          {tenderMode && selectedTender === "UNPAID_INVOICE" ? (
            <div className="border-t border-[#aca899] bg-[#fdf6e3] p-2 text-[12px] text-black">
              <div className="font-bold">付款一（開立發票，稍後銀行轉帳）</div>
              <div className="mt-1 flex items-center gap-2">
                <label>
                  訂金方式
                  <select
                    value={depositMode}
                    onChange={(e) => setDepositMode(e.target.value as "NONE" | TenderCode)}
                    className="ml-1 border border-[#aca899] bg-white px-1 py-0.5"
                  >
                    <option value="NONE">無訂金</option>
                    {visibleTenders
                      .filter((t) => t.key !== "UNPAID_INVOICE")
                      .map((t) => (
                        <option key={t.key} value={t.key}>
                          {t.zh}
                        </option>
                      ))}
                  </select>
                </label>
                <label>
                  訂金
                  <input
                    type="number"
                    disabled={depositMode === "NONE"}
                    value={depositAmount}
                    onChange={(e) => setDepositAmount(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && cart.length > 0 && !submitting) {
                        e.preventDefault();
                        void submitBill("completed");
                      }
                    }}
                    className="ml-1 w-24 border border-[#aca899] bg-white px-1 py-0.5 font-mono disabled:bg-[#e8e8e8]"
                  />
                </label>
              </div>
            </div>
          ) : null}

            {/* keypad (Screenshot 001 exact 6x4 matrix) */}
            <div className="border-t border-[#aca899] bg-[#f0f0f0] p-1">
              <div className="grid grid-cols-6 gap-1">
                {/* Row 1: 7 8 9 [Black LCD col-span-3] */}
                {["7", "8", "9"].map((k) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setEntryBuffer((prev) => (prev + k).slice(0, 16))}
                    className="border border-[#aca899] bg-white py-2 text-center font-mono text-[20px] leading-none text-black hover:bg-[#e5e1d5] active:bg-[#d4d0c8]"
                  >
                    {k}
                  </button>
                ))}
                <input
                  type="text"
                  inputMode="decimal"
                  aria-label="數字鍵盤輸入"
                  data-testid="keypad-lcd"
                  value={entryBuffer}
                  placeholder={pendingQty > 1 ? `x${pendingQty}` : ""}
                  onChange={(e) => {
                    const sanitized = e.target.value.replace(/[^0-9.-]/g, "").slice(0, 16);
                    setEntryBuffer(sanitized);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      if (!tenderMode && entryBuffer.trim()) {
                        void commitBarcode();
                      } else if (tenderMode && cart.length > 0 && !submitting) {
                        void submitBill("completed");
                      }
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      setEntryBuffer("");
                    }
                  }}
                  className="col-span-3 w-full border-2 border-[#404040] bg-black px-2 text-right font-mono text-[20px] text-[#7fff7f] placeholder:text-[#7fff7f]/70 focus:border-[#7fff7f] focus:outline-none"
                />

                {/* Row 2: 4 5 6 數量 條碼 項折 */}
                {["4", "5", "6"].map((k) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setEntryBuffer((prev) => (prev + k).slice(0, 16))}
                    className="border border-[#aca899] bg-white py-2 text-center font-mono text-[20px] leading-none text-black hover:bg-[#e5e1d5] active:bg-[#d4d0c8]"
                  >
                    {k}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={applyQuantity}
                  className="border border-[#aca899] bg-white py-1 text-[11px] leading-tight text-black hover:bg-[#e5e1d5]"
                >
                  <div className="font-mono text-[13px]">{entryBuffer || "1"}</div>數量
                </button>
                <button
                  type="button"
                  onClick={() => commitBarcode()}
                  className="flex flex-col items-center justify-center border border-[#aca899] bg-white py-1 text-[10px] leading-tight text-black hover:bg-[#e5e1d5]"
                  title="輸入條碼"
                >
                  <LegacyIcon name="barcode" className="h-3.5 w-6" />
                  <span>條碼</span>
                </button>
                <button
                  type="button"
                  onClick={cycleLineDiscount}
                  className="flex flex-col items-center justify-center border border-[#aca899] bg-white py-1 text-[11px] leading-tight text-black hover:bg-[#e5e1d5]"
                >
                  <LegacyIcon name="itemDisc" className="h-4 w-4" />
                  <span>項折</span>
                </button>

                {/* Row 3: 1 2 3 - 送貨 單折 */}
                {["1", "2", "3"].map((k) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setEntryBuffer((prev) => (prev + k).slice(0, 16))}
                    className="border border-[#aca899] bg-white py-2 text-center font-mono text-[20px] leading-none text-black hover:bg-[#e5e1d5] active:bg-[#d4d0c8]"
                  >
                    {k}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setEntryBuffer((prev) => (prev + "-").slice(0, 16))}
                  className="border border-[#aca899] bg-white py-2 text-center font-mono text-[20px] leading-none text-black hover:bg-[#e5e1d5] active:bg-[#d4d0c8]"
                  title="-"
                >
                  -
                </button>
                <button
                  type="button"
                  onClick={flagDelivery}
                  className="flex flex-col items-center justify-center border border-[#aca899] bg-white py-1 text-[11px] leading-tight text-black hover:bg-[#e5e1d5]"
                  style={isDelivery ? { background: "#fff3c4", fontWeight: 700 } : undefined}
                >
                  <LegacyIcon name="delivery" className="h-4 w-4" />
                  <span>送貨</span>
                </button>
                <button
                  type="button"
                  onClick={applyBillDiscount}
                  className="flex flex-col items-center justify-center border border-[#aca899] bg-white py-1 text-[11px] leading-tight text-black hover:bg-[#e5e1d5]"
                >
                  <LegacyIcon name="billDisc" className="h-4 w-4" />
                  <span>單折</span>
                </button>

                {/* Row 4: 0 00 . C _ _ */}
                {["0", "00", "."].map((k) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setEntryBuffer((prev) => (prev + k).slice(0, 16))}
                    className="border border-[#aca899] bg-white py-2 text-center font-mono text-[20px] leading-none text-black hover:bg-[#e5e1d5] active:bg-[#d4d0c8]"
                  >
                    {k}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setEntryBuffer("")}
                  className="border border-[#aca899] bg-white py-2 text-center font-mono text-[20px] leading-none text-black hover:bg-[#e5e1d5] active:bg-[#d4d0c8]"
                >
                  C
                </button>
                <button
                  type="button"
                  title="全單9折"
                  onClick={applyWholeBillTenPercentOff}
                  className="flex flex-col items-center justify-center border border-[#c99e00] bg-[#fff3c4] py-1 text-[11px] font-bold leading-tight text-[#7c2d12] hover:bg-[#ffe899] active:bg-[#fde047]"
                >
                  <span>全單9折</span>
                  <span className="text-[9px] font-normal">-10%</span>
                </button>
                <div className="border border-[#d4d0c8] bg-[#e6e4dc]" aria-hidden="true" />
              </div>
            </div>
          </div>

          {/* far-right side menu rail */}
          <div className="flex print:hidden">{renderSideMenu()}</div>
        </div>
      )}

      {/* status line */}
      {statusMessage ? (
        <div className="border-t border-[#d4d0c8] bg-[#ffffe1] px-2 py-0.5 text-[12px] text-black print:hidden">
          {statusMessage}
        </div>
      ) : null}

      {/* ── 6. VB6 message dialog ──────────────────────────────────────── */}
      {msg ? (
        <div
          className="absolute inset-0 z-10 flex items-start justify-center bg-black/10 pt-24"
          onKeyDown={(e) => {
            if (e.key === "Escape") e.preventDefault();
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`系統訊息 - ${msg.code}`}
            className="w-[480px] border border-[#808080] bg-[#f0f0f0] shadow-[4px_4px_8px_rgba(0,0,0,0.4)]"
          >
            <div className="border-b border-[#d4d0c8] px-2 py-0.5 text-[12px] font-bold text-black">系統訊息</div>
            <div className="flex items-start gap-3 p-3">
              <span className="text-[28px]">💬</span>
              <div className="min-h-16 flex-1 border border-[#aca899] bg-white p-2">
                <div className="text-[13px] font-bold text-[#2e7ec2]">系統訊息 - {msg.code}</div>
                <div className="mt-1 whitespace-pre-line text-[13px] font-bold text-[#c00000]">{msg.text}</div>
              </div>
            </div>
            <div className="flex justify-end gap-2 p-2">
              {completedInvoiceNo ? (
                <button
                  type="button"
                  onClick={() => router.push(`/invoices/${encodeURIComponent(completedInvoiceNo)}/print`)}
                  className="border border-[#aca899] bg-white px-4 py-1.5 text-[13px] text-black hover:bg-[#e5e1d5]"
                >
                  收據預覽
                </button>
              ) : null}
              <button
                type="button"
                autoFocus
                onClick={() => setMsg(null)}
                className="border border-[#aca899] bg-[#e1dfff] px-6 py-1.5 text-[13px] text-black hover:bg-[#d0ccff]"
              >
                離開
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* ── 7. 查單 & subscreen dialogs ──────────────────────────────── */}
      {showBillQuery ? (
        <BillQueryDialog onClose={() => setShowBillQuery(false)} onLoad={loadQueriedBill} />
      ) : null}

      {officeTxnType ? (
        <OfficeTxnPanel
          initialType={officeTxnType}
          products={products}
          menus={posMenus}
          staffLabel={session ? `${session.legacyId} ${session.displayName}` : "5002 Morris"}
          onSearch={runProductSearch}
          onClose={() => {
            setOfficeTxnType(null);
            void refreshAvailableHarps();
          }}
        />
      ) : null}
      {showHarpPanel ? (
        <HarpManagementPanel
          onClose={() => {
            setShowHarpPanel(false);
            void refreshAvailableHarps();
          }}
          onSelectHarpForCart={(harp) => {
            void handleAddHarpFromPanel(harp);
          }}
        />
      ) : null}
      {harpSnPrompt ? (
        <div
          className="absolute inset-0 z-40 flex items-center justify-center bg-black/25"
          role="dialog"
          aria-modal="true"
          aria-label="選擇豎琴序號"
          onKeyDown={(e) => {
            if (e.key === "Escape") e.preventDefault();
          }}
        >
          <div className="w-[480px] border-2 border-[#0a246a] bg-[#ece9d8] text-[12px] text-black shadow-2xl">
            <div className="bg-[#0a246a] px-3 py-1 font-bold text-white">
              選擇豎琴序號 (S/N) · {harpSnPrompt.item.sku}
            </div>
            <div className="space-y-2 p-3">
              <div className="font-bold">
                {harpSnPrompt.item.nameZh || harpSnPrompt.item.nameEn}
                {harpSnPrompt.item.colorName ? ` (${harpSnPrompt.item.colorName})` : ""}
              </div>
              <div className="text-[11px] text-[#444]">
                現時庫存有 {harpSnPrompt.candidates.length} 個可用琴身序號 (S/N)，請點選本次交收／銷售的一台：
              </div>
              <div className="max-h-56 space-y-1 overflow-auto border border-[#aca899] bg-white p-1.5">
                {harpSnPrompt.candidates.map((cand) => (
                  <button
                    key={cand.id}
                    type="button"
                    onClick={() => {
                      setCart((prev) =>
                        prev.map((c) =>
                          c.lineId === harpSnPrompt.lineId ? { ...c, serialNo: cand.serialNo } : c,
                        ),
                      );
                      setStatusMessage(`已選取 ${harpSnPrompt.item.sku} · S/N: ${cand.serialNo}`);
                      setHarpSnPrompt(null);
                    }}
                    className="flex w-full items-center justify-between gap-2 border border-[#d4d0c8] bg-[#fffef5] px-2.5 py-1.5 text-left hover:border-[#0a246a] hover:bg-[#dbeafe]"
                  >
                    <span className="font-mono font-bold text-[#c00000]">S/N: {cand.serialNo}</span>
                    <span className="text-[11px] text-[#333]">{cand.color || "-"}</span>
                    <span
                      className={`border px-1.5 py-0.5 text-[10px] font-bold ${
                        cand.inventoryStatus === "IN_STOCK"
                          ? "border-[#c00000] bg-white text-[#c00000]"
                          : "border-[#1155cc] bg-[#d9ead3] text-[#1155cc]"
                      }`}
                    >
                      {cand.inventoryStatus === "IN_STOCK" ? "現貨可售" : "已訂未到港"}
                    </span>
                    <span className="text-[10px] text-[#666]">
                      {cand.location || cand.poNo || "-"}
                    </span>
                  </button>
                ))}
              </div>
            </div>
            <div className="flex justify-end gap-2 border-t border-[#aca899] p-2">
              <button
                type="button"
                onClick={() => setHarpSnPrompt(null)}
                className="border border-[#7f9db9] bg-[#e1dfff] px-4 py-1 hover:bg-[#d0ccff]"
              >
                暫不指定 S/N
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {activeReport === "hourly" ? <HourlyReport onClose={() => setActiveReport(null)} /> : null}
      {activeReport === "items" ? <ItemReport onClose={() => setActiveReport(null)} /> : null}
      {activeReport === "history" ? <HistoryReport onClose={() => setActiveReport(null)} /> : null}
      {activeReport === "stats" ? <ManagerStatsReport onClose={() => setActiveReport(null)} /> : null}
      {activeReport === "center" ? (
        <LegacyReportCenter
          mode="modal"
          initialTab={centerTab}
          hideCostTab={
            (session?.roleLevel ?? 5) < runtimePosParams.authorityThresholds.vdaShowCost ||
            effectivePerms.VIEW_COST === false
          }
          onClose={() => setActiveReport(null)}
        />
      ) : null}
      {supportKind ? <SupportDialog kind={supportKind} shopId={storeContext?.legacySn ?? 1} terminalId={storeContext?.legacyMn ?? 1} onClose={() => setSupportKind(null)} /> : null}
      {quickMemberModal ? (
        <QuickMemberModal
          mode={quickMemberModal.mode}
          customer={quickMemberModal.customer}
          onClose={() => setQuickMemberModal(null)}
          onSaved={(saved) => {
            setSelectedCustomer({
              id: saved.id,
              legacyId: saved.legacyId,
              cardNo: saved.cardNo,
              nameZh: saved.nameZh,
              nameEn: saved.nameEn,
              phone: saved.phone,
              address: saved.address,
              pointsBalance: quickMemberModal.customer?.pointsBalance ?? 0,
              gradeDefaultDiscountRate: quickMemberModal.customer?.gradeDefaultDiscountRate ?? 0,
            });
            setQuickMemberModal(null);
            setStatusMessage(`會員：${saved.nameZh || saved.nameEn}`);
            void runCustomerSearch(customerQuery, customerPage);
          }}
        />
      ) : null}
      {showPassword ? (
        <ChangePasswordDialog
          staffLabel={session?.displayName ?? "收銀員"}
          onClose={() => setShowPassword(false)}
        />
      ) : null}
      {showPrinter ? (
        <PrinterSetupDialog
          onSaved={(savedCfg) => {
            setPrinterConfig(savedCfg);
            setPrinterOnOff(Boolean(savedCfg.onOff));
          }}
          onClose={() => setShowPrinter(false)}
        />
      ) : null}
      {showFxModal ? (
        <div
          className="absolute inset-0 z-40 flex items-center justify-center bg-black/20"
          role="dialog"
          aria-modal="true"
          aria-label="外幣匯率設定"
          onKeyDown={(e) => {
            if (e.key === "Escape") e.preventDefault();
          }}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void saveFxRates();
            }}
            className="w-[380px] border border-[#808080] bg-[#f0f0f0] p-4 shadow-xl text-[12px] text-black"
          >
            <div className="font-bold">上數落價 · 外幣匯率設定 (1 HKD 兌換率)</div>
            <div className="mt-1 text-[11px] text-[#555]">
              此匯率會即時套用至發票及收據列印之「RMB / USD」幣別換算（港幣 HKD 基準匯率：1.0000）。
            </div>
            <label className="mt-3 block">
              人民幣匯率 (1 HKD = ? RMB)
              <input
                name="fxRateRmb"
                type="number"
                min="0.0001"
                step="0.0001"
                value={fxRmbInput}
                onChange={(e) => setFxRmbInput(e.target.value)}
                className="mt-1 w-full border border-[#7f9db9] bg-white px-2 py-1 font-mono"
              />
            </label>
            <label className="mt-2 block">
              美金匯率 (1 HKD = ? USD)
              <input
                name="fxRateUsd"
                type="number"
                min="0.0001"
                step="0.0001"
                value={fxUsdInput}
                onChange={(e) => setFxUsdInput(e.target.value)}
                className="mt-1 w-full border border-[#7f9db9] bg-white px-2 py-1 font-mono"
              />
            </label>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="submit"
                className="border border-[#7f9db9] bg-[#f0f0f0] px-5 py-1 font-bold hover:bg-white"
              >
                儲存匯率
              </button>
              <button
                type="button"
                onClick={() => setShowFxModal(false)}
                className="border border-[#7f9db9] bg-[#e1dfff] px-5 py-1"
              >
                離開
              </button>
            </div>
          </form>
        </div>
      ) : null}
      {showFloatModal ? (
        <div
          className="absolute inset-0 z-40 flex items-center justify-center bg-black/20"
          role="dialog"
          aria-modal="true"
          aria-label="銀頭設定"
          onKeyDown={(e) => {
            if (e.key === "Escape") e.preventDefault();
          }}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void saveOpeningFloat();
            }}
            className="w-[360px] border border-[#808080] bg-[#f0f0f0] p-4 shadow-xl text-[12px] text-black"
          >
            <div className="font-bold">本更銀頭 (Cash Open)</div>
            {openingFloatInfo?.carriedForward && openingFloatInfo.anchorDate ? (
              <div className="mt-2 border border-[#7f9db9] bg-[#e8f0fe] px-2 py-1.5 text-[11px] leading-4 text-[#0a246a]">
                <div>
                  已自動承上日銀櫃結餘（自 {openingFloatInfo.anchorDate} 銀頭{" "}
                  <span className="font-mono font-bold">{formatHkd(openingFloatInfo.anchorAmountHkd)}</span>
                  {openingFloatInfo.carriedNetCashHkd !== 0
                    ? ` ${openingFloatInfo.carriedNetCashHkd >= 0 ? "+" : ""}${formatHkd(openingFloatInfo.carriedNetCashHkd)} 現金收支`
                    : ""}
                  {openingFloatInfo.carriedVarianceHkd !== 0
                    ? ` ${openingFloatInfo.carriedVarianceHkd >= 0 ? "+" : ""}${formatHkd(openingFloatInfo.carriedVarianceHkd)} 補差`
                    : ""}
                  {openingFloatInfo.carriedBankInCashHkd > 0
                    ? ` - ${formatHkd(openingFloatInfo.carriedBankInCashHkd)} 入銀行`
                    : ""}
                  ）。
                </div>
                <div className="mt-0.5 text-[#334155]">如需調整今日銀頭，可直接修改並按「儲存」。</div>
              </div>
            ) : openingFloatInfo?.anchorDate ? (
              <div className="mt-2 text-[11px] text-[#475569]">
                今日銀頭已設定；明日將自動承接此銀頭及今日現金淨額。
              </div>
            ) : null}
            <label className="mt-3 block">
              本更銀頭 (Cash Open) — HKD
              <input
                type="number"
                min="0"
                step="0.01"
                autoFocus
                value={floatInput}
                onChange={(e) => {
                  floatDirtyRef.current = true;
                  setFloatInput(e.target.value);
                }}
                className="mt-1 w-full border border-[#7f9db9] bg-white px-2 py-1 font-mono"
              />
            </label>
            <div className="mt-4 flex justify-end gap-2">
              <button type="submit" className="border border-[#7f9db9] bg-[#f0f0f0] px-5 py-1">儲存</button>
              <button type="button" onClick={() => setShowFloatModal(false)} className="border border-[#7f9db9] bg-[#e1dfff] px-5 py-1">離開</button>
            </div>
          </form>
        </div>
      ) : null}

      {/* fmholdbill: 擱置 / 取消功能 */}
      {showHoldDialog ? (
        <div
          className="absolute inset-0 z-40 flex items-center justify-center bg-black/20"
          role="dialog"
          aria-modal="true"
          aria-label="擱置 / 取消功能"
          onKeyDown={(e) => {
            if (e.key === "Escape") e.preventDefault();
          }}
        >
          <div className="w-[360px] border border-[#808080] bg-[#f0f0f0] shadow-xl text-[12px] text-black">
            <div className="border-b border-[#d4d0c8] px-3 py-1 font-bold">擱置 / 取消功能</div>
            <div className="p-4 text-[#333]">
              {depositTargetInvoice
                ? `目前正處於加訂模式（原單 ${depositTargetInvoice.invoiceNo}），請選擇要保留原單並離開，或繼續編輯：`
                : "請選擇要擱置（暫停單）或取消目前帳單："}
            </div>
            <div className="flex flex-col gap-2 px-4 pb-4">
              <button
                type="button"
                onClick={() => {
                  setShowHoldDialog(false);
                  void submitBill("held");
                }}
                className={panelBtn}
              >
                {depositTargetInvoice ? "保留原單並離開加訂" : "擱置本單"}
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowHoldDialog(false);
                  cancelCurrentBill();
                }}
                className={panelBtn}
              >
                {depositTargetInvoice ? "退出加訂模式（不影響原單）" : "取消本單"}
              </button>
              <button
                type="button"
                autoFocus
                onClick={() => setShowHoldDialog(false)}
                className="w-full border border-[#7f9db9] bg-[#e1dfff] px-2 py-1.5 text-left text-[12px] text-black hover:bg-[#d0ccff]"
              >
                離開
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* fmpaymethod2: 付款2 */}
      {showPayMethod2 ? (
        <div
          className="absolute inset-0 z-40 flex items-center justify-center bg-black/20"
          role="dialog"
          aria-modal="true"
          aria-label="付款2"
          onKeyDown={(e) => {
            if (e.key === "Escape") e.preventDefault();
          }}
        >
          <div className="w-[460px] border border-[#808080] bg-[#f0f0f0] shadow-xl text-[12px] text-black">
            <div className="border-b border-[#d4d0c8] px-3 py-1 font-bold">付款2 (Payment 2)</div>
            <div className="space-y-3 p-4">
              <div className="grid grid-cols-3 gap-2 border border-[#aca899] bg-white p-2 text-right font-mono">
                <div>
                  <div className="text-[11px] text-[#555]">銷售額</div>
                  <div className="font-bold">{formatHkd(netPayableHkd)}</div>
                </div>
                <div>
                  <div className="text-[11px] text-[#555]">付款 1 (已付)</div>
                  <div className="font-bold text-[#0a7a2f]">{formatHkd(splitPaidTotal)}</div>
                </div>
                <div>
                  <div className="text-[11px] text-[#555]">付款 2 (尚欠餘額)</div>
                  <div className="font-bold text-[#c00000]">{formatHkd(remainingDue)}</div>
                </div>
              </div>
              <div className="grid grid-cols-4 gap-1">
                {visibleTenders.filter((t) => t.key !== "UNPAID_INVOICE").map((t) => (
                  <button
                    key={t.key}
                    type="button"
                    onClick={() => setSelectedTender(t.key)}
                    className={`border px-2 py-1.5 text-[11px] ${
                      selectedTender === t.key
                        ? "border-[#316ac5] bg-[#316ac5] font-bold text-white"
                        : "border-[#aca899] bg-white text-black hover:bg-[#e5e1d5]"
                    }`}
                  >
                    {t.zh}
                  </button>
                ))}
              </div>
              <label className="block">
                請輸入第二付款資料 (HKD)
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  autoFocus
                  value={pay2Amount}
                  onChange={(e) => setPay2Amount(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && remainingDue > 0 && cart.length > 0) {
                      e.preventDefault();
                      (e.currentTarget.closest('[role="dialog"]')?.querySelector('[data-pay2-confirm="1"]') as HTMLButtonElement | null)?.click();
                    }
                  }}
                  className="mt-1 w-full border border-[#7f9db9] bg-white px-2 py-1 font-mono"
                />
              </label>
            </div>
            <div className="flex justify-end gap-2 border-t border-[#d4d0c8] p-2">
              <button
                type="button"
                data-pay2-confirm="1"
                disabled={remainingDue <= 0 || cart.length === 0}
                onClick={() => {
                  const rawAmt = Number(pay2Amount || remainingDue);
                  if (!Number.isFinite(rawAmt) || rawAmt <= 0) {
                    setStatusMessage("請輸入有效的落訂／第二付款金額");
                    return;
                  }
                  const depTender = (selectedTender === "UNPAID_INVOICE" ? "CASH" : selectedTender) as TenderCode;
                  if (depTender !== "CASH" && rawAmt > remainingDue + 0.001) {
                    setStatusMessage(`非現金付款不可超過尚欠餘額 ${formatHkd(remainingDue)}`);
                    return;
                  }
                  const appliedAmt = Math.min(Number(rawAmt.toFixed(2)), remainingDue);
                  if (depTender === "OCTOPUS") {
                    if (octopusLockCardId) {
                      showLegacyMsg("100", { cardId: octopusLockCardId });
                      return;
                    }
                    const octoCheck = validateOctopusAmountHkd(appliedAmt);
                    if (!octoCheck.ok) {
                      showMsg("102", octoCheck.reason);
                      return;
                    }
                  }
                  setAppliedSplits((prev) => [
                    ...prev,
                    {
                      id: `sp-${Date.now()}-${prev.length}`,
                      tenderCode: depTender,
                      amountHkd: appliedAmt,
                      approvalCode: approvalCode.trim() || undefined,
                      cardLast4: cardLast4.length === 4 ? cardLast4 : undefined,
                      octopusCardId: depTender === "OCTOPUS" ? octopusApprovedInfo?.cardId : undefined,
                      octopusDeviceId: depTender === "OCTOPUS" ? octopusApprovedInfo?.deviceId : undefined,
                      octopusRemainingHkd: depTender === "OCTOPUS" ? octopusApprovedInfo?.remainingHkd : undefined,
                      remarks: depTender === "OCTOPUS" && !octopusApprovedInfo ? "Standalone Octopus terminal" : undefined,
                    },
                  ]);
                  setShowPayMethod2(false);
                  if (!depositTargetInvoice && remainingDue - appliedAmt > 0.005) {
                    if (visibleTenders.some((t) => t.key === "UNPAID_INVOICE")) {
                      setSelectedTender("UNPAID_INVOICE");
                    }
                    setStatusMessage(
                      `已加入 ${depTender} ${formatHkd(appliedAmt)}（按「完成」可留尾數落訂，或揀選第二付款方式付清餘額）`,
                    );
                  } else {
                    setStatusMessage(`已加入付款二 ${depTender} ${formatHkd(appliedAmt)}`);
                  }
                }}
                className="border border-[#7f9db9] bg-[#f0f0f0] px-5 py-1 disabled:opacity-40"
              >
                完成
              </button>
              <button
                type="button"
                onClick={() => {
                  setAppliedSplits([]);
                  setShowPayMethod2(false);
                  if (depositTargetInvoice || (editingInvoiceNo && editingExistingPaidHkd > 0)) {
                    setShowDepositManagerNo(depositTargetInvoice?.invoiceNo ?? editingInvoiceNo!);
                  } else {
                    setStatusMessage("已取消付款 2");
                  }
                }}
                className="border border-[#7f9db9] bg-[#fff0f0] px-4 py-1 text-[#900]"
              >
                {depositTargetInvoice || (editingInvoiceNo && editingExistingPaidHkd > 0)
                  ? "取消付款2 / 改已付訂金"
                  : "取消付款2"}
              </button>
              <button
                type="button"
                onClick={() => setShowPayMethod2(false)}
                className="border border-[#7f9db9] bg-[#e1dfff] px-5 py-1"
              >
                離開
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Double-click line editor dialog: 修改項目 */}
      {editingLineState ? (
        <div
          className="absolute inset-0 z-40 flex items-center justify-center bg-black/20"
          role="dialog"
          aria-modal="true"
          aria-label="修改項目"
          onKeyDown={(e) => {
            if (e.key === "Escape") e.preventDefault();
          }}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              saveLineModalEdit();
            }}
            className="w-[460px] border border-[#808080] bg-[#f0f0f0] shadow-xl text-[12px] text-black"
          >
            <div className="border-b border-[#d4d0c8] px-3 py-1 font-bold">
              浮動價格輸入 / 修改項目 · {editingLineState.sku}
            </div>
            <div className="space-y-2.5 p-4">
              {(() => {
                const targetItem = cart.find((c) => c.lineId === editingLineState.lineId)?.item;
                const priceLocked = Boolean(targetItem?.isFixedPrice);
                const discLocked = Boolean(targetItem?.isFixedPrice || targetItem?.allowItemDiscount === false);
                const targetUbcLower = targetItem?.ubc?.trim().toLowerCase() ?? "";
                const matchingSns = availableHarps.filter(
                  (h) =>
                    h.sku.toLowerCase() === editingLineState.sku.toLowerCase() ||
                    (targetUbcLower !== "" &&
                      Boolean(h.ubc) &&
                      h.ubc.toLowerCase() === targetUbcLower),
                );
                return (
                  <>
                    <div className="font-bold">
                      {targetItem?.nameZh || targetItem?.nameEn}
                      {targetItem?.colorName ? (
                        <span className="ml-1.5 font-normal text-[#555]">({targetItem.colorName})</span>
                      ) : null}
                    </div>
                    <label className="grid grid-cols-[100px_1fr] items-center">
                      數量
                      <input
                        name="editQty"
                        type="number"
                        min="1"
                        step="1"
                        autoFocus={priceLocked}
                        value={editingLineState.qty}
                        onChange={(e) => setEditingLineState((s) => (s ? { ...s, qty: e.target.value } : s))}
                        className="border border-[#7f9db9] bg-white px-2 py-1 font-mono"
                      />
                    </label>
                    <label className="grid grid-cols-[100px_1fr] items-center">
                      售價 / 單價
                      <input
                        name="editPrice"
                        type="number"
                        min="0"
                        step="0.01"
                        autoFocus={!priceLocked}
                        disabled={priceLocked}
                        value={editingLineState.price}
                        onChange={(e) => setEditingLineState((s) => (s ? { ...s, price: e.target.value } : s))}
                        className="border border-[#7f9db9] bg-white px-2 py-1 font-mono disabled:bg-[#e8e8e8]"
                      />
                    </label>
                    <label className="grid grid-cols-[100px_1fr] items-center">
                      項折 (%)
                      <input
                        name="editDiscPct"
                        type="number"
                        min="0"
                        max="100"
                        step="0.5"
                        disabled={discLocked}
                        value={editingLineState.discPct}
                        onChange={(e) => setEditingLineState((s) => (s ? { ...s, discPct: e.target.value } : s))}
                        className="border border-[#7f9db9] bg-white px-2 py-1 font-mono disabled:bg-[#e8e8e8]"
                      />
                    </label>
                    <label className="grid grid-cols-[100px_1fr] items-start">
                      <span className="pt-1">序號 (S/N)</span>
                      <div>
                        <input
                          name="editSerialNo"
                          type="text"
                          maxLength={80}
                          placeholder="例如：琴身序號 S/N"
                          value={editingLineState.serialNo}
                          onChange={(e) => setEditingLineState((s) => (s ? { ...s, serialNo: e.target.value } : s))}
                          className="w-full border border-[#7f9db9] bg-white px-2 py-1 font-mono"
                        />
                        {matchingSns.length > 0 ? (
                          <div className="mt-1 flex flex-wrap gap-1">
                            {matchingSns.slice(0, 8).map((cand) => (
                              <button
                                key={cand.id}
                                type="button"
                                onClick={() =>
                                  setEditingLineState((s) => (s ? { ...s, serialNo: cand.serialNo } : s))
                                }
                                className="border border-[#c00000] bg-white px-1.5 py-0.5 font-mono text-[10px] text-[#c00000] hover:bg-[#fee2e2]"
                              >
                                {cand.serialNo}
                              </button>
                            ))}
                          </div>
                        ) : null}
                      </div>
                    </label>
                    <label className="grid grid-cols-[100px_1fr] items-start">
                      <span className="pt-1">備註</span>
                      <div className="space-y-1">
                        <textarea
                          name="editNotes"
                          rows={3}
                          maxLength={300}
                          placeholder="例如：租琴日期 Dec 2026、配件說明…"
                          value={editingLineState.notes}
                          onChange={(e) => setEditingLineState((s) => (s ? { ...s, notes: e.target.value } : s))}
                          className="w-full border border-[#7f9db9] bg-white px-2 py-1"
                        />
                        {targetItem ? (
                          <button
                            type="button"
                            onClick={() =>
                              setEditingLineState((s) => {
                                if (!s) return s;
                                const tag = `原價 ${formatHkd(targetItem.unitPriceHkd)}`;
                                return {
                                  ...s,
                                  notes: s.notes.includes(tag) ? s.notes : [s.notes.trim(), tag].filter(Boolean).join(" "),
                                };
                              })
                            }
                            className="border border-[#aca899] bg-[#e6e4dc] px-2 py-0.5 text-[11px] hover:bg-white"
                          >
                            備註顯示原價
                          </button>
                        ) : null}
                      </div>
                    </label>
                  </>
                );
              })()}
            </div>
            <div className="flex justify-end gap-2 border-t border-[#d4d0c8] p-2">
              <button type="submit" className="border border-[#7f9db9] bg-[#f0f0f0] px-5 py-1">
                確定
              </button>
              <button
                type="button"
                onClick={() => setEditingLineState(null)}
                className="border border-[#7f9db9] bg-[#e1dfff] px-5 py-1"
              >
                離開
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {/* ── 8. 關於軟件 dialog (Screen 038) ───────────────────────────────── */}
      {showAbout ? (
        <div
          className="absolute inset-0 z-10 flex items-start justify-center bg-black/10 pt-24"
          role="dialog"
          aria-modal="true"
          aria-label="關於軟件"
          onKeyDown={(e) => {
            if (e.key === "Escape") e.preventDefault();
          }}
        >
          <div className="w-[460px] border border-[#808080] bg-[#f0f0f0] text-black shadow-[4px_4px_8px_rgba(0,0,0,0.4)]">
            <div className="flex items-center justify-between border-b border-[#d4d0c8] bg-white px-2.5 py-1 text-[12px] font-bold text-black">
              <span>關於 HK Harp Centre POS v2</span>
              <button
                type="button"
                aria-label="關閉關於"
                onClick={() => setShowAbout(false)}
                className="px-1 text-[#666] hover:text-black"
              >
                ✕
              </button>
            </div>
            <div className="space-y-3 p-4 text-[12px]">
              <div className="flex items-start gap-4">
                <ERunAboutBadge />
                <div className="space-y-1">
                  <div className="text-[14px] font-bold">Hong Kong Harp Centre Ltd.</div>
                  <div className="font-bold">HK Harp Centre POS v2</div>
                  <div>Copyright(C) Hong Kong Harp Centre Ltd.</div>
                  <div className="pt-1 font-bold text-[#003399]">授權單位：Hong Kong Harp Centre Ltd.</div>
                </div>
              </div>
              <div>
                <div className="mb-1 font-bold text-[#333]">系統說明與責任免除</div>
                <textarea
                  readOnly
                  rows={4}
                  value={
                    "本系統為香港豎琴中心內部零售收銀、發票應收帳及後台庫存管理系統，按「現狀」提供予授權職員內部使用。"
                  }
                  className="w-full resize-none border border-[#7f9db9] bg-white p-2 text-[11px] leading-relaxed text-[#333]"
                />
              </div>
            </div>
            <div className="flex justify-end border-t border-[#d4d0c8] p-2">
              <button
                type="button"
                autoFocus
                className="border border-[#aca899] bg-[#e1dfff] px-7 py-1 text-[12px] text-black hover:bg-[#d0ccff]"
                onClick={() => setShowAbout(false)}
              >
                離開
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {showDepositManagerNo ? (
        <DepositPaymentDialog
          invoiceNo={showDepositManagerNo}
          onClose={() => setShowDepositManagerNo(null)}
          onUpdated={(next) => {
            if (depositTargetInvoice?.invoiceNo === next.bill.invoiceNo) {
              setDepositTargetInvoice({
                invoiceNo: next.bill.invoiceNo,
                netAmountHkd: next.bill.netAmountHkd,
                alreadyPaidHkd: next.bill.paidAmountHkd,
                balanceDueHkd: next.bill.balanceDueHkd,
              });
            }
            if (editingInvoiceNo === next.bill.invoiceNo) {
              setEditingExistingPaidHkd(next.bill.paidAmountHkd);
            }
          }}
        />
      ) : null}

      {showDeliverySetupModal ? (
        <DeliverySetupDialog
          initialInfo={{
            ...deliveryDraft,
            enabled: isDelivery,
          }}
          customerPhone={selectedCustomer?.phone}
          customerAddress={selectedCustomer?.address}
          onClose={() => setShowDeliverySetupModal(false)}
          onSaved={(next) => {
            setIsDelivery(next.enabled);
            setDeliveryDraft(next);
            setShowDeliverySetupModal(false);
            setStatusMessage(
              next.enabled
                ? `已設定送貨：${next.scheduledDate} ${next.recipientPhone}`.trim()
                : "已轉為自取",
            );
          }}
        />
      ) : null}

      {catalogModal ? (
        <CatalogManagementPanel
          initialTab={catalogModal.tab}
          initialProductSku={catalogModal.initialProductSku ?? null}
          initialCreateNew={catalogModal.initialCreateNew ?? false}
          initialMenuId={catalogModal.initialMenuId ?? null}
          initialFt={catalogModal.initialFt ?? null}
          onClose={() => setCatalogModal(null)}
          onCatalogChanged={refreshCatalogAndMenus}
        />
      ) : null}

      {posCatModalOpen ? (
        <div
          className="fixed inset-0 z-[75] flex items-center justify-center bg-black/35 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="新增 POS 右面按鈕分類"
        >
          <div className="w-[400px] border-2 border-[#0a246a] bg-[#ece9d8] text-[12px] text-black shadow-2xl">
            <div className="bg-[#0a246a] px-3 py-1 font-bold text-white">新增 POS 右面按鈕分類</div>
            <div className="space-y-2.5 p-3">
              <div className="flex gap-1">
                <button
                  type="button"
                  onClick={() => setPosCatModalMode("existing")}
                  className={`flex-1 border py-1 font-bold ${
                    posCatModalMode === "existing" ? "border-[#0a246a] bg-[#316ac5] text-white" : "border-[#aca899] bg-white"
                  }`}
                >
                  選現有主分類
                </button>
                <button
                  type="button"
                  onClick={() => setPosCatModalMode("new")}
                  className={`flex-1 border py-1 font-bold ${
                    posCatModalMode === "new" ? "border-[#0a246a] bg-[#316ac5] text-white" : "border-[#aca899] bg-white"
                  }`}
                >
                  建立新分類
                </button>
              </div>
              {posCatModalMode === "existing" ? (
                <select
                  aria-label="選擇要加入的主分類"
                  value={posCatExistingC1}
                  onChange={(e) => setPosCatExistingC1(e.target.value)}
                  className="w-full border border-[#7f9db9] bg-white px-2 py-1"
                >
                  <option value="">-- 請選擇主分類 --</option>
                  {allCategoriesMeta
                    .filter((c) => c.legacyC1 !== 92 && !posMenus.some((m) => m.code === `BBG_${c.legacyC1}`))
                    .map((c) => (
                      <option key={c.legacyC1} value={c.legacyC1}>
                        {c.legacyC1} · {c.nameZh}
                      </option>
                    ))}
                </select>
              ) : (
                <div className="space-y-1.5">
                  <input
                    name="newPosCatZh"
                    value={posCatNewZh}
                    onChange={(e) => setPosCatNewZh(e.target.value)}
                    placeholder="新分類名稱 (中文)*"
                    className="w-full border border-[#7f9db9] bg-white px-2 py-1"
                  />
                  <input
                    name="newPosCatEn"
                    value={posCatNewEn}
                    onChange={(e) => setPosCatNewEn(e.target.value)}
                    placeholder="英文名稱 (選填)"
                    className="w-full border border-[#7f9db9] bg-white px-2 py-1"
                  />
                </div>
              )}
              {posQuickNeedsPin ? (
                <input
                  type="password"
                  value={posQuickPin}
                  onChange={(e) => setPosQuickPin(e.target.value)}
                  placeholder="經理 PIN (L4+)"
                  className="w-full border border-[#b45309] bg-[#fffbeb] px-2 py-1 font-mono"
                />
              ) : null}
            </div>
            <div className="flex justify-end gap-2 border-t border-[#aca899] p-2">
              <button
                type="button"
                disabled={posQuickBusy}
                onClick={() => {
                  if (posCatModalMode === "existing") {
                    const cat = allCategoriesMeta.find((c) => String(c.legacyC1) === posCatExistingC1);
                    if (!cat) return;
                    void postPosQuickCategoryAction({
                      action: "upsert_pos_menu",
                      legacyC1: cat.legacyC1,
                      titleZh: cat.nameZh,
                      titleEn: cat.nameEn,
                    }).then((res) => {
                      if (res) {
                        if (res.id) setActiveMenuId(res.id);
                        setActiveFt(0);
                        setPosCatModalOpen(false);
                        setStatusMessage(`已新增 POS 右面按鈕分類：${cat.nameZh}`);
                      }
                    });
                  } else {
                    if (!posCatNewZh.trim()) return;
                    void postPosQuickCategoryAction({
                      action: "upsert_pos_menu",
                      createNewCategory: true,
                      titleZh: posCatNewZh.trim(),
                      titleEn: posCatNewEn.trim() || posCatNewZh.trim(),
                    }).then((res) => {
                      if (res) {
                        if (res.id) setActiveMenuId(res.id);
                        setActiveFt(0);
                        setPosCatModalOpen(false);
                        setStatusMessage(`已建立並加入 POS 按鈕分類：${posCatNewZh.trim()}`);
                      }
                    });
                  }
                }}
                className="border border-[#15803d] bg-[#dcfce7] px-4 py-1 font-bold text-[#166534] hover:bg-[#bbf7d0]"
              >
                確定加入
              </button>
              <button
                type="button"
                onClick={() => setPosCatModalOpen(false)}
                className="border border-[#7f9db9] bg-[#e1dfff] px-4 py-1"
              >
                取消
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {posTabModalOpen && activeQuickMenu ? (
        <div
          className="fixed inset-0 z-[75] flex items-center justify-center bg-black/35 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="新增副分類分頁"
        >
          <div className="w-[380px] border-2 border-[#0a246a] bg-[#ece9d8] text-[12px] text-black shadow-2xl">
            <div className="bg-[#0a246a] px-3 py-1 font-bold text-white">
              新增副分類分頁 · {activeQuickMenu.titleZh}
            </div>
            <div className="space-y-2 p-3">
              <input
                name="newPosTabZh"
                value={posTabNewZh}
                onChange={(e) => setPosTabNewZh(e.target.value)}
                placeholder="分頁名稱 (中文，如 6th / 特價)*"
                className="w-full border border-[#7f9db9] bg-white px-2 py-1"
              />
              <input
                name="newPosTabEn"
                value={posTabNewEn}
                onChange={(e) => setPosTabNewEn(e.target.value)}
                placeholder="英文名稱 (選填)"
                className="w-full border border-[#7f9db9] bg-white px-2 py-1"
              />
              {posQuickNeedsPin ? (
                <input
                  type="password"
                  value={posQuickPin}
                  onChange={(e) => setPosQuickPin(e.target.value)}
                  placeholder="經理 PIN (L4+)"
                  className="w-full border border-[#b45309] bg-[#fffbeb] px-2 py-1 font-mono"
                />
              ) : null}
            </div>
            <div className="flex justify-end gap-2 border-t border-[#aca899] p-2">
              <button
                type="button"
                disabled={posQuickBusy || !posTabNewZh.trim()}
                onClick={() => {
                  if (activeQuickMenu.legacyC1 === null || activeQuickMenu.legacyC1 === undefined) return;
                  void postPosQuickCategoryAction({
                    action: "upsert_subcategory",
                    legacyC1: activeQuickMenu.legacyC1,
                    nameZh: posTabNewZh.trim(),
                    nameEn: posTabNewEn.trim() || posTabNewZh.trim(),
                  }).then((res) => {
                    if (res) {
                      if (res.legacyC1s1 !== undefined) setActiveFt(res.legacyC1s1);
                      setPosTabModalOpen(false);
                      setStatusMessage(`已新增副分類分頁：${posTabNewZh.trim()}`);
                    }
                  });
                }}
                className="border border-[#15803d] bg-[#dcfce7] px-4 py-1 font-bold text-[#166534] hover:bg-[#bbf7d0]"
              >
                確定新增
              </button>
              <button
                type="button"
                onClick={() => setPosTabModalOpen(false)}
                className="border border-[#7f9db9] bg-[#e1dfff] px-4 py-1"
              >
                取消
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {posQuickSlotModal && activeQuickMenu ? (
        <div
          className="fixed inset-0 z-[75] flex items-center justify-center bg-black/35 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="新增或修改快捷貨品按鈕"
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!posQuickBusy) void handleSavePosQuickSlot();
            }}
            className="w-[480px] border-2 border-[#0a246a] bg-[#ece9d8] text-[12px] text-black shadow-2xl"
          >
            <div className="bg-[#0a246a] px-3 py-1 font-bold text-white">
              {activeQuickMenu.titleZh} · 快捷貨品按鈕 #{posQuickSlotModal.slot}
            </div>
            <div className="space-y-2.5 p-3">
              <div className="flex gap-1">
                <button
                  type="button"
                  onClick={() => setPosQuickSlotModal((s) => (s ? { ...s, mode: "existing" } : s))}
                  className={`flex-1 border py-1 font-bold ${
                    posQuickSlotModal.mode === "existing"
                      ? "border-[#0a246a] bg-[#316ac5] text-white"
                      : "border-[#aca899] bg-white"
                  }`}
                >
                  選擇現有貨品
                </button>
                <button
                  type="button"
                  onClick={() => setPosQuickSlotModal((s) => (s ? { ...s, mode: "new_product" } : s))}
                  className={`flex-1 border py-1 font-bold ${
                    posQuickSlotModal.mode === "new_product"
                      ? "border-[#15803d] bg-[#15803d] text-white"
                      : "border-[#aca899] bg-white"
                  }`}
                >
                  直接新增貨品並加入
                </button>
              </div>
              {posQuickSlotModal.mode === "existing" ? (
                <div className="space-y-1.5">
                  <input
                    value={posQuickSlotModal.existingQuery}
                    onChange={(e) =>
                      setPosQuickSlotModal((s) => (s ? { ...s, existingQuery: e.target.value } : s))
                    }
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                        const qLower = posQuickSlotModal.existingQuery.trim().toLowerCase();
                        const hit =
                          posQuickSlotSearchResults.find(
                            (p) => p.sku.toLowerCase() === qLower || (p.ubc ?? "").toLowerCase() === qLower,
                          ) ?? (posQuickSlotSearchResults.length === 1 ? posQuickSlotSearchResults[0] : undefined);
                        if (hit && posQuickSlotModal.selectedProduct?.sku !== hit.sku) {
                          e.preventDefault();
                          setPosQuickSlotModal((s) =>
                            s
                              ? {
                                  ...s,
                                  selectedProduct: hit,
                                  labelZh: s.labelZh || hit.shortName || hit.nameZh,
                                  labelEn: s.labelEn || hit.shortName || hit.nameEn,
                                }
                              : s,
                          );
                        }
                      }
                    }}
                    placeholder="搜尋 SKU / UBC / 貨名..."
                    className="w-full border border-[#7f9db9] bg-white px-2 py-1"
                  />
                  <div className="max-h-36 overflow-auto border border-[#aca899] bg-white">
                    {posQuickSlotSearchResults.length === 0 ? (
                      <div className="p-2 text-center text-[11px] text-[#666]">找不到符合貨品</div>
                    ) : null}
                    {posQuickSlotSearchResults.map((p) => (
                      <button
                        key={p.sku}
                        type="button"
                        onClick={() =>
                          setPosQuickSlotModal((s) =>
                            s
                              ? {
                                  ...s,
                                  selectedProduct: p,
                                  labelZh: s.labelZh || p.shortName || p.nameZh,
                                  labelEn: s.labelEn || p.shortName || p.nameEn,
                                }
                              : s,
                          )
                        }
                        className={`flex w-full items-center justify-between border-b border-[#eee] px-2 py-1 text-left ${
                          posQuickSlotModal.selectedProduct?.sku === p.sku
                            ? "bg-[#316ac5] text-white"
                            : "hover:bg-[#eef4ff]"
                        }`}
                      >
                        <span className="font-mono font-bold">{p.sku}</span>
                        <span className="mx-2 flex-1 truncate">{p.nameZh || p.nameEn}</span>
                        <span className="font-mono">{formatHkd(p.unitPriceHkd)}</span>
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-1.5">
                  <input
                    name="quickNewSku"
                    value={posQuickSlotModal.newSku}
                    onChange={(e) => setPosQuickSlotModal((s) => (s ? { ...s, newSku: e.target.value } : s))}
                    placeholder="新貨品編碼 (SKU)*"
                    className="border border-[#7f9db9] bg-white px-2 py-1 font-mono"
                  />
                  <input
                    name="quickNewUbc"
                    value={posQuickSlotModal.newUbc}
                    onChange={(e) => setPosQuickSlotModal((s) => (s ? { ...s, newUbc: e.target.value } : s))}
                    placeholder="廠方碼 (UBC)"
                    className="border border-[#7f9db9] bg-white px-2 py-1 font-mono"
                  />
                  <input
                    name="quickNewNameZh"
                    value={posQuickSlotModal.newNameZh}
                    onChange={(e) =>
                      setPosQuickSlotModal((s) =>
                        s ? { ...s, newNameZh: e.target.value, labelZh: s.labelZh || e.target.value } : s,
                      )
                    }
                    placeholder="貨品名稱 (中文)*"
                    className="border border-[#7f9db9] bg-white px-2 py-1"
                  />
                  <input
                    type="number"
                    step="0.01"
                    name="quickNewPrice"
                    value={posQuickSlotModal.newPrice}
                    onChange={(e) => setPosQuickSlotModal((s) => (s ? { ...s, newPrice: e.target.value } : s))}
                    placeholder="售價 (HKD)*"
                    className="border border-[#7f9db9] bg-white px-2 py-1 font-mono"
                  />
                </div>
              )}
              <div className="grid grid-cols-2 gap-1.5">
                <input
                  name="quickLabelZh"
                  value={posQuickSlotModal.labelZh}
                  onChange={(e) => setPosQuickSlotModal((s) => (s ? { ...s, labelZh: e.target.value } : s))}
                  placeholder="按鈕顯示名稱"
                  className="border border-[#7f9db9] bg-white px-2 py-1"
                />
                <select
                  aria-label="按鈕顏色"
                  value={posQuickSlotModal.colorHex}
                  onChange={(e) => setPosQuickSlotModal((s) => (s ? { ...s, colorHex: e.target.value } : s))}
                  className="border border-[#7f9db9] bg-white px-2 py-1"
                >
                  <option value="">預設灰</option>
                  <option value="#dbeafe">淺藍</option>
                  <option value="#dcfce7">淺綠</option>
                  <option value="#fef3c7">淺黃</option>
                  <option value="#fee2e2">淺紅</option>
                </select>
              </div>
              {posQuickNeedsPin ? (
                <input
                  type="password"
                  value={posQuickPin}
                  onChange={(e) => setPosQuickPin(e.target.value)}
                  placeholder="經理 PIN (L4+)"
                  className="w-full border border-[#b45309] bg-[#fffbeb] px-2 py-1 font-mono"
                />
              ) : null}
            </div>
            <div className="flex justify-end gap-2 border-t border-[#aca899] p-2">
              <button
                type="submit"
                disabled={posQuickBusy}
                className="border border-[#15803d] bg-[#dcfce7] px-4 py-1 font-bold text-[#166534] hover:bg-[#bbf7d0]"
              >
                儲存按鈕
              </button>
              <button
                type="button"
                onClick={() => setPosQuickSlotModal(null)}
                className="border border-[#7f9db9] bg-[#e1dfff] px-4 py-1"
              >
                取消
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {posConfirmAction ? (
        <div
          className="fixed inset-0 z-[85] flex items-center justify-center bg-black/35"
          role="dialog"
          aria-modal="true"
          aria-label={posConfirmAction.title}
        >
          <div className="w-[380px] border-2 border-[#0a246a] bg-[#ece9d8] text-xs text-black shadow-2xl">
            <div className="bg-[#0a246a] px-3 py-1 font-bold text-white">{posConfirmAction.title}</div>
            <div className="p-4 text-[13px]">{posConfirmAction.message}</div>
            <div className="flex justify-end gap-2 border-t border-[#aca899] p-2">
              <button
                type="button"
                onClick={() => {
                  const fn = posConfirmAction.onConfirm;
                  setPosConfirmAction(null);
                  void fn();
                }}
                className="border border-[#808080] bg-[#fee2e2] px-4 py-1 font-bold text-[#991b1b] hover:bg-[#fecaca]"
              >
                確定
              </button>
              <button
                type="button"
                autoFocus
                onClick={() => setPosConfirmAction(null)}
                className="border border-[#808080] bg-[#e1dfff] px-4 py-1 font-bold hover:bg-white"
              >
                取消
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {showExitConfirm ? (
        <div
          className="fixed inset-0 z-[90] flex items-center justify-center bg-black/30"
          role="dialog"
          aria-modal="true"
          aria-label="確定離開"
          onKeyDown={(e) => {
            if (e.key === "Escape") e.preventDefault();
          }}
        >
          <div className="w-[380px] border-2 border-[#0a246a] bg-[#ece9d8] text-xs text-black shadow-2xl">
            <div className="bg-[#0a246a] px-3 py-1 font-bold text-white">確定離開</div>
            <div className="p-4 text-[13px]">
              {cart.length > 0 || editingInvoiceNo || depositTargetInvoice
                ? "目前仍有未儲存的開單／修改資料，確定要離開並重設收銀台嗎？"
                : "確定要離開收銀介面嗎？"}
            </div>
            <div className="flex justify-end gap-2 border-t border-[#aca899] p-2">
              <button
                type="button"
                onClick={() => {
                  setShowExitConfirm(false);
                  void executeLogout();
                }}
                className="border border-[#808080] bg-[#ece9d8] px-4 py-1 font-bold text-[#c00000] hover:bg-white"
              >
                確定離開
              </button>
              <button
                type="button"
                autoFocus
                onClick={() => setShowExitConfirm(false)}
                className="border border-[#808080] bg-[#e1dfff] px-4 py-1 font-bold hover:bg-white"
              >
                取消
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
