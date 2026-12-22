export interface ResolvedReceiptTemplate {
  bankName: string;
  bankAddress: string;
  swiftCode: string;
  bankCode: string;
  beneficiaryName: string;
  beneficiaryAcct: string;
  tel: string;
  whatsapp: string;
  addressLines: string[];
  termsLines: string[];
  website: string;
  email: string;
  messageToCustomerZh: string;
  messageToCustomerEn: string;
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

  return {
    bankName: rt.bankName?.trim() || DEFAULT_RECEIPT_TEMPLATE_RAW.bankName,
    bankAddress: rt.bankAddress?.trim() || DEFAULT_RECEIPT_TEMPLATE_RAW.bankAddress,
    swiftCode: rt.swiftCode?.trim() || DEFAULT_RECEIPT_TEMPLATE_RAW.swiftCode,
    bankCode: rt.bankCode?.trim() || DEFAULT_RECEIPT_TEMPLATE_RAW.bankCode,
    beneficiaryName: rt.beneficiaryName?.trim() || DEFAULT_RECEIPT_TEMPLATE_RAW.beneficiaryName,
    beneficiaryAcct: rt.beneficiaryAcct?.trim() || DEFAULT_RECEIPT_TEMPLATE_RAW.beneficiaryAcct,
    tel: rt.tel?.trim() || sp.phone?.trim() || DEFAULT_RECEIPT_TEMPLATE_RAW.tel,
    whatsapp: rt.whatsapp?.trim() || DEFAULT_RECEIPT_TEMPLATE_RAW.whatsapp,
    addressLines: splitLines(rt.addressLines, DEFAULT_RECEIPT_TEMPLATE_RAW.addressLines),
    termsLines: splitLines(rt.termsLines, DEFAULT_RECEIPT_TEMPLATE_RAW.termsLines),
    website: rt.website?.trim() || DEFAULT_RECEIPT_TEMPLATE_RAW.website,
    email: rt.email?.trim() || DEFAULT_RECEIPT_TEMPLATE_RAW.email,
    messageToCustomerZh: ep.messageToCustomerZh?.trim() || "歡迎再次光臨",
    messageToCustomerEn: ep.messageToCustomerEn?.trim() || "Thank you for your purchase",
  };
}
