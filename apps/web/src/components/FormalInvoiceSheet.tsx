import { HarpCentreLogo } from "@/components/LegacyIcons";
import {
  INVOICE_CURRENCY_META,
  type InvoiceCurrency,
  type ReceiptDetail,
} from "@/components/ReceiptPreview";
import { resolveReceiptTemplate } from "@/lib/receipt-template";

const TENDER_LABELS_EN: Record<string, string> = {
  CASH: "Cash",
  OCTOPUS: "Octopus",
  VISA: "Visa",
  MASTERCARD: "MasterCard",
  UNIONPAY: "UnionPay",
  BANK_XFER: "Bank Transfer",
  AMEX: "American Express",
  CHEQUE: "Cheque",
  ALIPAY: "Alipay",
  WECHAT_PAY: "WeChat Pay",
};

function formatInvoiceAmt(amount: number): string {
  const fixed2 = amount.toFixed(2);
  return fixed2.endsWith("0") ? amount.toFixed(1) : fixed2;
}

function formatInvoiceQty(qty: number): string {
  if (Math.abs(qty - Math.round(qty)) < 0.0001) {
    return String(Math.round(qty));
  }
  return formatInvoiceAmt(qty);
}

function formatDiscountPct(rate: number): string {
  const pct = (rate * 100).toFixed(2).replace(/\.?0+$/, "");
  return `-${pct}%`;
}

function formatHktDateParts(iso: string): { dateSlash: string; timeHm: string } {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    return { dateSlash: iso.slice(0, 10).replaceAll("-", "/"), timeHm: "" };
  }
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Hong_Kong",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(d);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? "";
  const hour = get("hour") === "24" ? "00" : get("hour");
  return {
    dateSlash: `${get("year")}/${get("month")}/${get("day")}`,
    timeHm: `${hour}:${get("minute")}`,
  };
}

