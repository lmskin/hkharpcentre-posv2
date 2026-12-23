export interface ResolvedPrinterFlags {
  printCashier: boolean;
  printPointsDetail: boolean;
  printBarcode: boolean;
  barcodePosition: "TOP" | "BOTTOM";
  deliveryPrintSignature: boolean;
  deliveryPrintItems: boolean;
}

export interface ResolvedFxRates {
  HKD: number;
  RMB: number;
  USD: number;
}

export interface ResolvedReceiptTemplate {
  bankName: string;
  bankAddress: string;
  swiftCode: string;
  bankCode: string;
  beneficiaryName: string;
  beneficiaryAcct: string;
  fpsId: string;
  paymentTermsNote: string;
  shopDisplayName: string;
  tel: string;
  whatsapp: string;
  addressLines: string[];
  termsLines: string[];
  website: string;
  email: string;
  messageToCustomerZh: string;
  messageToCustomerEn: string;
  fxRates: ResolvedFxRates;
  printerFlags: ResolvedPrinterFlags;
}

export const DEFAULT_RECEIPT_TEMPLATE_RAW = {
  bankName: "Hang Seng Bank LTD",
  bankAddress: "Head Office. 83 Des Voeux RoadCentral. H.K.",
  swiftCode: "HASE HKHH",
  bankCode: "024",
  beneficiaryName: "Hong Kong Harp Centre Ltd.",
  beneficiaryAcct: "395-417017-883",
  tel: "25293039",
  whatsapp: "9438 9605",
  addressLines: "2016,2/F\nUnited Center\n95 Queensway, Admiralty\nHong Kong",
  termsLines:
    "In case of disputes, Hong Kong Harp Centre reserves the right to make the final decision.\nAll payment non-refundable\nFull payment must settled before delivery",
  website: "www.hkHarpCentre.com",
  email: "HongKongHarpCentre@gmail.com",
} as const;

const PLACEHOLDER_RE = /configure in|configure live account/i;

function nonPlaceholder(val: unknown): string {
  if (typeof val !== "string") return "";
  const trimmed = val.trim();
  if (!trimmed || PLACEHOLDER_RE.test(trimmed)) return "";
  return trimmed;
}

function splitLines(raw: string | undefined, fallback: string): string[] {
  const src = raw?.trim() ? raw : fallback;
  return src
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function resolveReceiptTemplate(
  settings?: Record<string, Record<string, unknown>>,
): ResolvedReceiptTemplate {
  const rt = (settings?.receipt_template ?? {}) as Record<string, string | undefined>;
  const ep = (settings?.erun_pos_params ?? {}) as Record<string, string | undefined>;
  const sp = (settings?.shop_profile ?? {}) as Record<string, string | undefined>;
  const inst = (settings?.invoice_payment_instructions ?? {}) as Record<string, unknown>;
  const useInst = inst.updatedFromUi === true;

  const printersRaw = (settings?.printers ?? {}) as Record<string, unknown>;
  const adv = (printersRaw.advancedSettings ?? {}) as Record<string, unknown>;
  const dtl = (printersRaw.detailSettings ?? {}) as Record<string, unknown>;
  const det = (printersRaw.details ?? {}) as Record<string, unknown>;

  const instBank = useInst ? nonPlaceholder(inst.bankName) : "";
  const instPayee = useInst ? nonPlaceholder(inst.payeeName) : "";
  const instAcct = useInst ? nonPlaceholder(inst.accountNumber) : "";
  const instFps = useInst ? nonPlaceholder(inst.fpsId) : "";
  const instNote = useInst ? nonPlaceholder(inst.paymentTermsNote) : "";
  const rawFx = (settings?.fx_rates ?? {}) as { RMB?: unknown; USD?: unknown };
  const rmbRate = Number(rawFx.RMB);
  const usdRate = Number(rawFx.USD);

  return {
    bankName: instBank || rt.bankName?.trim() || DEFAULT_RECEIPT_TEMPLATE_RAW.bankName,
    bankAddress: rt.bankAddress?.trim() || DEFAULT_RECEIPT_TEMPLATE_RAW.bankAddress,
    swiftCode: rt.swiftCode?.trim() || DEFAULT_RECEIPT_TEMPLATE_RAW.swiftCode,
    bankCode: rt.bankCode?.trim() || DEFAULT_RECEIPT_TEMPLATE_RAW.bankCode,
    beneficiaryName: instPayee || rt.beneficiaryName?.trim() || DEFAULT_RECEIPT_TEMPLATE_RAW.beneficiaryName,
    beneficiaryAcct: instAcct || rt.beneficiaryAcct?.trim() || DEFAULT_RECEIPT_TEMPLATE_RAW.beneficiaryAcct,
    fpsId: instFps || rt.fpsId?.trim() || "",
    paymentTermsNote: instNote || rt.paymentTermsNote?.trim() || "",
    shopDisplayName: sp.displayName?.trim() || sp.nameEn?.trim() || "Hong Kong Harp Centre",
    tel: rt.tel?.trim() || sp.phone?.trim() || DEFAULT_RECEIPT_TEMPLATE_RAW.tel,
    whatsapp: rt.whatsapp?.trim() || DEFAULT_RECEIPT_TEMPLATE_RAW.whatsapp,
    addressLines: splitLines(rt.addressLines || sp.address, DEFAULT_RECEIPT_TEMPLATE_RAW.addressLines),
    termsLines: splitLines(rt.termsLines, DEFAULT_RECEIPT_TEMPLATE_RAW.termsLines),
    website: rt.website?.trim() || DEFAULT_RECEIPT_TEMPLATE_RAW.website,
    email: rt.email?.trim() || DEFAULT_RECEIPT_TEMPLATE_RAW.email,
    messageToCustomerZh: ep.messageToCustomerZh?.trim() || "歡迎再次光臨",
    messageToCustomerEn: ep.messageToCustomerEn?.trim() || "Thank you for your purchase",
    fxRates: {
      HKD: 1,
      RMB: Number.isFinite(rmbRate) && rmbRate > 0 ? rmbRate : 0.92,
      USD: Number.isFinite(usdRate) && usdRate > 0 ? usdRate : 0.1285,
    },
    printerFlags: {
      printCashier: adv.printCashier === true,
      printPointsDetail: adv.printPointsDetail === true || det.printBonusDetail === true,
      printBarcode: adv.printBarcode !== false,
      barcodePosition: adv.barcodePosition === "TOP" ? "TOP" : "BOTTOM",
      deliveryPrintSignature:
        dtl.deliveryPrintSignature !== undefined
          ? dtl.deliveryPrintSignature !== false
          : det.prtDlySignature !== false,
      deliveryPrintItems: dtl.deliveryPrintItems !== false,
    },
  };
}
