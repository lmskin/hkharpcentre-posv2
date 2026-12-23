"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AutoSuggestInput, AutoSuggestTextarea } from "@/components/AutoSuggestInput";

type SettingsTab = "receipt" | "shops" | "permissions" | "lookups" | "pos_params" | "technical";

interface ErunPosParamsState {
  roundLevel?: 0 | 1 | 2;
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
  retentionDays: number;
  authorityThresholds: {
    showCost: number;
    cancelLine: number;
    issueInvoice: number;
    holdBill: number;
    vdaShowAmt: number;
    vdaShowCost: number;
  };
  discountReasons: Array<{ code: number; labelZh: string; labelEn: string; ratePct: number }>;
}

interface TechnicalInfoState {
  tableCount: number;
  systemTables: Array<{ tableName: string; estRows: number; sizeMb: number }>;
  transactionTables: Array<{ tableName: string; estRows: number; sizeMb: number }>;
  totalSizeMb: number;
  archiveRange: { minDate: string; maxDate: string; totalBills: number };
  recentLogs: Array<{ id: number; action: string; entityType: string; entityId: string; createdAtIso: string }>;
  backups: Array<{ name: string; sizeBytes: number; mtimeIso: string }>;
}

interface ShopItem {
  id: number;
  legacySn: number;
  code: string;
  nameZh: string;
  nameEn: string;
  active: boolean;
}

interface TerminalItem {
  id: number;
  shopId: number;
  legacyMn: number;
  name: string;
  octopusEnabled: boolean;
  integratedPaxEdcEnabled: boolean;
  active: boolean;
}

interface RoleItem {
  id: number;
  code: string;
  name: string;
  legacyAuthorityLevel: number;
}

interface PermDef {
  key: string;
  group: "feature" | "transaction";
  labelZh: string;
  labelEn: string;
}

interface UnitItem {
  id: number;
  legacyUn: number;
  nameZh: string;
  nameEn: string;
}

interface GradeItem {
  id: number;
  legacyCode: number;
  nameZh: string;
  nameEn: string;
  defaultDiscountRate: number;
}

interface PayMethodItem {
  id: number;
  legacyPm: number | null;
  code: string;
  mode: string;
  nameZh: string;
  nameEn: string;
  active: boolean;
}

interface CrmRuleItem {
  id: number;
  legacyRid: number;
  ruleName: string;
  descriptionEn: string;
  actionType: number;
  enabled: boolean;
  priority: number;
}

interface PresetsData {
  deliveryDistricts: string[];
  cancelReasons: string[];
  returnReasons: string[];
  disposalReasons: string[];
  adjustmentReasons: string[];
}