export function FormalInvoiceSheet({
  detail,
  docTitle = "Invoice",
  currency = "HK",
  paperSize = "a4",
  printAdaptive = false,
  showCustomerAddress = false,
  embeddedPreview = false,
  compact = false,
  suppressTestIds = false,
}: {
  detail: ReceiptDetail;
  docTitle?: string;
  currency?: InvoiceCurrency;
  paperSize?: "auto" | "a4" | "a5";
  printAdaptive?: boolean;
  showCustomerAddress?: boolean;
  embeddedPreview?: boolean;
  compact?: boolean;
  suppressTestIds?: boolean;
}) {
  const { bill, lines, payments } = detail;
  const tpl = resolveReceiptTemplate(detail.settings);
  const curMeta = INVOICE_CURRENCY_META[currency];
  const fxRate = currency === "RMB" ? tpl.fxRates.RMB : currency === "USD" ? tpl.fxRates.USD : 1;
  const fmtCurAmt = (amountHkd: number) => formatInvoiceAmt(Number((amountHkd * fxRate).toFixed(2)));
  const isA5 = paperSize === "a5";
  const isCompact = embeddedPreview && compact;
  const printPaperClass =
    paperSize === "a5" ? "pos-print-a5" : paperSize === "auto" ? "pos-print-auto" : "pos-print-a4";

  const issuedParts = formatHktDateParts(bill.issuedAtIso);
  const issuedDisplay = issuedParts.timeHm
    ? `${issuedParts.dateSlash} ${issuedParts.timeHm}`
    : issuedParts.dateSlash;

  const dkPositiveLines = lines.filter((l) => l.dk > 0);
  const activeLines = dkPositiveLines.filter((l) => !l.cancelled);
  const printableLines = activeLines.length > 0 ? activeLines : dkPositiveLines;
  const totalQty = activeLines.reduce((sum, l) => sum + l.quantity, 0);

  const isCancelled =
    ["cancelled", "voided"].includes((bill.status ?? "").toLowerCase()) ||
    bill.paymentStatus === "voided";
  const isFullPaid =
    !isCancelled &&
    (bill.paymentStatus === "paid" ||
      (bill.balanceDueHkd <= 0.005 && (bill.paidAmountHkd > 0 || bill.status !== "held")));
  const isPartialPaid =
    !isCancelled && !isFullPaid && bill.paidAmountHkd > 0.005;

  const tenderStatusLabel = isCancelled
    ? "** Cancelled **"
    : isFullPaid
      ? "** Fully Paid **"
      : isPartialPaid
        ? "** Deposit Paid **"
        : "** Unpaid **";

  const billBusinessDateSlash = bill.businessDate.replaceAll("-", "/");
  const showDepositSection =
    payments.length > 0 &&
    (Boolean(bill.isDepositOrder) ||
      bill.docType === "SALES_INVOICE" ||
      bill.paymentStatus === "partial" ||
      payments.some((p) => {
        const pDate = formatHktDateParts(p.paidAtIso).dateSlash;
        return pDate !== billBusinessDateSlash || Boolean(p.referenceNo);
      }));

  const staffName = bill.staffName || payments[0]?.staffName || "";
  const customerDisplay = bill.customer
    ? `${bill.customer.nameEn || bill.customer.nameZh} (${bill.customer.legacyId})`
    : "";

  const deliveryRefNo = bill.delivery
    ? (bill.delivery.deliveryNo || bill.invoiceNo).replace(/^DLY-/, "")
    : "";
  const deliveryCode = bill.delivery?.deliveryStatus === "delivered" ? "D6" : "D0";
  const deliveryDateLabel = bill.delivery?.scheduledDate
    ? bill.delivery.scheduledDate.replaceAll("-", "/")
    : "T.B.C.";
  const deliveryModeLabel = bill.delivery?.deliveryAddress
    ? "Deliver"
    : "Shop  Deliver";
  const deliveryExtraParts = bill.delivery
    ? [
        bill.delivery.recipientPhone ? `Tel: ${bill.delivery.recipientPhone}` : "",
        bill.delivery.deliveryAddress ? `Addr: ${bill.delivery.deliveryAddress}` : "",
        bill.delivery.remarks ? `Remarks: ${bill.delivery.remarks}` : "",
      ].filter(Boolean)
    : [];

  return (
    <div
      data-testid={suppressTestIds ? undefined : "formal-invoice-sheet"}
      className={`mx-auto flex flex-col bg-white text-black ${
        isCompact
          ? "w-full min-h-[420px] border border-slate-200 p-2.5 text-[7pt] leading-[1.3] shadow-xs"
          : embeddedPreview
            ? isA5
              ? "w-full max-w-[148mm] min-h-[520px] border border-slate-200 p-5 text-[8.5pt] leading-[1.32] shadow-xs"
              : "w-full min-h-[560px] border border-slate-200 p-6 text-[10pt] leading-[1.35] shadow-xs"
            : isA5
              ? "w-[148mm] min-h-[190mm] border border-slate-300 p-5 text-[8.5pt] leading-[1.32] shadow-sm print:w-full print:min-h-[190mm] print:border-0 print:p-0 print:shadow-none"
              : "w-full min-h-[268mm] text-[10pt] leading-[1.35] print:w-full print:min-h-[268mm] print:p-0"
      } ${
        printAdaptive ? `pos-adaptive-print-doc pos-print-sheet pos-print-formal ${printPaperClass}` : ""
      }`}
      style={{ fontFamily: "'Times New Roman', 'PMingLiU', Georgia, serif" }}
    >
      {/* Header: 5cm x 3cm Logo + Top-Right Address + Centered Title + Customer/Meta Row */}
      <div className="pos-print-header">
        <div className={`flex items-start justify-between ${isCompact ? "gap-2" : "gap-4"}`}>
          <HarpCentreLogo
            variant={isCompact ? "invoice-compact" : "invoice"}
            testId={suppressTestIds ? "" : undefined}
          />
          <div
            className={`text-right leading-[1.35] text-black ${
              isCompact ? "text-[6.5pt] leading-[1.28]" : isA5 ? "text-[8pt]" : "text-[9.5pt]"
            }`}
          >
            {tpl.addressLines.map((line, i) => (
              <div key={i}>{line}</div>
            ))}
          </div>
        </div>

        <h1
          data-testid={suppressTestIds ? undefined : "invoice-doc-heading"}
          className={`pos-print-title mt-1 text-center font-normal leading-tight text-black ${
            isCompact ? "text-[14pt]" : isA5 ? "text-[18pt]" : "text-[22pt]"
          }`}
        >
          {docTitle}
        </h1>

        <div
          className={`pos-print-meta flex items-start justify-between ${
            isCompact
              ? "mt-2 gap-2 pb-2 text-[7pt]"
              : isA5
                ? "mt-5 gap-4 pb-4 text-[8.5pt]"
                : "mt-5 gap-4 pb-4 text-[9.5pt]"
          }`}
        >
          <div className={`grid min-w-0 grid-cols-[auto_1fr] gap-y-0.5 ${isCompact ? "gap-x-2" : "gap-x-8"}`}>
            <span>Customer:</span>
            <div className="min-w-0">
              <div>{customerDisplay}</div>
              {showCustomerAddress && bill.customer?.address ? (
                <div className="mt-0.5 whitespace-pre-wrap text-[#222]">
                  {bill.customer.address}
                </div>
              ) : null}
            </div>
          </div>
          <div className={`grid shrink-0 grid-cols-[auto_auto] gap-y-0.5 ${isCompact ? "gap-x-2" : "gap-x-8"}`}>
            <span>Invoice:</span>
            <span>{bill.invoiceNo}</span>
            <span>Date:</span>
            <span>{issuedDisplay}</span>
          </div>
        </div>
      </div>

      {/* Body: 6-Column Items Table + Deposit Paid + Delivery Order */}
      <div className={`pos-print-body flex-1 border-t border-black ${isCompact ? "pt-1.5" : "pt-3"}`}>
        <table
          data-testid={suppressTestIds ? undefined : "invoice-items-table"}
          className={`w-full border-collapse text-black ${
            isCompact ? "text-[6.5pt]" : isA5 ? "text-[8pt]" : "text-[9.5pt]"
          }`}
        >
          <thead>
            <tr className="text-left font-bold">
              <th
                className={`pb-1 font-bold ${
                  isCompact ? "w-[18%] pr-1" : isA5 ? "w-[18%] pr-2" : "w-[17%] pr-2"
                }`}
              >
                Prod Code
              </th>
              <th
                className={`pb-1 font-bold ${
                  isCompact ? "w-[36%] pr-1" : isA5 ? "w-[41%] pr-2" : "w-[43%] pr-2"
                }`}
              >
                Item Description
              </th>
              <th
                className={`pb-1 text-right font-bold whitespace-nowrap ${
                  isCompact ? "w-[13%] pr-1" : "w-[12%] pr-2"
                }`}
              >
                Unit Price
              </th>
              <th
                className={`pb-1 text-right font-bold whitespace-nowrap ${
                  isCompact ? "w-[11%] pr-1" : "w-[10%] pr-2"
                }`}
              >
                Discount
              </th>
              <th
                className={`pb-1 text-right font-bold whitespace-nowrap ${
                  isCompact ? "w-[8%] pr-1" : "w-[7%] pr-2"
                }`}
              >
                Qty
              </th>
              <th
                className={`pb-1 text-right font-bold whitespace-nowrap ${
                  isCompact ? "w-[14%]" : isA5 ? "w-[12%]" : "w-[11%]"
                }`}
              >
                Amt.
              </th>
            </tr>
          </thead>
          <tbody>
            {printableLines.map((line) => {
              const discountDisplay =
                line.discountRate > 0.000001
                  ? formatDiscountPct(line.discountRate)
                  : (line.lineDiscountAmountHkd ?? 0) > 0.005
                    ? `-${fmtCurAmt(line.lineDiscountAmountHkd!)}`
                    : "";
              const cellPad = isCompact ? "py-1 pr-1" : "py-1.5 pr-2";
              return (
                <tr
                  key={line.lineNo}
                  className={`align-top ${line.cancelled ? "text-[#999] line-through" : ""}`}
                >
                  <td className={`${cellPad} whitespace-nowrap`}>{line.ubc || line.sku}</td>
                  <td className={cellPad}>
                    <div>
                      {line.nameEn || line.nameZh}
                      {line.colorName ? <span className="ml-1">({line.colorName})</span> : null}
                    </div>
                    {line.sizeName && line.sizeName !== "-" ? (
                      <div>{line.sizeName}</div>
                    ) : null}
                    {line.serialNo ? <div>S/N: {line.serialNo}</div> : null}
                    {line.notes ? (
                      <div className="whitespace-pre-wrap">{line.notes}</div>
                    ) : null}
                  </td>
                  <td className={`${cellPad} text-right whitespace-nowrap`}>
                    {fmtCurAmt(line.unitPriceHkd)}
                  </td>
                  <td className={`${cellPad} text-right whitespace-nowrap`}>
                    {discountDisplay}
                  </td>
                  <td className={`${cellPad} text-right whitespace-nowrap`}>
                    {formatInvoiceQty(line.quantity)}
                  </td>
                  <td className={`${isCompact ? "py-1" : "py-1.5"} text-right whitespace-nowrap`}>
                    {fmtCurAmt(line.lineTotalHkd)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>

        {showDepositSection ? (
          <div
            className={
              isCompact ? "mt-2 text-[6.5pt]" : isA5 ? "mt-4 text-[8pt]" : "mt-4 text-[9.5pt]"
            }
          >
            <div className="font-bold">Deposit Paid:</div>
            <div className={`mt-0.5 space-y-0.5 ${isCompact ? "pl-3" : "pl-6"}`}>
              {payments.map((p, idx) => {
                const pDate = formatHktDateParts(p.paidAtIso).dateSlash;
                const methodName =
                  p.payMethodNameEn || TENDER_LABELS_EN[p.tenderCode] || p.tenderCode;
                const refSuffix = p.referenceNo
                  ? ` (${p.referenceNo})`
                  : p.cardLast4
                    ? ` (****${p.cardLast4})`
                    : "";
                return (
                  <div
                    key={`${p.id ?? idx}-${p.tenderCode}`}
                    className={`flex items-baseline ${isCompact ? "gap-2.5" : "gap-8"}`}
                  >
                    <span className={`shrink-0 whitespace-nowrap ${isCompact ? "w-[48px]" : "w-[74px]"}`}>
                      {pDate}
                    </span>
                    <span className={isCompact ? "min-w-0 flex-1" : "min-w-[130px] shrink-0"}>
                      {methodName}
                      {refSuffix}
                    </span>
                    <span className="text-right tabular-nums">
                      {`${curMeta.subSymbol}${fmtCurAmt(p.amountHkd)}`}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        ) : null}

        {bill.delivery ? (
          <div
            className={
              isCompact ? "mt-2 text-[6.5pt]" : isA5 ? "mt-3 text-[8pt]" : "mt-3 text-[9.5pt]"
            }
          >
            <div className="font-bold">Delivery Order:</div>
            <div className={`mt-0.5 space-y-0.5 ${isCompact ? "pl-3" : "pl-6"}`}>
              <div className="whitespace-pre-wrap">
                {`${deliveryCode}  ${deliveryRefNo}  Qty:${formatInvoiceQty(totalQty)}  ${deliveryDateLabel}  ${deliveryModeLabel}`}
              </div>
              {deliveryExtraParts.length > 0 ? (
                <div className="whitespace-pre-wrap text-[#222]">
                  {deliveryExtraParts.join(" · ")}
                </div>
              ) : null}
            </div>
          </div>
        ) : null}

        {bill.notes ? (
          <div
            className={`whitespace-pre-wrap ${
              isCompact ? "mt-2 text-[6.5pt]" : isA5 ? "mt-3 text-[8pt]" : "mt-3 text-[9.5pt]"
            }`}
          >
            <span className="font-bold">Remarks: </span>
            {bill.notes}
          </div>
        ) : null}
      </div>

      {/* Footer: Totals Summary + Bank Details + Terms/Staff + Contact */}
      <div className="pos-print-footer mt-auto break-inside-avoid border-t border-black pt-2">
        <div
          className={`flex items-start justify-between ${
            isCompact
              ? "gap-2 text-[6.8pt]"
              : isA5
                ? "gap-4 text-[8.5pt]"
                : "gap-4 text-[10pt]"
          }`}
        >
          {/* Left: Tender + status + deposit/payment breakdown */}
          <div className="min-w-0 flex-1">
            <div className={`flex flex-wrap items-baseline ${isCompact ? "gap-x-2" : "gap-6"}`}>
              <span>Tender</span>
              <span>{tenderStatusLabel}</span>
            </div>
            <div className={`mt-0.5 space-y-0.5 ${isCompact ? "pl-1.5" : "pl-3"}`}>
              {showDepositSection ? (
                bill.paidAmountHkd > 0.005 ? (
                  <div className={`flex items-baseline ${isCompact ? "gap-2" : "gap-6"}`}>
                    <span>Deposit</span>
                    <span className="tabular-nums">
                      {`${curMeta.subSymbol}${fmtCurAmt(bill.paidAmountHkd)}`}
                    </span>
                  </div>
                ) : null
              ) : (
                payments.map((p, idx) => {
                  const methodName =
                    p.payMethodNameEn || TENDER_LABELS_EN[p.tenderCode] || p.tenderCode;
                  const refSuffix = p.referenceNo
                    ? ` (${p.referenceNo})`
                    : p.cardLast4
                      ? ` (****${p.cardLast4})`
                      : "";
                  return (
                    <div
                      key={`tender-${p.id ?? idx}-${p.tenderCode}`}
                      className={`flex items-baseline ${isCompact ? "gap-2" : "gap-6"}`}
                    >
                      <span>
                        {methodName}
                        {refSuffix}
                      </span>
                      <span className="tabular-nums">
                        {`${curMeta.subSymbol}${fmtCurAmt(p.amountHkd)}`}
                      </span>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Middle: Total Qty */}
          <div className="shrink-0 whitespace-nowrap">
            {`Total Qty: ${formatInvoiceQty(totalQty)}`}
          </div>

          {/* Right: Subtotal / Discount / Total / Deposit / Balance */}
          <div
            data-testid={suppressTestIds ? undefined : "invoice-totals-summary"}
            className={`grid shrink-0 grid-cols-[auto_auto] gap-y-0.5 text-left ${
              isCompact ? "gap-x-2" : "gap-x-6"
            }`}
          >
            <span>Subtotal:</span>
            <span className="text-right tabular-nums">
              {`${curMeta.subSymbol}${fmtCurAmt(bill.grossAmountHkd)}`}
            </span>
            <span>Discount:</span>
            <span className="text-right tabular-nums">
              {bill.discountAmountHkd > 0.005
                ? `-${curMeta.subSymbol}${fmtCurAmt(bill.discountAmountHkd)}`
                : `${curMeta.subSymbol}0.0`}
            </span>
            <span className="font-bold">Total:</span>
            <span
              data-testid={suppressTestIds ? undefined : "invoice-total-value"}
              className="text-right font-bold tabular-nums"
            >
              {`${curMeta.totalPrefix}${fmtCurAmt(bill.netAmountHkd)}`}
            </span>
            <span>Deposit:</span>
            <span className="text-right tabular-nums">
              {`${curMeta.subSymbol}${fmtCurAmt(bill.paidAmountHkd)}`}
            </span>
            <span>Balance:</span>
            <span className="text-right tabular-nums">
              {`${curMeta.subSymbol}${fmtCurAmt(bill.balanceDueHkd)}`}
            </span>
            {currency !== "HK" ? (
              <>
                <span className={isCompact ? "text-[6pt] text-[#555]" : "text-[8pt] text-[#555]"}>
                  FX Rate:
                </span>
                <span
                  className={`text-right tabular-nums ${
                    isCompact ? "text-[6pt] text-[#555]" : "text-[8pt] text-[#555]"
                  }`}
                >
                  {`1 HKD = ${fxRate} ${currency}`}
                </span>
              </>
            ) : null}
          </div>
        </div>

        {/* Bank Details */}
        <div
          className={`text-black ${
            isCompact
              ? "mt-3 space-y-0.5 text-[6.5pt] leading-[1.28]"
              : isA5
                ? "mt-7 space-y-1 text-[7.5pt] leading-[1.3]"
                : "mt-7 space-y-1 text-[8.5pt] leading-[1.35]"
          }`}
        >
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
        </div>

        {/* Terms & Staff */}
        <div
          className={`flex items-start justify-between text-black ${
            isCompact
              ? "mt-2 gap-2 text-[6.5pt] leading-[1.3]"
              : isA5
                ? "mt-3 gap-4 text-[7.5pt] leading-[1.35]"
                : "mt-3 gap-4 text-[8.5pt] leading-[1.4]"
          }`}
        >
          <div>
            {tpl.termsLines.map((line, i) => (
              <div key={i} className={i === 0 ? "" : isCompact ? "pl-6" : "pl-11"}>
                {i === 0 ? `Terms: ${line}` : line}
              </div>
            ))}
          </div>
          <div
            className={`flex shrink-0 items-baseline whitespace-nowrap ${
              isCompact ? "gap-2 pt-1" : "gap-8 pt-2"
            }`}
          >
            <span>Staff:</span>
            <span className={`text-left ${isCompact ? "min-w-[32px]" : "min-w-[60px]"}`}>
              {staffName}
            </span>
          </div>
        </div>

        {/* Centered Contact Footer */}
        <div
          className={`text-center text-black ${
            isCompact
              ? "mt-2 text-[6.5pt] leading-[1.3]"
              : isA5
                ? "mt-3 text-[7.5pt] leading-[1.35]"
                : "mt-3 text-[8.5pt] leading-[1.4]"
          }`}
        >
          <div>{tpl.website}</div>
          <div>{tpl.email}</div>
          <div>Tel: {tpl.tel}&nbsp;&nbsp;&nbsp;Whatsapp: {tpl.whatsapp}</div>
        </div>
      </div>
    </div>
  );
}
