import { formatHkd } from "@hkharp/domain/money";
import { HarpCentreLogo } from "@/components/LegacyIcons";
import { resolveReceiptTemplate } from "@/lib/receipt-template";

export const INVOICE_CURRENCIES = ["HK", "RMB", "USD"] as const;
export type InvoiceCurrency = (typeof INVOICE_CURRENCIES)[number];

export const INVOICE_CURRENCY_META: Record<
  InvoiceCurrency,
  { label: string; totalPrefix: string; subSymbol: string }
> = {
  HK: { label: "HK", totalPrefix: "HK $", subSymbol: "$" },
  RMB: { label: "RMB", totalPrefix: "RMB ¥", subSymbol: "¥" },
  USD: { label: "USD", totalPrefix: "USD $", subSymbol: "$" },
};

export interface ReceiptDetail {
  bill: {
    invoiceNo: string;
    docType: string;
    status: string;
    paymentStatus: string;
    businessDate: string;
    grossAmountHkd: number;
    discountAmountHkd: number;
    netAmountHkd: number;
    paidAmountHkd: number;
    balanceDueHkd: number;
    issuedAtIso: string;
    paidAtIso?: string;
    notes: string | null;
    staffName?: string;
    isDepositOrder?: boolean;
    deliveryStatus: string | null;
    delivery?: {
      deliveryNo?: string | null;
      deliveryStatus: string;
      scheduledDate: string | null;
      deliveredDate?: string | null;
      recipientPhone: string;
      deliveryAddress: string;
      remarks: string;
    } | null;
    customer: {
      id?: number;
      legacyId: string;
      nameZh: string;
      nameEn: string;
      phone: string;
      address?: string;
      pointsBalance?: number;
    } | null;
  };
  lines: Array<{
    lineNo: number;
    sku: string;
    ubc?: string;
    colorName?: string;
    sizeName?: string;
    nameZh: string;
    nameEn: string;
    categoryC1: number;
    quantity: number;
    unitPriceHkd: number;
    discountRate: number;
    lineDiscountAmountHkd?: number;
    lineTotalHkd: number;
    cancelled: boolean;
    dk: number;
    notes?: string;
    serialNo?: string;
  }>;
  payments: Array<{
    id?: number;
    tenderCode: string;
    payMethodNameZh?: string;
    payMethodNameEn?: string;
    legacyPm?: number | null;
    amountHkd: number;
    paidAtIso: string;
    staffName?: string;
    approvalCode: string | null;
    cardLast4: string | null;
    referenceNo: string | null;
    remarks?: string;
  }>;
  settings: Record<string, Record<string, unknown>>;
}

const DOC_LABELS_TC: Record<string, string> = {
  RETAIL_SALE: "零售銷售",
  SALES_INVOICE: "銷售發票",
  SALES_RETURN: "退貨",
  PETTY_PAYOUT: "Petty Cash",
  GOODS_RECEIPT: "到貨",
  PURCHASE_RETURN: "退貨確認",
  STOCK_TRANSFER_OUT: "轉出",
  STOCK_TRANSFER_IN: "轉入",
  WRITE_OFF: "報銷",
  STOCK_ADJUSTMENT: "調整",
  STOCKTAKE: "盤點",
  CRM_POINT_TXN: "積分調整",
};

const DOC_LABELS_EN: Record<string, string> = {
  RETAIL_SALE: "Retail Sale",
  SALES_INVOICE: "Sales Invoice",
  SALES_RETURN: "Sales Return",
  PETTY_PAYOUT: "Petty Cash",
  GOODS_RECEIPT: "Goods Receipt",
  PURCHASE_RETURN: "Purchase Return",
  STOCK_TRANSFER_OUT: "Transfer Out",
  STOCK_TRANSFER_IN: "Transfer In",
  WRITE_OFF: "Write-off",
  STOCK_ADJUSTMENT: "Stock Adjustment",
  STOCKTAKE: "Stocktake",
  CRM_POINT_TXN: "CRM Point Txn",
};

function formatDeliveryStatusLabel(status: string | null | undefined, lang: "TC" | "EN") {
  if (lang === "EN") {
    if (status === "delivered") return "Delivered";
    if (status === "rejected") return "Rejected";
    if (status === "problem") return "Problem";
    return "Pending Delivery";
  }
  if (status === "delivered") return "已提貨";
  if (status === "rejected") return "已拒收";
  if (status === "problem") return "問題單";
  return "待提貨";
}