export default function SettingsBackOfficePage() {
  const [tab, setTab] = useState<SettingsTab>("receipt");

  // Tab 1: Bank Transfer + Shop Profile + Receipt Template
  const [payeeName, setPayeeName] = useState("");
  const [bankName, setBankName] = useState("");
  const [accountNumber, setAccountNumber] = useState("");
  const [fpsId, setFpsId] = useState("");
  const [paymentTermsNote, setPaymentTermsNote] = useState("");

  const [tplBankName, setTplBankName] = useState("Hang Seng Bank LTD");
  const [tplBankAddress, setTplBankAddress] = useState("Head Office. 83 Des Voeux RoadCentral. H.K.");
  const [tplSwiftCode, setTplSwiftCode] = useState("HASE HKHH");
  const [tplBankCode, setTplBankCode] = useState("024");
  const [tplBeneficiaryName, setTplBeneficiaryName] = useState("Hong Kong Harp Centre Ltd.");
  const [tplBeneficiaryAcct, setTplBeneficiaryAcct] = useState("395-417017-883");
  const [tplTel, setTplTel] = useState("25293039");
  const [tplWhatsapp, setTplWhatsapp] = useState("9438 9605");
  const [tplAddressLines, setTplAddressLines] = useState("2016,2/F\nUnited Center\n95 Queensway, Admiralty\nHong Kong");
  const [tplTermsLines, setTplTermsLines] = useState("In case of disputes, Hong Kong Harp Centre reserves the right to make the final decision.\nAll payment non-refundable\nFull payment must settled before delivery");
  const [tplWebsite, setTplWebsite] = useState("www.hkHarpCentre.com");
  const [tplEmail, setTplEmail] = useState("HongKongHarpCentre@gmail.com");

  const [shopDisplayName, setShopDisplayName] = useState("Hong Kong Harp Centre");
  const [shopPhone, setShopPhone] = useState("25293039");
  const [shopAddress, setShopAddress] = useState("2016, 2/F, United Center, 95 Queensway, Admiralty, Hong Kong");

  const [fxRmb, setFxRmb] = useState("0.92");
  const [fxUsd, setFxUsd] = useState("0.1285");
  const [fxMsg, setFxMsg] = useState("");

  const [gcEnabled, setGcEnabled] = useState(true);
  const [gcAccountEmail, setGcAccountEmail] = useState("hk.harpcentre@gmail.com");
  const [gcClientId, setGcClientId] = useState("");
  const [gcClientSecret, setGcClientSecret] = useState("");
  const [gcRefreshToken, setGcRefreshToken] = useState("");
  const [gcHasClientSecret, setGcHasClientSecret] = useState(false);
  const [gcHasRefreshToken, setGcHasRefreshToken] = useState(false);
  const [gcConnectedAtIso, setGcConnectedAtIso] = useState<string | null>(null);
  const [gcConfigured, setGcConfigured] = useState(false);
  const [gcMsg, setGcMsg] = useState("");
  const [gcTesting, setGcTesting] = useState(false);
  const [gcRedirectUri, setGcRedirectUri] = useState("http://localhost:3501/api/google-contacts/oauth/callback");

  const [loaded, setLoaded] = useState(false);
  const dirtyRef = useRef(false);
  const [msg, setMsg] = useState("");
  const [tplMsg, setTplMsg] = useState("");
  const [adminMsg, setAdminMsg] = useState("");
  const [adminErr, setAdminErr] = useState(false);

  // Tab 2: Shops & Terminals
  const [shops, setShops] = useState<ShopItem[]>([]);
  const [terminals, setTerminals] = useState<TerminalItem[]>([]);
  const [shopForm, setShopForm] = useState<{ id?: number; legacySn: string; code: string; nameZh: string; nameEn: string; active: boolean }>({
    legacySn: "",
    code: "",
    nameZh: "",
    nameEn: "",
    active: true,
  });
  const [termForm, setTermForm] = useState<{ id?: number; shopId: string; legacyMn: string; name: string; octopusEnabled: boolean; integratedPaxEdcEnabled: boolean; active: boolean }>({
    shopId: "",
    legacyMn: "",
    name: "",
    octopusEnabled: true,
    integratedPaxEdcEnabled: false,
    active: true,
  });

  // Tab 3: Permissions matrix
  const [permRoles, setPermRoles] = useState<RoleItem[]>([]);
  const [permCatalog, setPermCatalog] = useState<PermDef[]>([]);
  const [permMatrix, setPermMatrix] = useState<Record<number, Record<string, boolean>>>({});

  // Tab 4: Lookups & CRM Rules
  const [units, setUnits] = useState<UnitItem[]>([]);
  const [grades, setGrades] = useState<GradeItem[]>([]);
  const [payMethods, setPayMethods] = useState<PayMethodItem[]>([]);
  const [crmRules, setCrmRules] = useState<CrmRuleItem[]>([]);
  const [presets, setPresets] = useState<PresetsData>({
    deliveryDistricts: [],
    cancelReasons: [],
    returnReasons: [],
    disposalReasons: [],
    adjustmentReasons: [],
  });
  const [unitForm, setUnitForm] = useState<{ id?: number; nameZh: string; nameEn: string }>({ nameZh: "", nameEn: "" });
  const [gradeForm, setGradeForm] = useState<{ id?: number; nameZh: string; nameEn: string; defaultDiscountRate: string }>({
    nameZh: "",
    nameEn: "",
    defaultDiscountRate: "0",
  });
  const [pmForm, setPmForm] = useState<{ id?: number; code: string; mode: string; nameZh: string; nameEn: string; active: boolean }>({
    code: "",
    mode: "bank_transfer",
    nameZh: "",
    nameEn: "",
    active: true,
  });

  // Tab 5: eRunMaint POS Params (fmSetup)
  const [posParams, setPosParams] = useState<ErunPosParamsState | null>(null);
  const [discReasonsText, setDiscReasonsText] = useState("");
  // Tab 6: Technical & DB Maintenance
  const [techInfo, setTechInfo] = useState<TechnicalInfoState | null>(null);
  const [techBusy, setTechBusy] = useState(false);

  const flashAdmin = (text: string, isErr = false) => {
    setAdminMsg(text);
    setAdminErr(isErr);
  };

  useEffect(() => {
    let cancelled = false;
    fetch("/api/settings")
      .then((r) => r.json())
      .then((data: { settings?: Record<string, Record<string, unknown>> }) => {
        if (cancelled) return;
        const inst = (data.settings?.invoice_payment_instructions ?? {}) as Record<string, string>;
        if (!dirtyRef.current) {
          setPayeeName(inst.payeeName ?? "");
          setBankName(inst.bankName ?? "");
          setAccountNumber(inst.accountNumber ?? "");
          setFpsId(inst.fpsId ?? "");
          setPaymentTermsNote(inst.paymentTermsNote ?? "");
        }
        const rt = (data.settings?.receipt_template ?? {}) as Record<string, string>;
        if (rt.bankName) setTplBankName(rt.bankName);
        if (rt.bankAddress) setTplBankAddress(rt.bankAddress);
        if (rt.swiftCode) setTplSwiftCode(rt.swiftCode);
        if (rt.bankCode) setTplBankCode(rt.bankCode);
        if (rt.beneficiaryName) setTplBeneficiaryName(rt.beneficiaryName);
        if (rt.beneficiaryAcct) setTplBeneficiaryAcct(rt.beneficiaryAcct);
        if (rt.tel) setTplTel(rt.tel);
        if (rt.whatsapp) setTplWhatsapp(rt.whatsapp);
        if (rt.addressLines) setTplAddressLines(rt.addressLines);
        if (rt.termsLines) setTplTermsLines(rt.termsLines);
        if (rt.website) setTplWebsite(rt.website);
        if (rt.email) setTplEmail(rt.email);
        const sp = (data.settings?.shop_profile ?? {}) as Record<string, string>;
        if (sp.displayName) setShopDisplayName(sp.displayName);
        if (sp.phone) setShopPhone(sp.phone);
        if (sp.address) setShopAddress(sp.address);
        const fx = (data.settings?.fx_rates ?? {}) as Record<string, unknown>;
        const rmbNum = Number(fx.RMB);
        const usdNum = Number(fx.USD);
        if (Number.isFinite(rmbNum) && rmbNum > 0) setFxRmb(String(rmbNum));
        if (Number.isFinite(usdNum) && usdNum > 0) setFxUsd(String(usdNum));
        const gc = (data.settings?.google_contacts ?? {}) as Record<string, unknown>;
        if (typeof gc.enabled === "boolean") setGcEnabled(gc.enabled);
        if (typeof gc.accountEmail === "string" && gc.accountEmail) setGcAccountEmail(gc.accountEmail);
        if (typeof gc.clientId === "string") setGcClientId(gc.clientId);
        if (typeof gc.hasClientSecret === "boolean") setGcHasClientSecret(gc.hasClientSecret);
        if (typeof gc.hasRefreshToken === "boolean") setGcHasRefreshToken(gc.hasRefreshToken);
        if (typeof gc.connectedAtIso === "string") setGcConnectedAtIso(gc.connectedAtIso);
        if (typeof gc.configured === "boolean") setGcConfigured(gc.configured);
        setLoaded(true);
      })
      .catch(() => {
        if (!cancelled) setLoaded(true);
      });
    if (typeof window !== "undefined") {
      setGcRedirectUri(`${window.location.origin}/api/google-contacts/oauth/callback`);
      const sp = new URLSearchParams(window.location.search);
      const oauthResult = sp.get("google_oauth");
      if (oauthResult === "connected") {
        setGcMsg("已完成 Google OAuth 2 授權連結！新加會員將自動同步至 Google Contacts。");
        sp.delete("google_oauth");
        sp.delete("reason");
        const nextUrl = sp.toString() ? `${window.location.pathname}?${sp.toString()}` : window.location.pathname;
        window.history.replaceState({}, "", nextUrl);
      } else if (oauthResult === "error") {
        const reason = sp.get("reason") || "授權失敗";
        setGcMsg(`Google OAuth 2 授權失敗：${reason}`);
        sp.delete("google_oauth");
        sp.delete("reason");
        const nextUrl = sp.toString() ? `${window.location.pathname}?${sp.toString()}` : window.location.pathname;
        window.history.replaceState({}, "", nextUrl);
      }
    }
    return () => {
      cancelled = true;
    };
  }, []);

  const loadShops = useCallback(async () => {
    const res = await fetch("/api/bos-admin?section=shops");
    const data = (await res.json()) as { shops?: ShopItem[]; terminals?: TerminalItem[]; error?: string };
    if (!res.ok) return flashAdmin(data.error ?? "未能讀取分店設定", true);
    setShops(data.shops ?? []);
    setTerminals(data.terminals ?? []);
    setTermForm((f) => (f.shopId ? f : { ...f, shopId: String(data.shops?.[0]?.id ?? "") }));
  }, []);

  const loadPermissions = useCallback(async () => {
    const res = await fetch("/api/bos-admin?section=permissions");
    const data = (await res.json()) as {
      roles?: RoleItem[];
      catalog?: PermDef[];
      matrix?: Record<number, Record<string, boolean>>;
      error?: string;
    };
    if (!res.ok) return flashAdmin(data.error ?? "未能讀取權限矩陣", true);
    setPermRoles(data.roles ?? []);
    setPermCatalog(data.catalog ?? []);
    setPermMatrix(data.matrix ?? {});
  }, []);

  const loadLookups = useCallback(async () => {
    const res = await fetch("/api/bos-admin?section=lookups");
    const data = (await res.json()) as {
      units?: UnitItem[];
      customerGrades?: GradeItem[];
      payMethods?: PayMethodItem[];
      crmRules?: CrmRuleItem[];
      presets?: PresetsData;
      error?: string;
    };
    if (!res.ok) return flashAdmin(data.error ?? "未能讀取主檔設定", true);
    setUnits(data.units ?? []);
    setGrades(data.customerGrades ?? []);
    setPayMethods(data.payMethods ?? []);
    setCrmRules(data.crmRules ?? []);
    if (data.presets) setPresets(data.presets);
  }, []);

  const loadPosParams = useCallback(async () => {
    const res = await fetch("/api/erun-maint?section=config");
    const data = (await res.json()) as { posParams?: ErunPosParamsState; error?: string };
    if (!res.ok || !data.posParams) return flashAdmin(data.error ?? "未能讀取收銀機參數", true);
    setPosParams(data.posParams);
    setDiscReasonsText(
      data.posParams.discountReasons.map((r) => `${r.code}, ${r.labelZh}, ${r.ratePct}`).join("\n"),
    );
  }, []);

  const loadTechnical = useCallback(async () => {
    const res = await fetch("/api/erun-maint?section=technical");
    const data = (await res.json()) as TechnicalInfoState & { error?: string };
    if (!res.ok) return flashAdmin(data.error ?? "未能讀取資料庫維護資訊", true);
    setTechInfo(data);
  }, []);

  useEffect(() => {
    if (tab === "shops") void loadShops();
    if (tab === "permissions") void loadPermissions();
    if (tab === "lookups") void loadLookups();
    if (tab === "pos_params") void loadPosParams();
    if (tab === "technical") void loadTechnical();
  }, [tab, loadShops, loadPermissions, loadLookups, loadPosParams, loadTechnical]);

  async function saveBankInstructions(e: React.FormEvent) {
    e.preventDefault();
    setMsg("");
    const res = await fetch("/api/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        key: "invoice_payment_instructions",
        shopId: 0,
        value: { payeeName, bankName, accountNumber, fpsId, paymentTermsNote, updatedFromUi: true },
      }),
    });
    const data = (await res.json()) as { ok?: boolean; error?: string };
    if (!res.ok) {
      setMsg(data.error ?? "Save failed (requires Admin L5 login)");
      return;
    }
    setMsg("Saved printed invoice bank transfer instructions to MySQL 8.");
  }

  async function saveFxRates() {
    setFxMsg("");
    const rmb = Number(fxRmb);
    const usd = Number(fxUsd);
    if (!Number.isFinite(rmb) || rmb <= 0 || !Number.isFinite(usd) || usd <= 0) {
      setFxMsg("請輸入大於 0 的有效匯率 (RMB / USD)。");
      return;
    }
    const res = await fetch("/api/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        key: "fx_rates",
        shopId: 0,
        value: { HKD: 1, RMB: Number(rmb.toFixed(6)), USD: Number(usd.toFixed(6)) },
      }),
    });
    const data = (await res.json()) as { error?: string };
    if (!res.ok) {
      setFxMsg(data.error ?? "儲存外幣匯率失敗");
      return;
    }
    setFxMsg(`已儲存外幣匯率：1 HKD = ${Number(rmb.toFixed(6))} RMB / ${Number(usd.toFixed(6))} USD`);
  }

  async function saveReceiptTemplateAndProfile(e: React.FormEvent) {
    e.preventDefault();
    setTplMsg("");
    const [r1, r2, r3] = await Promise.all([
      fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          key: "receipt_template",
          shopId: 0,
          value: {
            bankName: tplBankName,
            bankAddress: tplBankAddress,
            swiftCode: tplSwiftCode,
            bankCode: tplBankCode,
            beneficiaryName: tplBeneficiaryName,
            beneficiaryAcct: tplBeneficiaryAcct,
            tel: tplTel,
            whatsapp: tplWhatsapp,
            addressLines: tplAddressLines,
            termsLines: tplTermsLines,
            website: tplWebsite,
            email: tplEmail,
          },
        }),
      }),
      fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          key: "shop_profile",
          shopId: 0,
          value: {
            displayName: shopDisplayName,
            phone: shopPhone,
            address: shopAddress,
          },
        }),
      }),
      fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          key: "invoice_payment_instructions",
          shopId: 0,
          value: { payeeName, bankName, accountNumber, fpsId, paymentTermsNote, updatedFromUi: false },
        }),
      }),
    ]);
    if (!r1.ok || !r2.ok || !r3.ok) {
      setTplMsg("儲存收據範本 / 店舖資料失敗 (需要 L5 Admin)");
      return;
    }
    setTplMsg("已儲存收據 / 發票列印範本及店舖資料 (12004)。");
  }

  async function postBosAdmin(payload: Record<string, unknown>, onSuccess: () => Promise<void> | void, okText: string) {
    setAdminMsg("");
    const res = await fetch("/api/bos-admin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = (await res.json()) as { error?: string };
    if (!res.ok) {
      flashAdmin(data.error ?? "操作失敗 (請確認權限)", true);
      return;
    }
    flashAdmin(okText, false);
    await onSuccess();
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-5 py-3 shadow-xs">
        <div>
          <h1 className="text-lg font-bold text-slate-900">Invoice &amp; Terminal Settings (L5 Admin)</h1>
          <p className="mt-0.5 text-xs text-slate-500">
            Updates Bank Transfer instructions printed on `/invoices/[invoiceNo]/print`, plus BOSMaint 10802 / 12001 / 12004 / 12005 / 12006.
          </p>
        </div>
        <div className="flex flex-wrap gap-1 rounded-lg bg-slate-100 p-0.5 text-xs">
          {(
            [
              ["receipt", "1. 收據與發票設定 (12004)"],
              ["shops", "2. 分店與終端 (10802)"],
              ["permissions", "3. 權限矩陣 (12001/12005)"],
              ["lookups", "4. 主檔與 CRM 規則 (12006)"],
              ["pos_params", "5. 收銀機參數 (fmSetup)"],
              ["technical", "6. 技術與維護 (Technical)"],
            ] as Array<[SettingsTab, string]>
          ).map(([k, lbl]) => (
            <button
              key={k}
              type="button"
              onClick={() => {
                setTab(k);
                setAdminMsg("");
              }}
              className={`rounded-md px-3 py-1 font-semibold ${
                tab === k ? "bg-slate-900 text-white" : "text-slate-700 hover:bg-slate-200"
              }`}
            >
              {lbl}
            </button>
          ))}
        </div>
      </div>

      {adminMsg ? (
        <div
          className={`rounded-lg border px-3 py-2 text-xs font-medium ${
            adminErr
              ? "border-red-300 bg-red-50 text-red-800"
              : "border-emerald-300 bg-emerald-50 text-emerald-800"
          }`}
        >
          {adminMsg}
        </div>
      ) : null}

      {/* Tab 1: Receipt & Invoice Settings */}
      {tab === "receipt" ? (
        <div className="grid gap-5 lg:grid-cols-12">
          <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-xs lg:col-span-5">
            <h2 className="text-sm font-bold text-slate-900">Invoice Bank Transfer Instructions</h2>
            <form
              data-loaded={loaded ? "true" : "false"}
              onSubmit={(e) => void saveBankInstructions(e)}
              className="mt-4 space-y-3 text-xs"
            >
              <div>
                <label className="block font-medium text-slate-600">Payee Name</label>
                <AutoSuggestInput
                  theme="modern"
                  name="payeeName"
                  autoComplete="organization"
                  suggestions={["Hong Kong Harp Centre", "HK Harp Centre Limited", "香港豎琴中心有限公司"]}
                  historyKey="bo_set_payee"
                  value={payeeName}
                  onChange={(e) => {
                    dirtyRef.current = true;
                    setPayeeName(e.target.value);
                  }}
                  className="mt-1 w-full rounded border border-slate-300 px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-600">Bank Name</label>
                <AutoSuggestInput
                  theme="modern"
                  name="bankName"
                  autoComplete="on"
                  suggestions={[
                    "HSBC Hong Kong",
                    "Bank of China (Hong Kong)",
                    "Hang Seng Bank",
                    "Standard Chartered Bank (HK)",
                    "Bank of East Asia (BEA)",
                    "DBS Bank (Hong Kong)",
                  ]}
                  historyKey="bo_set_bank"
                  value={bankName}
                  onChange={(e) => {
                    dirtyRef.current = true;
                    setBankName(e.target.value);
                  }}
                  className="mt-1 w-full rounded border border-slate-300 px-3 py-2"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-600">Account Number</label>
                  <AutoSuggestInput
                    theme="modern"
                    name="accountNumber"
                    autoComplete="on"
                    historyKey="bo_set_acct"
                    value={accountNumber}
                    onChange={(e) => {
                      dirtyRef.current = true;
                      setAccountNumber(e.target.value);
                    }}
                    className="mt-1 w-full rounded border border-slate-300 px-3 py-2 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-600">FPS ID</label>
                  <AutoSuggestInput
                    theme="modern"
                    name="fpsId"
                    autoComplete="on"
                    historyKey="bo_set_fps"
                    value={fpsId}
                    onChange={(e) => {
                      dirtyRef.current = true;
                      setFpsId(e.target.value);
                    }}
                    className="mt-1 w-full rounded border border-slate-300 px-3 py-2 font-mono"
                  />
                </div>
              </div>
              <div>
                <label className="block font-medium text-slate-600">Invoice Footer Note</label>
                <AutoSuggestTextarea
                  theme="modern"
                  name="paymentTermsNote"
                  autoComplete="on"
                  suggestions={[
                    "Please quote Invoice No. on bank transfer and send receipt via WhatsApp / email.",
                    "請於銀行入數紙註明發票編號並透過 WhatsApp 或電郵發送付款證明。",
                    "Cheque payable to Hong Kong Harp Centre Ltd.",
                  ]}
                  historyKey="bo_set_terms"
                  rows={2}
                  value={paymentTermsNote}
                  onChange={(e) => {
                    dirtyRef.current = true;
                    setPaymentTermsNote(e.target.value);
                  }}
                  className="mt-1 w-full rounded border border-slate-300 px-3 py-2"
                />
              </div>
              <button
                type="submit"
                className="w-full rounded-lg bg-slate-900 py-2.5 text-sm font-semibold text-white hover:bg-slate-800"
              >
                Save Invoice Bank Settings
              </button>
              {msg ? <div className="rounded bg-slate-50 p-2 text-slate-800">{msg}</div> : null}
            </form>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-xs lg:col-span-7">
            <h2 className="text-sm font-bold text-slate-900">
              收據與正式發票範本 &amp; 店舖資料 (12004 Receipt Template &amp; Shop Profile)
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              留空時自動套用現有恒生銀行 / Hong Kong Harp Centre 預設文字。
            </p>
            <form onSubmit={(e) => void saveReceiptTemplateAndProfile(e)} className="mt-3 space-y-3 text-xs">
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block font-medium text-slate-600">店舖名稱</label>
                  <input value={shopDisplayName} onChange={(e) => setShopDisplayName(e.target.value)} className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5" />
                </div>
                <div>
                  <label className="block font-medium text-slate-600">電話 (Tel)</label>
                  <input value={tplTel} onChange={(e) => { setTplTel(e.target.value); setShopPhone(e.target.value); }} className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 font-mono" />
                </div>
                <div>
                  <label className="block font-medium text-slate-600">WhatsApp</label>
                  <input value={tplWhatsapp} onChange={(e) => setTplWhatsapp(e.target.value)} className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 font-mono" />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-medium text-slate-600">Bank Name</label>
                  <input value={tplBankName} onChange={(e) => setTplBankName(e.target.value)} className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5" />
                </div>
                <div>
                  <label className="block font-medium text-slate-600">Bank Address</label>
                  <input value={tplBankAddress} onChange={(e) => setTplBankAddress(e.target.value)} className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5" />
                </div>
                <div>
                  <label className="block font-medium text-slate-600">SWIFT Code</label>
                  <input value={tplSwiftCode} onChange={(e) => setTplSwiftCode(e.target.value)} className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 font-mono" />
                </div>
                <div>
                  <label className="block font-medium text-slate-600">Bank Code</label>
                  <input value={tplBankCode} onChange={(e) => setTplBankCode(e.target.value)} className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 font-mono" />
                </div>
                <div>
                  <label className="block font-medium text-slate-600">Beneficiary A/C Name</label>
                  <input value={tplBeneficiaryName} onChange={(e) => setTplBeneficiaryName(e.target.value)} className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5" />
                </div>
                <div>
                  <label className="block font-medium text-slate-600">Beneficiary A/C No.</label>
                  <input value={tplBeneficiaryAcct} onChange={(e) => setTplBeneficiaryAcct(e.target.value)} className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 font-mono" />
                </div>
                <div>
                  <label className="block font-medium text-slate-600">Website</label>
                  <input value={tplWebsite} onChange={(e) => setTplWebsite(e.target.value)} className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5" />
                </div>
                <div>
                  <label className="block font-medium text-slate-600">Email</label>
                  <input value={tplEmail} onChange={(e) => setTplEmail(e.target.value)} className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5" />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-medium text-slate-600">抬頭地址 (每行一行)</label>
                  <textarea rows={3} value={tplAddressLines} onChange={(e) => { setTplAddressLines(e.target.value); setShopAddress(e.target.value.replace(/\n/g, ", ")); }} className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5" />
                </div>
                <div>
                  <label className="block font-medium text-slate-600">條款 (每行一條)</label>
                  <textarea rows={3} value={tplTermsLines} onChange={(e) => setTplTermsLines(e.target.value)} className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5" />
                </div>
              </div>
              <button
                type="submit"
                className="rounded-lg bg-indigo-600 px-4 py-2 font-semibold text-white hover:bg-indigo-700"
              >
                儲存收據範本與店舖資料
              </button>
              {tplMsg ? <div className="rounded bg-slate-50 p-2 text-slate-800">{tplMsg}</div> : null}
            </form>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs lg:col-span-12">
            <div className="flex flex-wrap items-end justify-between gap-4 text-xs">
              <div>
                <h2 className="text-sm font-bold text-slate-900">外幣顯示匯率設定 (上數落價 · Foreign Currency FX Rates)</h2>
                <p className="mt-0.5 text-slate-500">
                  供收銀機預覽及正式發票 A4 / 熱敏收據切換 RMB ¥ / USD $ 時自動換算（預設 1 HKD = 0.92 RMB / 0.1285 USD）。
                </p>
              </div>
              <div className="flex flex-wrap items-end gap-3">
                <label className="block font-medium text-slate-600">
                  1 HKD = RMB ¥
                  <input
                    type="number"
                    step="0.0001"
                    min="0.0001"
                    aria-label="FX RMB Rate"
                    value={fxRmb}
                    onChange={(e) => setFxRmb(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        void saveFxRates();
                      }
                    }}
                    className="mt-1 block w-32 rounded border border-slate-300 px-2.5 py-1.5 font-mono"
                  />
                </label>
                <label className="block font-medium text-slate-600">
                  1 HKD = USD $
                  <input
                    type="number"
                    step="0.0001"
                    min="0.0001"
                    aria-label="FX USD Rate"
                    value={fxUsd}
                    onChange={(e) => setFxUsd(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        void saveFxRates();
                      }
                    }}
                    className="mt-1 block w-32 rounded border border-slate-300 px-2.5 py-1.5 font-mono"
                  />
                </label>
                <button
                  type="button"
                  onClick={() => void saveFxRates()}
                  className="rounded-lg bg-slate-900 px-4 py-2 font-semibold text-white hover:bg-slate-800"
                >
                  儲存外幣匯率
                </button>
              </div>
            </div>
            {fxMsg ? <div className="mt-2 rounded bg-slate-50 p-2 text-xs text-slate-800">{fxMsg}</div> : null}
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs lg:col-span-12">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-bold text-slate-900">
                  Google Contacts 新會員自動同步 (hk.harpcentre@gmail.com)
                </h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  新加會員時自動透過 Google People API 新增聯絡人至指定 Google 帳號（亦可於 `.env` 設定 `GOOGLE_CONTACTS_CLIENT_ID` / `GOOGLE_CONTACTS_CLIENT_SECRET` / `GOOGLE_CONTACTS_REFRESH_TOKEN`）。
                </p>
              </div>
              <span
                className={`rounded-full px-2.5 py-1 text-xs font-semibold ${
                  gcConfigured && gcEnabled
                    ? "bg-emerald-50 text-emerald-700"
                    : "bg-amber-50 text-amber-700"
                }`}
              >
                {gcConfigured ? (gcEnabled ? "OAuth 已設定 · 自動同步開啟" : "已停用") : "待設定 Google OAuth 憑證"}
              </span>
            </div>
            <div className="mt-3 grid gap-3 text-xs sm:grid-cols-2 lg:grid-cols-4">
              <label className="block font-medium text-slate-600">
                Google 帳號
                <input
                  value={gcAccountEmail}
                  onChange={(e) => setGcAccountEmail(e.target.value)}
                  placeholder="hk.harpcentre@gmail.com"
                  className="mt-1 block w-full rounded border border-slate-300 px-2.5 py-1.5 font-mono"
                />
              </label>
              <label className="block font-medium text-slate-600">
                OAuth Client ID
                <input
                  value={gcClientId}
                  onChange={(e) => setGcClientId(e.target.value)}
                  placeholder="xxx.apps.googleusercontent.com"
                  className="mt-1 block w-full rounded border border-slate-300 px-2.5 py-1.5 font-mono"
                />
              </label>
              <label className="block font-medium text-slate-600">
                OAuth Client Secret
                <input
                  type="password"
                  value={gcClientSecret}
                  onChange={(e) => setGcClientSecret(e.target.value)}
                  placeholder={gcHasClientSecret ? "已儲存（留空保持不變）" : "GOCSPX-..."}
                  className="mt-1 block w-full rounded border border-slate-300 px-2.5 py-1.5 font-mono"
                />
              </label>
              <label className="block font-medium text-slate-600">
                OAuth Refresh Token（授權後自動填入）
                <input
                  type="password"
                  value={gcRefreshToken}
                  onChange={(e) => setGcRefreshToken(e.target.value)}
                  placeholder={gcHasRefreshToken ? "已透過 OAuth 2 取得並儲存" : "點擊下方「授權連結」自動取得"}
                  className="mt-1 block w-full rounded border border-slate-300 px-2.5 py-1.5 font-mono"
                />
              </label>
            </div>
            <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="font-semibold text-slate-900">Google Cloud Console Authorized Redirect URI：</span>
                  <code className="ml-1 rounded bg-white px-1.5 py-0.5 font-mono text-[11px] text-slate-900 ring-1 ring-slate-200">
                    {gcRedirectUri}
                  </code>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(gcRedirectUri);
                    setGcMsg(`已複製 Redirect URI：${gcRedirectUri}`);
                  }}
                  className="rounded border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-100"
                >
                  複製 URI
                </button>
              </div>
              <div className="mt-1.5 text-[11px] text-slate-500">
                設定步驟：① 於 Google Cloud Console 建立專案並啟用 <strong>Google People API</strong> → ② 設定 OAuth 同意畫面並加入測試使用者 <span className="font-mono">{gcAccountEmail || "hk.harpcentre@gmail.com"}</span> → ③ 建立 <strong>Web application</strong> OAuth 2.0 Client ID 並加入上方 Redirect URI → ④ 貼上 Client ID / Client Secret 後點擊下方「一鍵 OAuth 2 授權連結」。
                {gcConnectedAtIso ? `（最近授權時間：${gcConnectedAtIso.slice(0, 19).replace("T", " ")} UTC）` : ""}
              </div>
            </div>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-xs">
              <label className="inline-flex items-center gap-2 font-medium text-slate-700">
                <input
                  type="checkbox"
                  checked={gcEnabled}
                  onChange={(e) => setGcEnabled(e.target.checked)}
                />
                啟用新加會員自動同步至 Google Contacts
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={async () => {
                    if (!gcClientId.trim() || (!gcHasClientSecret && !gcClientSecret.trim())) {
                      setGcMsg("請先填寫 OAuth Client ID 及 Client Secret，再進行授權連結。");
                      return;
                    }
                    setGcMsg("正在儲存憑證並跳轉至 Google OAuth 2 授權頁...");
                    const saveRes = await fetch("/api/settings", {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({
                        key: "google_contacts",
                        shopId: 0,
                        value: {
                          enabled: gcEnabled,
                          accountEmail: gcAccountEmail.trim() || "hk.harpcentre@gmail.com",
                          clientId: gcClientId.trim(),
                          clientSecret: gcClientSecret.trim(),
                          refreshToken: gcRefreshToken.trim(),
                        },
                      }),
                    });
                    if (!saveRes.ok) {
                      const d = (await saveRes.json().catch(() => ({}))) as { error?: string };
                      setGcMsg(d.error ?? "儲存憑證失敗，無法啟動授權");
                      return;
                    }
                    window.location.href = "/api/google-contacts/oauth/start";
                  }}
                  className="rounded-lg bg-blue-600 px-4 py-2 font-semibold text-white hover:bg-blue-700"
                >
                  一鍵 OAuth 2 授權連結 ({gcAccountEmail || "hk.harpcentre@gmail.com"})
                </button>
                <button
                  type="button"
                  disabled={gcTesting || !gcConfigured}
                  onClick={async () => {
                    setGcTesting(true);
                    setGcMsg("正在測試 Google People API 連線...");
                    try {
                      const res = await fetch("/api/google-contacts/test", { method: "POST" });
                      const d = (await res.json().catch(() => ({}))) as {
                        ok?: boolean;
                        account?: string;
                        totalContacts?: number;
                        error?: string;
                      };
                      if (res.ok && d.ok) {
                        setGcMsg(
                          `連線成功！已連結 ${d.account ?? gcAccountEmail}（現有 ${d.totalContacts ?? 0} 位聯絡人）。`,
                        );
                      } else {
                        setGcMsg(`測試失敗：${d.error ?? "無法連線"}`);
                      }
                    } finally {
                      setGcTesting(false);
                    }
                  }}
                  className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-40"
                >
                  {gcTesting ? "測試中..." : "測試連線"}
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    setGcMsg("儲存中...");
                    const res = await fetch("/api/settings", {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({
                        key: "google_contacts",
                        shopId: 0,
                        value: {
                          enabled: gcEnabled,
                          accountEmail: gcAccountEmail.trim() || "hk.harpcentre@gmail.com",
                          clientId: gcClientId.trim(),
                          clientSecret: gcClientSecret.trim(),
                          refreshToken: gcRefreshToken.trim(),
                        },
                      }),
                    });
                    if (res.ok) {
                      const nextHasSecret = gcHasClientSecret || Boolean(gcClientSecret.trim());
                      const nextHasRefresh = gcHasRefreshToken || Boolean(gcRefreshToken.trim());
                      setGcHasClientSecret(nextHasSecret);
                      setGcHasRefreshToken(nextHasRefresh);
                      setGcConfigured(Boolean(gcClientId.trim() && nextHasSecret && nextHasRefresh));
                      setGcClientSecret("");
                      setGcRefreshToken("");
                      setGcMsg("已儲存 Google Contacts 自動同步設定");
                    } else {
                      const d = (await res.json().catch(() => ({}))) as { error?: string };
                      setGcMsg(d.error ?? "儲存失敗");
                    }
                  }}
                  className="rounded-lg bg-slate-900 px-4 py-2 font-semibold text-white hover:bg-slate-800"
                >
                  儲存設定
                </button>
              </div>
            </div>
            {gcMsg ? <div className="mt-2 rounded bg-slate-50 p-2 text-xs text-slate-800">{gcMsg}</div> : null}
          </div>
        </div>
      ) : null}

      {/* Tab 2: Shops & Terminals (10802) */}
      {tab === "shops" ? (
        <div className="grid gap-5 lg:grid-cols-12">
          <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs lg:col-span-6">
            <h2 className="text-sm font-bold text-slate-900">分店 / 貨倉 (Shops &amp; Warehouses)</h2>
            <table className="mt-3 w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-1.5">SN</th>
                  <th className="py-1.5">Code</th>
                  <th className="py-1.5">中文名稱</th>
                  <th className="py-1.5">英文名稱</th>
                  <th className="py-1.5">狀態</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {shops.map((s) => (
                  <tr
                    key={s.id}
                    onClick={() =>
                      setShopForm({
                        id: s.id,
                        legacySn: String(s.legacySn),
                        code: s.code,
                        nameZh: s.nameZh,
                        nameEn: s.nameEn,
                        active: s.active,
                      })
                    }
                    className={`cursor-pointer ${shopForm.id === s.id ? "bg-indigo-50" : "hover:bg-slate-50"}`}
                  >
                    <td className="py-1.5 font-mono">{s.legacySn}</td>
                    <td className="py-1.5 font-mono">{s.code}</td>
                    <td className="py-1.5">{s.nameZh}</td>
                    <td className="py-1.5">{s.nameEn}</td>
                    <td className="py-1.5">{s.active ? "啟用" : "停用"}</td>
                  </tr>
                ))}
              </tbody>
            </table>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void postBosAdmin(
                  {
                    action: "upsert_shop",
                    id: shopForm.id,
                    legacySn: Number(shopForm.legacySn),
                    code: shopForm.code,
                    nameZh: shopForm.nameZh,
                    nameEn: shopForm.nameEn || shopForm.nameZh,
                    active: shopForm.active,
                  },
                  loadShops,
                  "已儲存分店設定",
                );
              }}
              className="mt-4 grid grid-cols-2 gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs"
            >
              <input type="number" placeholder="SN (e.g. 2)" value={shopForm.legacySn} onChange={(e) => setShopForm((f) => ({ ...f, legacySn: e.target.value }))} required className="rounded border border-slate-300 bg-white px-2 py-1 font-mono" />
              <input placeholder="Code (e.g. KT)" value={shopForm.code} onChange={(e) => setShopForm((f) => ({ ...f, code: e.target.value }))} required className="rounded border border-slate-300 bg-white px-2 py-1 font-mono" />
              <input placeholder="中文名稱" value={shopForm.nameZh} onChange={(e) => setShopForm((f) => ({ ...f, nameZh: e.target.value }))} required className="rounded border border-slate-300 bg-white px-2 py-1" />
              <input placeholder="英文名稱" value={shopForm.nameEn} onChange={(e) => setShopForm((f) => ({ ...f, nameEn: e.target.value }))} className="rounded border border-slate-300 bg-white px-2 py-1" />
              <label className="flex items-center gap-1.5"><input type="checkbox" checked={shopForm.active} onChange={(e) => setShopForm((f) => ({ ...f, active: e.target.checked }))} />啟用</label>
              <div className="flex justify-end gap-1.5">
                {shopForm.id ? <button type="button" onClick={() => setShopForm({ legacySn: "", code: "", nameZh: "", nameEn: "", active: true })} className="rounded border border-slate-300 bg-white px-2 py-1">新增</button> : null}
                <button type="submit" className="rounded bg-slate-900 px-3 py-1 font-semibold text-white">儲存分店</button>
              </div>
            </form>
          </section>

          <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs lg:col-span-6">
            <h2 className="text-sm font-bold text-slate-900">收銀機終端 (Terminals)</h2>
            <table className="mt-3 w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-1.5">分店</th>
                  <th className="py-1.5">MN</th>
                  <th className="py-1.5">名稱</th>
                  <th className="py-1.5">八達通</th>
                  <th className="py-1.5">PAX</th>
                  <th className="py-1.5">狀態</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {terminals.map((t) => {
                  const sh = shops.find((s) => s.id === t.shopId);
                  return (
                    <tr
                      key={t.id}
                      onClick={() =>
                        setTermForm({
                          id: t.id,
                          shopId: String(t.shopId),
                          legacyMn: String(t.legacyMn),
                          name: t.name,
                          octopusEnabled: t.octopusEnabled,
                          integratedPaxEdcEnabled: t.integratedPaxEdcEnabled,
                          active: t.active,
                        })
                      }
                      className={`cursor-pointer ${termForm.id === t.id ? "bg-indigo-50" : "hover:bg-slate-50"}`}
                    >
                      <td className="py-1.5">{sh?.nameEn || sh?.code || t.shopId}</td>
                      <td className="py-1.5 font-mono">{t.legacyMn}</td>
                      <td className="py-1.5">{t.name}</td>
                      <td className="py-1.5">{t.octopusEnabled ? "ON" : "OFF"}</td>
                      <td className="py-1.5">{t.integratedPaxEdcEnabled ? "ON" : "OFF"}</td>
                      <td className="py-1.5">{t.active ? "啟用" : "停用"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void postBosAdmin(
                  {
                    action: "upsert_terminal",
                    id: termForm.id,
                    shopId: Number(termForm.shopId),
                    legacyMn: Number(termForm.legacyMn),
                    name: termForm.name,
                    octopusEnabled: termForm.octopusEnabled,
                    integratedPaxEdcEnabled: termForm.integratedPaxEdcEnabled,
                    active: termForm.active,
                  },
                  loadShops,
                  "已儲存終端機設定",
                );
              }}
              className="mt-4 grid grid-cols-2 gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs"
            >
              <select value={termForm.shopId} onChange={(e) => setTermForm((f) => ({ ...f, shopId: e.target.value }))} className="rounded border border-slate-300 bg-white px-2 py-1">
                {shops.map((s) => <option key={s.id} value={String(s.id)}>{s.nameEn || s.nameZh}</option>)}
              </select>
              <input type="number" placeholder="MN (e.g. 2)" value={termForm.legacyMn} onChange={(e) => setTermForm((f) => ({ ...f, legacyMn: e.target.value }))} required className="rounded border border-slate-300 bg-white px-2 py-1 font-mono" />
              <input placeholder="終端機名稱" value={termForm.name} onChange={(e) => setTermForm((f) => ({ ...f, name: e.target.value }))} required className="col-span-2 rounded border border-slate-300 bg-white px-2 py-1" />
              <div className="flex flex-wrap gap-3">
                <label className="flex items-center gap-1"><input type="checkbox" checked={termForm.octopusEnabled} onChange={(e) => setTermForm((f) => ({ ...f, octopusEnabled: e.target.checked }))} />Octopus</label>
                <label className="flex items-center gap-1"><input type="checkbox" checked={termForm.integratedPaxEdcEnabled} onChange={(e) => setTermForm((f) => ({ ...f, integratedPaxEdcEnabled: e.target.checked }))} />PAX EDC</label>
                <label className="flex items-center gap-1"><input type="checkbox" checked={termForm.active} onChange={(e) => setTermForm((f) => ({ ...f, active: e.target.checked }))} />啟用</label>
              </div>
              <div className="flex justify-end gap-1.5">
                {termForm.id ? <button type="button" onClick={() => setTermForm((f) => ({ ...f, id: undefined, legacyMn: "", name: "", active: true }))} className="rounded border border-slate-300 bg-white px-2 py-1">新增</button> : null}
                <button type="submit" className="rounded bg-slate-900 px-3 py-1 font-semibold text-white">儲存終端</button>
              </div>
            </form>
          </section>
        </div>
      ) : null}

      {/* Tab 3: Role & Transaction Permissions (12001 / 12005) */}
      {tab === "permissions" ? (
        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-bold text-slate-900">角色功能與交易權限矩陣 (12001 / 12005)</h2>
          </div>
          <div className="overflow-auto">
            <table className="w-full border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50">
                  <th className="p-2 text-left">權限項目</th>
                  <th className="p-2 text-left">分類</th>
                  {permRoles.map((r) => (
                    <th key={r.id} className="p-2 text-center">
                      <div>L{r.legacyAuthorityLevel} · {r.name}</div>
                      <button
                        type="button"
                        onClick={() =>
                          void postBosAdmin(
                            {
                              action: "update_role_permissions",
                              roleId: r.id,
                              permissions: permMatrix[r.id] ?? {},
                            },
                            loadPermissions,
                            `已儲存 L${r.legacyAuthorityLevel} (${r.name}) 權限`,
                          )
                        }
                        className="mt-1 rounded bg-slate-900 px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-slate-700"
                      >
                        儲存
                      </button>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {permCatalog.map((def) => (
                  <tr key={def.key} className="hover:bg-slate-50">
                    <td className="p-2">
                      <span className="font-medium">{def.labelZh}</span>{" "}
                      <span className="font-mono text-[10px] text-slate-400">{def.key}</span>
                    </td>
                    <td className="p-2">
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px]">
                        {def.group === "feature" ? "功能 12001" : "交易 12005"}
                      </span>
                    </td>
                    {permRoles.map((r) => (
                      <td key={r.id} className="p-2 text-center">
                        <input
                          type="checkbox"
                          checked={Boolean(permMatrix[r.id]?.[def.key])}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setPermMatrix((prev) => ({
                              ...prev,
                              [r.id]: { ...(prev[r.id] ?? {}), [def.key]: checked },
                            }));
                          }}
                        />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {/* Tab 4: Master Lookups & CRM Rules (12006) */}
      {tab === "lookups" ? (
        <div className="grid gap-5 lg:grid-cols-12">
          {/* Units */}
          <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs lg:col-span-6">
            <h2 className="text-sm font-bold text-slate-900">單位 (Units)</h2>
            <div className="mt-2 max-h-48 overflow-auto">
              <table className="w-full text-left text-xs">
                <tbody className="divide-y divide-slate-100">
                  {units.map((u) => (
                    <tr key={u.id} className="hover:bg-slate-50">
                      <td className="py-1 font-mono">{u.legacyUn}</td>
                      <td className="py-1">{u.nameZh}</td>
                      <td className="py-1 text-slate-500">{u.nameEn}</td>
                      <td className="py-1 text-right">
                        <button type="button" onClick={() => setUnitForm({ id: u.id, nameZh: u.nameZh, nameEn: u.nameEn })} className="mr-1 rounded border border-slate-300 px-1.5 py-0.5 text-[10px]">改</button>
                        {u.legacyUn !== 0 ? (
                          <button type="button" onClick={() => void postBosAdmin({ action: "delete_unit", id: u.id }, loadLookups, "已刪除單位")} className="rounded border border-rose-200 bg-rose-50 px-1.5 py-0.5 text-[10px] text-rose-700">刪</button>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <form onSubmit={(e) => { e.preventDefault(); void postBosAdmin({ action: "upsert_unit", ...unitForm }, async () => { setUnitForm({ nameZh: "", nameEn: "" }); await loadLookups(); }, "已儲存單位"); }} className="mt-2 flex gap-1.5 text-xs">
              <input placeholder="中文單位" value={unitForm.nameZh} onChange={(e) => setUnitForm((f) => ({ ...f, nameZh: e.target.value }))} required className="flex-1 rounded border border-slate-300 px-2 py-1" />
              <input placeholder="English" value={unitForm.nameEn} onChange={(e) => setUnitForm((f) => ({ ...f, nameEn: e.target.value }))} className="flex-1 rounded border border-slate-300 px-2 py-1" />
              <button type="submit" className="rounded bg-slate-900 px-3 py-1 font-semibold text-white">儲存</button>
            </form>
          </section>

          {/* Customer Grades */}
          <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs lg:col-span-6">
            <h2 className="text-sm font-bold text-slate-900">顧客等級 (Customer Grades)</h2>
            <div className="mt-2 max-h-48 overflow-auto">
              <table className="w-full text-left text-xs">
                <tbody className="divide-y divide-slate-100">
                  {grades.map((g) => (
                    <tr key={g.id} className="hover:bg-slate-50">
                      <td className="py-1 font-mono">{g.legacyCode}</td>
                      <td className="py-1">{g.nameZh}</td>
                      <td className="py-1 text-slate-500">{g.nameEn}</td>
                      <td className="py-1 font-mono">{(g.defaultDiscountRate * 100).toFixed(1)}%</td>
                      <td className="py-1 text-right">
                        <button type="button" onClick={() => setGradeForm({ id: g.id, nameZh: g.nameZh, nameEn: g.nameEn, defaultDiscountRate: String(g.defaultDiscountRate) })} className="mr-1 rounded border border-slate-300 px-1.5 py-0.5 text-[10px]">改</button>
                        <button type="button" onClick={() => void postBosAdmin({ action: "delete_customer_grade", id: g.id }, loadLookups, "已刪除顧客等級")} className="rounded border border-rose-200 bg-rose-50 px-1.5 py-0.5 text-[10px] text-rose-700">刪</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <form onSubmit={(e) => { e.preventDefault(); void postBosAdmin({ action: "upsert_customer_grade", id: gradeForm.id, nameZh: gradeForm.nameZh, nameEn: gradeForm.nameEn, defaultDiscountRate: Number(gradeForm.defaultDiscountRate || 0) }, async () => { setGradeForm({ nameZh: "", nameEn: "", defaultDiscountRate: "0" }); await loadLookups(); }, "已儲存顧客等級"); }} className="mt-2 flex gap-1.5 text-xs">
              <input placeholder="等級中文名" value={gradeForm.nameZh} onChange={(e) => setGradeForm((f) => ({ ...f, nameZh: e.target.value }))} required className="flex-1 rounded border border-slate-300 px-2 py-1" />
              <input placeholder="English" value={gradeForm.nameEn} onChange={(e) => setGradeForm((f) => ({ ...f, nameEn: e.target.value }))} className="w-28 rounded border border-slate-300 px-2 py-1" />
              <input type="number" step="0.01" min="0" max="1" placeholder="折扣率" value={gradeForm.defaultDiscountRate} onChange={(e) => setGradeForm((f) => ({ ...f, defaultDiscountRate: e.target.value }))} className="w-20 rounded border border-slate-300 px-2 py-1 font-mono" />
              <button type="submit" className="rounded bg-slate-900 px-3 py-1 font-semibold text-white">儲存</button>
            </form>
          </section>

          {/* Payment Methods */}
          <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs lg:col-span-6">
            <h2 className="text-sm font-bold text-slate-900">付款方法 (Payment Methods)</h2>
            <div className="mt-2 max-h-48 overflow-auto">
              <table className="w-full text-left text-xs">
                <tbody className="divide-y divide-slate-100">
                  {payMethods.map((pm) => (
                    <tr key={pm.id} className="hover:bg-slate-50">
                      <td className="py-1 font-mono">{pm.code}</td>
                      <td className="py-1">{pm.nameZh}</td>
                      <td className="py-1 text-slate-500">{pm.nameEn}</td>
                      <td className="py-1 font-mono text-[10px] text-slate-400">{pm.mode}</td>
                      <td className="py-1">{pm.active ? "啟用" : "停用"}</td>
                      <td className="py-1 text-right">
                        <button type="button" onClick={() => setPmForm({ id: pm.id, code: pm.code, mode: pm.mode, nameZh: pm.nameZh, nameEn: pm.nameEn, active: pm.active })} className="rounded border border-slate-300 px-1.5 py-0.5 text-[10px]">改</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <form onSubmit={(e) => { e.preventDefault(); void postBosAdmin({ action: "upsert_pay_method", ...pmForm }, async () => { setPmForm({ code: "", mode: "bank_transfer", nameZh: "", nameEn: "", active: true }); await loadLookups(); }, "已儲存付款方法"); }} className="mt-2 flex flex-wrap gap-1.5 text-xs">
              <input placeholder="CODE" value={pmForm.code} onChange={(e) => setPmForm((f) => ({ ...f, code: e.target.value }))} required className="w-20 rounded border border-slate-300 px-2 py-1 font-mono" />
              <select aria-label="Payment Mode" value={pmForm.mode} onChange={(e) => setPmForm((f) => ({ ...f, mode: e.target.value }))} className="rounded border border-slate-300 bg-white px-1.5 py-1">
                <option value="bank_transfer">bank_transfer</option>
                <option value="cash">cash</option>
                <option value="credit_card_standalone">credit_card_standalone</option>
                <option value="cheque">cheque</option>
                <option value="octopus">octopus</option>
                <option value="edc_card_optional">edc_card_optional</option>
              </select>
              <input placeholder="中文" value={pmForm.nameZh} onChange={(e) => setPmForm((f) => ({ ...f, nameZh: e.target.value }))} required className="w-20 rounded border border-slate-300 px-2 py-1" />
              <input placeholder="English" value={pmForm.nameEn} onChange={(e) => setPmForm((f) => ({ ...f, nameEn: e.target.value }))} className="flex-1 rounded border border-slate-300 px-2 py-1" />
              <label className="flex items-center gap-1"><input type="checkbox" checked={pmForm.active} onChange={(e) => setPmForm((f) => ({ ...f, active: e.target.checked }))} />啟用</label>
              <button type="submit" className="rounded bg-slate-900 px-3 py-1 font-semibold text-white">儲存</button>
            </form>
          </section>

          {/* CRM Rules */}
          <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs lg:col-span-6">
            <h2 className="text-sm font-bold text-slate-900">CRM 積分規則 (CRM Rules)</h2>
            <div className="mt-2 max-h-56 space-y-1.5 overflow-auto text-xs">
              {crmRules.map((rule) => (
                <div key={rule.id} className="flex items-center justify-between gap-2 rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5">
                  <div className="min-w-0 flex-1">
                    <div className="font-medium">
                      #{rule.legacyRid} · {rule.ruleName}
                    </div>
                    <div className="truncate text-[10px] text-slate-500">{rule.descriptionEn}</div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      void postBosAdmin(
                        {
                          action: "upsert_crm_rule",
                          id: rule.id,
                          legacyRid: rule.legacyRid,
                          ruleName: rule.ruleName,
                          descriptionEn: rule.descriptionEn,
                          actionType: rule.actionType,
                          enabled: !rule.enabled,
                          priority: rule.priority,
                        },
                        loadLookups,
                        `已${rule.enabled ? "停用" : "啟用"}規則 ${rule.ruleName}`,
                      )
                    }
                    className={`rounded px-2 py-0.5 text-[10px] font-semibold ${
                      rule.enabled ? "bg-emerald-600 text-white" : "bg-slate-200 text-slate-700"
                    }`}
                  >
                    {rule.enabled ? "啟用中" : "已停用"}
                  </button>
                </div>
              ))}
            </div>
          </section>

          {/* Presets */}
          <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs lg:col-span-12">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold text-slate-900">送貨地區及原因預設清單 (每行一項)</h2>
              <button
                type="button"
                onClick={() =>
                  void postBosAdmin(
                    { action: "save_lookup_presets", presets },
                    loadLookups,
                    "已儲存地區與原因預設清單",
                  )
                }
                className="rounded-lg bg-slate-900 px-4 py-1.5 text-xs font-semibold text-white"
              >
                儲存預設清單
              </button>
            </div>
            <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-5 text-xs">
              {(
                [
                  ["deliveryDistricts", "送貨地區"],
                  ["cancelReasons", "取消原因"],
                  ["returnReasons", "退貨原因"],
                  ["disposalReasons", "報銷原因"],
                  ["adjustmentReasons", "調整原因"],
                ] as Array<[keyof PresetsData, string]>
              ).map(([k, lbl]) => (
                <div key={k}>
                  <label className="block font-medium text-slate-600">{lbl}</label>
                  <textarea
                    rows={5}
                    value={presets[k].join("\n")}
                    onChange={(e) => {
                      const nextLines = e.target.value.split(/\r?\n/);
                      setPresets((prev) => ({ ...prev, [k]: nextLines }));
                    }}
                    className="mt-1 w-full rounded border border-slate-300 px-2 py-1.5"
                  />
                </div>
              ))}
            </div>
          </section>
        </div>
      ) : null}

      {/* Tab 5: eRunMaint POS Parameters (fmSetup) */}
      {tab === "pos_params" && posParams ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const parsedReasons = discReasonsText
              .split(/\r?\n/)
              .map((line) => line.trim())
              .filter(Boolean)
              .map((line, idx) => {
                const parts = line.split(",").map((s) => s.trim());
                const code = Number(parts[0]);
                const labelZh = parts[1] || parts[0] || `Reason ${idx + 1}`;
                const ratePct = Math.min(100, Math.max(0, Number(parts[2] ?? 0) || 0));
                return { code: Number.isFinite(code) ? code : idx, labelZh, labelEn: labelZh, ratePct };
              });
            void fetch("/api/erun-maint", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                action: "save_pos_params",
                posParams: { ...posParams, discountReasons: parsedReasons },
              }),
            }).then(async (res) => {
              const data = (await res.json()) as { error?: string };
              if (!res.ok) return flashAdmin(data.error ?? "儲存參數失敗 (需 L5 Admin)", true);
              flashAdmin("已儲存收銀機參數與折扣原因預設");
              await loadPosParams();
            });
          }}
          className="grid gap-5 lg:grid-cols-12 text-xs"
        >
          <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 shadow-xs lg:col-span-6">
            <h2 className="text-sm font-bold text-slate-900">收銀機運作參數 (CustomerData / LocalData)</h2>
            <div className="grid grid-cols-2 gap-3">
              <label className="block col-span-2">
                <span className="font-medium text-slate-600">湊整層級 (RoundLevel)</span>
                <select
                  value={String(posParams.roundLevel ?? 0)}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    const rl: 0 | 1 | 2 = v === 1 || v === 2 ? v : 0;
                    setPosParams((p) => (p ? { ...p, roundLevel: rl } : p));
                  }}
                  className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5"
                >
                  <option value="0">0 - 不湊整 (精確仙位)</option>
                  <option value="1">1 - 單項湊整 (BillItemRound)</option>
                  <option value="2">2 - 單項 + 總額湊整 (BillTotalRound)</option>
                </select>
              </label>
              <label className="block">
                <span className="font-medium text-slate-600">單項湊整 (BillItemRound)</span>
                <input value={posParams.billItemRound} onChange={(e) => setPosParams((p) => (p ? { ...p, billItemRound: e.target.value } : p))} className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 font-mono" />
              </label>
              <label className="block">
                <span className="font-medium text-slate-600">總額湊整 (BillTotalRound)</span>
                <input value={posParams.billTotalRound} onChange={(e) => setPosParams((p) => (p ? { ...p, billTotalRound: e.target.value } : p))} className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 font-mono" />
              </label>
              <label className="block">
                <span className="font-medium text-slate-600">最大改價上限 HK$ (MaxChgPriceAmt)</span>
                <input type="number" value={posParams.maxChgPriceAmt} onChange={(e) => setPosParams((p) => (p ? { ...p, maxChgPriceAmt: Number(e.target.value || 0) } : p))} className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 font-mono" />
              </label>
              <label className="block">
                <span className="font-medium text-slate-600">資料保留天數 (RetentionDays)</span>
                <input type="number" min={7} value={posParams.retentionDays} onChange={(e) => setPosParams((p) => (p ? { ...p, retentionDays: Number(e.target.value || 120) } : p))} className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 font-mono" />
              </label>
              <label className="block">
                <span className="font-medium text-slate-600">預設送貨日數 (DeliveryDefault)</span>
                <input type="number" min={0} value={posParams.defaultDeliveryDays} onChange={(e) => setPosParams((p) => (p ? { ...p, defaultDeliveryDays: Number(e.target.value || 0) } : p))} className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 font-mono" />
              </label>
              <label className="block">
                <span className="font-medium text-slate-600">預設取貨方式</span>
                <select value={posParams.defaultDeliveryMode} onChange={(e) => setPosParams((p) => (p ? { ...p, defaultDeliveryMode: e.target.value as "deliver" | "pickup" } : p))} className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5">
                  <option value="deliver">送貨 (Deliver)</option>
                  <option value="pickup">門市自取 (Pickup)</option>
                </select>
              </label>
            </div>
            <div className="grid grid-cols-2 gap-2 pt-1">
              <label className="flex items-center gap-2"><input type="checkbox" checked={posParams.allowNegStockSelling} onChange={(e) => setPosParams((p) => (p ? { ...p, allowNegStockSelling: e.target.checked } : p))} />允許負庫存銷售</label>
              <label className="flex items-center gap-2"><input type="checkbox" checked={posParams.allowZeroDeposit} onChange={(e) => setPosParams((p) => (p ? { ...p, allowZeroDeposit: e.target.checked } : p))} />允許零訂金落單</label>
              <label className="flex items-center gap-2"><input type="checkbox" checked={posParams.cancelReasonMandatory} onChange={(e) => setPosParams((p) => (p ? { ...p, cancelReasonMandatory: e.target.checked } : p))} />取消單必須填寫原因</label>
              <label className="flex items-center gap-2"><input type="checkbox" checked={posParams.discReasonMandatory} onChange={(e) => setPosParams((p) => (p ? { ...p, discReasonMandatory: e.target.checked } : p))} />折扣必須填寫原因</label>
              <label className="flex items-center gap-2"><input type="checkbox" checked={posParams.dePrintItemBill} onChange={(e) => setPosParams((p) => (p ? { ...p, dePrintItemBill: e.target.checked } : p))} />日結自動印項飛</label>
              <label className="flex items-center gap-2"><input type="checkbox" checked={posParams.dePrintShopBills} onChange={(e) => setPosParams((p) => (p ? { ...p, dePrintShopBills: e.target.checked } : p))} />日結自動印全舖報表</label>
            </div>
            <div className="grid grid-cols-2 gap-3 pt-2">
              <label className="block">
                <span className="font-medium text-slate-600">收據底部訊息 (中文 MessageToCustomer)</span>
                <input value={posParams.messageToCustomerZh} onChange={(e) => setPosParams((p) => (p ? { ...p, messageToCustomerZh: e.target.value } : p))} className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5" />
              </label>
              <label className="block">
                <span className="font-medium text-slate-600">Receipt Footer Message (EN)</span>
                <input value={posParams.messageToCustomerEn} onChange={(e) => setPosParams((p) => (p ? { ...p, messageToCustomerEn: e.target.value } : p))} className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5" />
              </label>
            </div>
          </section>

          <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 shadow-xs lg:col-span-6">
            <h2 className="text-sm font-bold text-slate-900">權限門檻 (AuthoritySetup) &amp; 折扣原因 (DiscountReason)</h2>
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  ["showCost", "查看成本 (L)"],
                  ["cancelLine", "取消項目 (L)"],
                  ["issueInvoice", "開立發票 (L)"],
                  ["holdBill", "暫停/留單 (L)"],
                  ["vdaShowAmt", "統計金額 (L)"],
                  ["vdaShowCost", "統計成本 (L)"],
                ] as Array<[keyof ErunPosParamsState["authorityThresholds"], string]>
              ).map(([k, lbl]) => (
                <label key={k} className="block">
                  <span className="text-[11px] font-medium text-slate-600">{lbl}</span>
                  <input
                    type="number"
                    min={1}
                    max={5}
                    value={posParams.authorityThresholds[k]}
                    onChange={(e) => {
                      const val = Math.min(5, Math.max(1, Number(e.target.value || 1)));
                      setPosParams((p) =>
                        p ? { ...p, authorityThresholds: { ...p.authorityThresholds, [k]: val } } : p,
                      );
                    }}
                    className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1 font-mono"
                  />
                </label>
              ))}
            </div>
            <div>
              <label className="block font-medium text-slate-600">
                折扣原因預設清單 (每行格式：編號, 標籤, 折扣%)
              </label>
              <textarea
                rows={7}
                value={discReasonsText}
                onChange={(e) => setDiscReasonsText(e.target.value)}
                className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 font-mono"
              />
            </div>
            <button type="submit" className="w-full rounded-lg bg-slate-900 py-2.5 font-semibold text-white hover:bg-slate-800">
              儲存收銀機參數 (L5 Admin)
            </button>
          </section>
        </form>
      ) : null}

      {/* Tab 6: Technical & DB Maintenance (KY=29, KY=80, KY=83, fmmaintenance) */}
      {tab === "technical" ? (
        <div className="space-y-4 text-xs">
          <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
            <div>
              <h2 className="text-sm font-bold text-slate-900">技術與資料庫維護 (Technical / Database Maintenance)</h2>
              {techInfo ? (
                <p className="mt-0.5 text-slate-500">
                  共 {techInfo.tableCount} 個資料表 · 總容量 {techInfo.totalSizeMb} MB · 歷史單據範圍：{techInfo.archiveRange.minDate || "-"} 至 {techInfo.archiveRange.maxDate || "-"} ({techInfo.archiveRange.totalBills.toLocaleString()} 筆單據)
                </p>
              ) : null}
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={techBusy}
                onClick={() => {
                  setTechBusy(true);
                  void fetch("/api/erun-maint", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ action: "recalculate_costs" }),
                  })
                    .then(async (r) => {
                      const d = (await r.json()) as { scannedProducts?: number; updatedProducts?: number; error?: string };
                      if (!r.ok) return flashAdmin(d.error ?? "運算平均成本失敗 (需 L5 Admin)", true);
                      flashAdmin(`已完成運算平均成本 (KY=83)：掃描 ${d.scannedProducts ?? 0} 項，更新 ${d.updatedProducts ?? 0} 項`);
                      await loadTechnical();
                    })
                    .finally(() => setTechBusy(false));
                }}
                className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-40"
              >
                運算平均成本 (KY=83)
              </button>
              <button
                type="button"
                disabled={techBusy}
                onClick={() => {
                  setTechBusy(true);
                  void fetch("/api/erun-maint", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ action: "reload_interim_tables" }),
                  })
                    .then(async (r) => {
                      const d = (await r.json()) as { hourlyRowsSynced?: number; stockBalancesEnsured?: number; error?: string };
                      if (!r.ok) return flashAdmin(d.error ?? "更新中間檔失敗 (需 L5 Admin)", true);
                      flashAdmin(`已更新中間檔 (KY=80)：同步時報 ${d.hourlyRowsSynced ?? 0} 列，補齊庫存檔 ${d.stockBalancesEnsured ?? 0} 項`);
                      await loadTechnical();
                    })
                    .finally(() => setTechBusy(false));
                }}
                className="rounded-lg border border-indigo-300 bg-indigo-50 px-3 py-1.5 font-semibold text-indigo-900 hover:bg-indigo-100 disabled:opacity-40"
              >
                更新中間檔 (KY=80)
              </button>
              <button
                type="button"
                disabled={techBusy}
                onClick={() => {
                  setTechBusy(true);
                  void fetch("/api/erun-maint", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ action: "trigger_backup" }),
                  })
                    .then(async (r) => {
                      const d = (await r.json()) as { output?: string; error?: string };
                      if (!r.ok) return flashAdmin(d.error ?? "備份失敗 (需 L5 Admin)", true);
                      flashAdmin(`備份完成 (KY=29)：${d.output ?? "OK"}`);
                      await loadTechnical();
                    })
                    .finally(() => setTechBusy(false));
                }}
                className="rounded-lg bg-slate-900 px-3 py-1.5 font-semibold text-white hover:bg-slate-800 disabled:opacity-40"
              >
                立即執行資料庫備份 (KY=29)
              </button>
            </div>
          </section>

          {techInfo ? (
            <div className="grid gap-5 lg:grid-cols-12">
              <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs lg:col-span-4">
                <h3 className="mb-2 text-sm font-bold text-slate-900">系統資料表 (GS · {techInfo.systemTables.length})</h3>
                <div className="max-h-72 overflow-auto">
                  <table className="w-full text-left">
                    <thead><tr className="border-b border-slate-200 text-slate-500"><th className="py-1">Table</th><th className="py-1 text-right">Rows</th><th className="py-1 text-right">MB</th></tr></thead>
                    <tbody className="divide-y divide-slate-100 font-mono text-[11px]">
                      {techInfo.systemTables.map((t) => (
                        <tr key={t.tableName}><td className="py-1">{t.tableName}</td><td className="py-1 text-right">{t.estRows.toLocaleString()}</td><td className="py-1 text-right">{t.sizeMb.toFixed(3)}</td></tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
              <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs lg:col-span-4">
                <h3 className="mb-2 text-sm font-bold text-slate-900">交易資料表 (GX · {techInfo.transactionTables.length})</h3>
                <div className="max-h-72 overflow-auto">
                  <table className="w-full text-left">
                    <thead><tr className="border-b border-slate-200 text-slate-500"><th className="py-1">Table</th><th className="py-1 text-right">Rows</th><th className="py-1 text-right">MB</th></tr></thead>
                    <tbody className="divide-y divide-slate-100 font-mono text-[11px]">
                      {techInfo.transactionTables.map((t) => (
                        <tr key={t.tableName}><td className="py-1">{t.tableName}</td><td className="py-1 text-right">{t.estRows.toLocaleString()}</td><td className="py-1 text-right">{t.sizeMb.toFixed(3)}</td></tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
              <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs lg:col-span-4">
                <h3 className="mb-2 text-sm font-bold text-slate-900">最近資料庫備份檔案</h3>
                <div className="max-h-40 overflow-auto">
                  <table className="w-full text-left">
                    <tbody className="divide-y divide-slate-100 font-mono text-[11px]">
                      {techInfo.backups.map((b) => (
                        <tr key={b.name}><td className="truncate py-1 pr-2">{b.name}</td><td className="whitespace-nowrap py-1 text-right">{(b.sizeBytes / 1024 / 1024).toFixed(2)} MB</td></tr>
                      ))}
                      {techInfo.backups.length === 0 ? <tr><td className="py-4 text-center text-slate-400">尚未找到備份檔</td></tr> : null}
                    </tbody>
                  </table>
                </div>
                <h3 className="mt-3 mb-1 text-sm font-bold text-slate-900">最近操作日誌 (`audit_logs`)</h3>
                <div className="max-h-32 overflow-auto space-y-1 text-[11px]">
                  {techInfo.recentLogs.map((l) => (
                    <div key={l.id} className="flex justify-between border-b border-slate-100 pb-0.5 font-mono">
                      <span className="truncate">{l.action} · {l.entityType}({l.entityId})</span>
                      <span className="ml-2 shrink-0 text-slate-400">{l.createdAtIso.slice(5, 16).replace("T", " ")}</span>
                    </div>
                  ))}
                </div>
              </section>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