export function ReceiptPreview({
  detail,
  deliveryNoteMode = false,
  lang = "TC",
  docTitle = "Invoice",
  currency = "HK",
  printAdaptive = false,
  fluid = false,
  printPaperSize = "auto",
}: {
  detail: ReceiptDetail;
  deliveryNoteMode?: boolean;
  lang?: "TC" | "EN";
  docTitle?: string;
  currency?: InvoiceCurrency;
  printAdaptive?: boolean;
  fluid?: boolean;
  printPaperSize?: "auto" | "a4" | "a5" | "thermal80";
}) {
  const { bill } = detail;
  const tpl = resolveReceiptTemplate(detail.settings);
  const isEn = lang === "EN";
  const curMeta = INVOICE_CURRENCY_META[currency];
  const formatCurSub = (amount: number) =>
    currency === "HK" ? formatHkd(amount) : `${curMeta.subSymbol}${amount.toLocaleString("en-HK", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const formatCurTotal = (amount: number) =>
    `${curMeta.totalPrefix}${amount.toLocaleString("en-HK", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const issuedAt = new Date(bill.issuedAtIso).toLocaleString(isEn ? "en-HK" : "zh-HK", {
    timeZone: "Asia/Hong_Kong",
    hour12: false,
  });
  const displayLines = detail.lines.filter((l) => l.dk > 0);
  const totalQty = displayLines.filter((l) => !l.cancelled).reduce((s, l) => s + l.quantity, 0);
  const docLabels = isEn ? DOC_LABELS_EN : DOC_LABELS_TC;
  const isCancelled =
    ["cancelled", "voided"].includes((bill.status ?? "").toLowerCase()) ||
    bill.paymentStatus === "voided";
  const isFullPaid =
    !isCancelled &&
    (bill.paymentStatus === "paid" ||
      (bill.balanceDueHkd <= 0.005 && (bill.paidAmountHkd > 0 || bill.status !== "held")));

  return (
    <div
      className={`mx-auto flex flex-col bg-white text-black shadow-sm print:shadow-none ${
        fluid
          ? "min-h-full w-full max-w-[680px] p-5 text-[12px] leading-[1.5]"
          : "min-h-full w-[310px] p-4 text-[11px] leading-[1.45]"
      } ${
        printAdaptive
          ? printPaperSize === "thermal80"
            ? "pos-adaptive-print-doc pos-print-thermal"
            : printPaperSize === "a5"
              ? "pos-adaptive-print-doc pos-print-sheet pos-print-a5"
              : printPaperSize === "a4"
                ? "pos-adaptive-print-doc pos-print-sheet pos-print-a4"
                : "pos-adaptive-print-doc pos-print-sheet pos-print-auto"
          : "print:min-h-0"
      }`}
      style={{ fontFamily: "'Times New Roman', 'PMingLiU', serif" }}
    >
      <div className="pos-print-header">
        <div className="flex items-start justify-between gap-2">
          <HarpCentreLogo variant={fluid ? "invoice" : "compact"} testId="" />
          <div className={`text-right leading-tight text-black ${fluid ? "text-[10px]" : "text-[8.5px]"}`}>
            {tpl.addressLines.map((line, i) => (
              <div key={i}>{line}</div>
            ))}
          </div>
        </div>
        <div className={`pos-print-title mt-1 text-right font-serif leading-none ${fluid ? "text-[26px]" : "text-[20px]"}`}>
          {deliveryNoteMode ? "Delivery Note" : docTitle}
        </div>

        <div className={`pos-print-meta mt-2 border-t border-black pt-1.5 font-mono ${fluid ? "text-[11px]" : "text-[10px]"}`}>
          <div className="flex justify-between">
            <span>{docLabels[bill.docType] ?? bill.docType}</span>
            <span>{bill.invoiceNo}</span>
          </div>
          {bill.customer ? (
            <div className={`mt-1 font-sans ${fluid ? "text-[12px]" : "text-[11px]"}`}>
              <div>
                {isEn ? "Customer: " : "客戶："}
                {isEn ? bill.customer.nameEn || bill.customer.nameZh : bill.customer.nameZh || bill.customer.nameEn} ({bill.customer.legacyId})
              </div>
              {bill.customer.address ? (
                <div className={`text-[#333] ${fluid ? "text-[11px]" : "text-[10px]"}`}>
                  {isEn ? "Address: " : "地址："}
                  {bill.customer.address}
                </div>
              ) : null}
            </div>
          ) : null}
          <div className={`mt-0.5 text-[#444] ${fluid ? "text-[11px]" : "text-[10px]"}`}>
            {isEn ? "Date: " : "日期："}
            {issuedAt}
          </div>
          {tpl.printerFlags.printCashier && bill.staffName ? (
            <div className={`text-[#444] ${fluid ? "text-[11px]" : "text-[10px]"}`}>
              {isEn ? "Cashier: " : "收銀員："}
              {bill.staffName}
            </div>
          ) : null}
          {tpl.printerFlags.printPointsDetail && bill.customer && bill.customer.pointsBalance !== undefined ? (
            <div className={`text-[#444] ${fluid ? "text-[11px]" : "text-[10px]"}`}>
              {isEn ? "Points Balance: " : "積分結餘："}
              {bill.customer.pointsBalance}
            </div>
          ) : null}
          {tpl.printerFlags.printBarcode && tpl.printerFlags.barcodePosition === "TOP" ? (
            <div className="mt-1">
              <div
                className="pos-print-barcode h-8 w-full"
                style={{
                  background: "repeating-linear-gradient(90deg,#000 0,#000 2px,#fff 2px,#fff 4px,#000 4px,#000 5px,#fff 5px,#fff 8px)",
                }}
              />
              <div className="mt-0.5 text-center font-mono text-[9px] tracking-[0.18em]">{bill.invoiceNo}</div>
            </div>
          ) : null}
        </div>
      </div>

      <div className="my-2 border-t border-black" />

      <div className="pos-print-body flex-1">
        {(!deliveryNoteMode || tpl.printerFlags.deliveryPrintItems) ? (
        <table className={`pos-print-table pos-print-thermal-table w-full border-collapse ${fluid ? "text-[12px]" : "text-[11px]"}`}>
        <thead>
          <tr className="text-left font-bold">
            <th className="w-20 pb-1 font-bold">{isEn ? "Code" : "貨碼"}</th>
            <th className="pb-1 font-bold">{isEn ? "Item" : "貨品"}</th>
            <th className="pb-1 text-right font-bold">{isEn ? "Amt." : "金額"}</th>
          </tr>
        </thead>
        <tbody>
          {displayLines.map((line) => {
            const pctLabel =
              line.discountRate > 0.000001
                ? `-${Number((line.discountRate * 100).toFixed(2))}%`
                : null;
            return (
            <tr
              key={line.lineNo}
              className={`align-top ${line.cancelled ? "text-[#c00000] line-through" : ""}`}
            >
              <td className="pr-1 font-mono text-[10px]">{line.ubc || line.sku}</td>
              <td className="pr-1">
                <div>
                  {isEn ? line.nameEn || line.nameZh : line.nameZh || line.nameEn}
                  {line.colorName ? <span className="ml-1 text-[10px] text-[#444]">({line.colorName})</span> : null}
                </div>
                {line.sizeName && line.sizeName !== "-" ? (
                  <div className="text-[10px] text-[#333]">{line.sizeName}</div>
                ) : null}
                {line.serialNo ? (
                  <div className="font-mono text-[10px] text-[#222]">S/N: {line.serialNo}</div>
                ) : null}
                {line.notes ? (
                  <div className="whitespace-pre-wrap font-sans text-[10px] text-[#222]">{line.notes}</div>
                ) : null}
                <div className="font-mono text-[10px] text-[#555]">
                  Qty:{line.quantity} @ {formatCurSub(line.unitPriceHkd)}
                  {pctLabel ? <span className="ml-1">({pctLabel})</span> : null}
                </div>
              </td>
              <td className="text-right font-mono">{formatCurSub(line.lineTotalHkd)}</td>
            </tr>
            );
          })}
        </tbody>
      </table>
        ) : null}

      {deliveryNoteMode ? (
        <div className="mt-3 border-t border-dashed border-black pt-2 text-[10px]">
          <div className="font-bold">{isEn ? "Delivery Info:" : "送貨資料："}</div>
          <div>
            {isEn ? "Sales Memo: " : "銷售單號："}
            {bill.invoiceNo}
          </div>
          <div>
            {isEn ? "Delivery Date: " : "送貨日期："}
            {bill.delivery?.scheduledDate || bill.businessDate}
          </div>
          {(bill.delivery?.recipientPhone || bill.customer?.phone) ? (
            <div>
              {isEn ? "Tel: " : "電話："}
              {bill.delivery?.recipientPhone || bill.customer?.phone}
            </div>
          ) : null}
          {(bill.delivery?.deliveryAddress || bill.customer?.address) ? (
            <div className="whitespace-pre-wrap">
              {isEn ? "Address: " : "地址："}
              {bill.delivery?.deliveryAddress || bill.customer?.address}
            </div>
          ) : null}
          {bill.delivery?.remarks ? (
            <div>
              {isEn ? "Delivery Remarks: " : "送貨備註："}
              {bill.delivery.remarks}
            </div>
          ) : null}
          <div>
            {isEn ? "Pickup Status: " : "提貨狀態："}
            {formatDeliveryStatusLabel(bill.delivery?.deliveryStatus ?? bill.deliveryStatus, lang)}
          </div>
          {tpl.printerFlags.deliveryPrintSignature ? (
            <div className="mt-3 pt-2 border-t border-dotted border-black">
              {isEn ? "Signature: ____________________" : "客戶簽收：____________________"}
            </div>
          ) : null}
        </div>
      ) : null}

      </div>

      <div className="pos-print-footer mt-auto">
        <div className="my-2 border-t border-black" />

        <div className={`flex items-center justify-between ${fluid ? "text-[12px]" : "text-[11px]"}`}>
        <span>{isEn ? "Payment" : "客付"}</span>
        <span className="font-bold text-[#c00000]">
          {deliveryNoteMode
            ? bill.deliveryStatus === "delivered"
              ? isEn ? "** Delivered **" : "** 已收 **"
              : isEn ? "** Pending **" : "** 待送 **"
            : isCancelled
              ? isEn ? "** Cancelled **" : "** 已取消 **"
              : isFullPaid
                ? isEn ? "** Paid in Full **" : "** 全數付清 **"
                : isEn ? "** On Hold / Deposit **" : "** 留單 **"}
        </span>
        <span>
          {isEn ? "Qty: " : "數量: "}
          {totalQty}
        </span>
      </div>

      {!deliveryNoteMode ? (
        <div className="mt-1 space-y-0.5 font-mono text-[10px]">
          <div className="flex justify-between">
            <span>{isEn ? "Subtotal" : "金額"}</span>
            <span>{formatCurSub(bill.grossAmountHkd)}</span>
          </div>
          {bill.discountAmountHkd > 0 ? (
            <div className="flex justify-between">
              <span>{isEn ? "Discount" : "折扣"}</span>
              <span>-{formatCurSub(bill.discountAmountHkd)}</span>
            </div>
          ) : null}
          <div className="pos-print-total flex justify-between text-[12px] font-bold">
            <span>{isEn ? "Total" : "總計"}</span>
            <span>{formatCurTotal(bill.netAmountHkd)}</span>
          </div>
          {detail.payments.map((payment, index) => (
            <div key={`${payment.tenderCode}-${index}`} className="flex justify-between">
              <span>{payment.tenderCode}</span>
              <span>{formatCurSub(payment.amountHkd)}</span>
            </div>
          ))}
          {bill.balanceDueHkd > 0 ? (
            <div className="flex justify-between text-[#c00000]">
              <span>{isEn ? "Balance Due" : "未付餘額"}</span>
              <span>{formatCurSub(bill.balanceDueHkd)}</span>
            </div>
          ) : null}
          {bill.deliveryStatus ? (
            <div className="font-sans">
              {isEn ? "Pickup Status: " : "提貨狀態："}
              {formatDeliveryStatusLabel(bill.deliveryStatus, lang)}
            </div>
          ) : null}
        </div>
      ) : null}

      {bill.notes ? (
        <div className="mt-1 whitespace-pre-wrap font-sans text-[10px]">
          {isEn ? "Remarks: " : "備註："}
          {bill.notes}
        </div>
      ) : null}

      <div className="my-2 border-t border-black" />
      <div className="text-[9.5px] leading-snug">
        <div>Bank Name: {tpl.bankName}</div>
        <div>Bank Address: {tpl.bankAddress}</div>
        <div>Swift Code: {tpl.swiftCode}</div>
        <div>Bank Code: {tpl.bankCode}</div>
        <div>Beneficiary A/C Name: {tpl.beneficiaryName}</div>
        <div>
          Beneficiary A/C No.: {tpl.beneficiaryAcct}
          {tpl.fpsId ? ` · FPS ID: ${tpl.fpsId}` : ""}
        </div>
        {tpl.paymentTermsNote ? <div>Payment Note: {tpl.paymentTermsNote}</div> : null}
        {tpl.termsLines.length > 0 ? (
          <div className="mt-1 space-y-0.5 text-[8.5px] leading-tight">
            {tpl.termsLines.map((line, i) => (
              <div key={i}>{i === 0 ? `Terms: ${line}` : line}</div>
            ))}
          </div>
        ) : null}
        <div className="mt-1 text-center text-[9px] leading-tight">
          <div>{tpl.website} · {tpl.email}</div>
          <div>Tel: {tpl.tel} · Whatsapp: {tpl.whatsapp}</div>
        </div>
        <div className="mt-0.5 text-center text-[10px]">
          {isEn ? tpl.messageToCustomerEn : `${tpl.messageToCustomerZh} · ${tpl.messageToCustomerEn}`}
        </div>
        {tpl.printerFlags.printBarcode && tpl.printerFlags.barcodePosition === "BOTTOM" ? (
          <>
            <div
              className="pos-print-barcode mt-2 h-10 w-full"
              style={{
                background: "repeating-linear-gradient(90deg,#000 0,#000 2px,#fff 2px,#fff 4px,#000 4px,#000 5px,#fff 5px,#fff 8px)",
              }}
            />
            <div className="mt-1 text-center font-mono tracking-[0.22em]">{bill.invoiceNo}</div>
          </>
        ) : null}
      </div>
      </div>
    </div>
  );
}
