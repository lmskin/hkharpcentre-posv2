import { HarpCentreLogo } from "@/components/LegacyIcons";
import {
  INVOICE_CURRENCY_META,
  type InvoiceCurrency,
  type ReceiptDetail,
} from "@/components/ReceiptPreview";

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
}: {
  detail: ReceiptDetail;
  docTitle?: string;
  currency?: InvoiceCurrency;
  paperSize?: "a4" | "a5";
  printAdaptive?: boolean;
  showCustomerAddress?: boolean;
}) {
  const { bill, lines, payments } = detail;
  const curMeta = INVOICE_CURRENCY_META[currency];
  const isA5 = paperSize === "a5";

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
      data-testid="formal-invoice-sheet"
      className={`mx-auto flex flex-col bg-white text-black ${
        isA5
          ? "w-[148mm] min-h-[190mm] border border-slate-300 p-5 text-[8.5pt] leading-[1.32] print:w-full print:min-h-[190mm] print:border-0 print:p-0"
          : "w-full min-h-[268mm] text-[10pt] leading-[1.35] print:w-full print:min-h-[268mm] print:p-0"
      } ${
        printAdaptive
          ? `pos-adaptive-print-doc pos-print-sheet ${isA5 ? "pos-print-a5" : "pos-print-a4"}`
          : ""
      }`}
      style={{ fontFamily: "'Times New Roman', 'PMingLiU', Georgia, serif" }}
    >
      {/* Header: 5cm x 3cm Logo + Top-Right Address + Centered Title + Customer/Meta Row */}
      <div className="pos-print-header">
        <div className="flex items-start justify-between gap-4">
          <HarpCentreLogo variant="invoice" />
          <div className={`text-right leading-[1.35] text-black ${isA5 ? "text-[8pt]" : "text-[9.5pt]"}`}>
            {(() => {
              const rt = (detail.settings?.receipt_template ?? {}) as Record<string, string | undefined>;
              const addrLines = rt.addressLines
                ? rt.addressLines.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
                : ["2016,2/F", "United Center", "95 Queensway, Admiralty", "Hong Kong"];
              return addrLines.map((line, i) => <div key={i}>{line}</div>);
            })()}
          </div>
        </div>

        <h1
          data-testid="invoice-doc-heading"
          className={`pos-print-title mt-1 text-center font-normal leading-tight text-black ${
            isA5 ? "text-[18pt]" : "text-[22pt]"
          }`}
        >
          {docTitle}
        </h1>

        <div
          className={`pos-print-meta mt-5 flex items-start justify-between gap-4 pb-4 ${
            isA5 ? "text-[8.5pt]" : "text-[9.5pt]"
          }`}
        >
          <div className="grid grid-cols-[auto_1fr] gap-x-8 gap-y-0.5">
            <span>Customer:</span>
            <div>
              <div>{customerDisplay}</div>
              {showCustomerAddress && bill.customer?.address ? (
                <div className="mt-0.5 whitespace-pre-wrap text-[#222]">
                  {bill.customer.address}
                </div>
              ) : null}
            </div>
          </div>
          <div className="grid grid-cols-[auto_auto] gap-x-8 gap-y-0.5">
            <span>Invoice:</span>
            <span>{bill.invoiceNo}</span>
            <span>Date:</span>
            <span>{issuedDisplay}</span>
          </div>
        </div>
      </div>

      {/* Body: 6-Column Items Table + Deposit Paid + Delivery Order */}
      <div className="pos-print-body flex-1 border-t border-black pt-3">
        <table
          data-testid="invoice-items-table"
          className={`w-full border-collapse text-black ${isA5 ? "text-[8pt]" : "text-[9.5pt]"}`}
        >
          <thead>
            <tr className="text-left font-bold">
              <th className={`pb-1 pr-2 font-bold ${isA5 ? "w-[18%]" : "w-[17%]"}`}>Prod Code</th>
              <th className={`pb-1 pr-2 font-bold ${isA5 ? "w-[41%]" : "w-[43%]"}`}>Item Description</th>
              <th className={`pb-1 pr-2 text-right font-bold whitespace-nowrap ${isA5 ? "w-[12%]" : "w-[12%]"}`}>
                Unit Price
              </th>
              <th className={`pb-1 pr-2 text-right font-bold whitespace-nowrap ${isA5 ? "w-[10%]" : "w-[10%]"}`}>
                Discount
              </th>
              <th className={`pb-1 pr-2 text-right font-bold whitespace-nowrap ${isA5 ? "w-[7%]" : "w-[7%]"}`}>
                Qty
              </th>
              <th className={`pb-1 text-right font-bold whitespace-nowrap ${isA5 ? "w-[12%]" : "w-[11%]"}`}>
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
                    ? `-${formatInvoiceAmt(line.lineDiscountAmountHkd!)}`
                    : "";
              return (
                <tr
                  key={line.lineNo}
                  className={`align-top ${line.cancelled ? "text-[#999] line-through" : ""}`}
                >
                  <td className="py-1.5 pr-2 whitespace-nowrap">{line.ubc || line.sku}</td>
                  <td className="py-1.5 pr-2">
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
                  <td className="py-1.5 pr-2 text-right whitespace-nowrap">
                    {formatInvoiceAmt(line.unitPriceHkd)}
                  </td>
                  <td className="py-1.5 pr-2 text-right whitespace-nowrap">
                    {discountDisplay}
                  </td>
                  <td className="py-1.5 pr-2 text-right whitespace-nowrap">
                    {formatInvoiceQty(line.quantity)}
                  </td>
                  <td className="py-1.5 text-right whitespace-nowrap">
                    {formatInvoiceAmt(line.lineTotalHkd)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>

        {showDepositSection ? (
          <div className={`mt-4 ${isA5 ? "text-[8pt]" : "text-[9.5pt]"}`}>
            <div className="font-bold">Deposit Paid:</div>
            <div className="mt-0.5 space-y-0.5 pl-6">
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
                    className="flex items-baseline gap-8"
                  >
                    <span className="w-[74px] shrink-0 whitespace-nowrap">{pDate}</span>
                    <span className="min-w-[130px] shrink-0">
                      {methodName}
                      {refSuffix}
                    </span>
                    <span className="text-right tabular-nums">
                      {formatInvoiceAmt(p.amountHkd)}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        ) : null}

        {bill.delivery ? (
          <div className={`mt-3 ${isA5 ? "text-[8pt]" : "text-[9.5pt]"}`}>
            <div className="font-bold">Delivery Order:</div>
            <div className="mt-0.5 space-y-0.5 pl-6">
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
          <div className={`mt-3 whitespace-pre-wrap ${isA5 ? "text-[8pt]" : "text-[9.5pt]"}`}>
            <span className="font-bold">Remarks: </span>
            {bill.notes}
          </div>
        ) : null}
      </div>

      {/* Footer: Totals Summary + Bank Details + Terms/Staff + Contact */}
      <div className="pos-print-footer mt-auto break-inside-avoid border-t border-black pt-2">
        <div
          className={`flex items-start justify-between gap-4 ${
            isA5 ? "text-[8.5pt]" : "text-[10pt]"
          }`}
        >
          {/* Left: Tender + status + deposit/payment breakdown */}
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline gap-6">
              <span>Tender</span>
              <span>{tenderStatusLabel}</span>
            </div>
            <div className="mt-0.5 space-y-0.5 pl-3">
              {showDepositSection ? (
                bill.paidAmountHkd > 0.005 ? (
                  <div className="flex items-baseline gap-6">
                    <span>Deposit</span>
                    <span className="tabular-nums">
                      {`${curMeta.subSymbol}${formatInvoiceAmt(bill.paidAmountHkd)}`}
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
                      className="flex items-baseline gap-6"
                    >
                      <span>
                        {methodName}
                        {refSuffix}
                      </span>
                      <span className="tabular-nums">
                        {`${curMeta.subSymbol}${formatInvoiceAmt(p.amountHkd)}`}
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
            data-testid="invoice-totals-summary"
            className="grid shrink-0 grid-cols-[auto_auto] gap-x-6 gap-y-0.5 text-left"
          >
            <span>Subtotal:</span>
            <span className="text-right tabular-nums">
              {`${curMeta.subSymbol}${formatInvoiceAmt(bill.grossAmountHkd)}`}
            </span>
            <span>Discount:</span>
            <span className="text-right tabular-nums">
              {bill.discountAmountHkd > 0.005
                ? `-${curMeta.subSymbol}${formatInvoiceAmt(bill.discountAmountHkd)}`
                : `${curMeta.subSymbol}0.0`}
            </span>
            <span className="font-bold">Total:</span>
            <span data-testid="invoice-total-value" className="text-right font-bold tabular-nums">
              {`${curMeta.totalPrefix}${formatInvoiceAmt(bill.netAmountHkd)}`}
            </span>
            <span>Deposit:</span>
            <span className="text-right tabular-nums">
              {`${curMeta.subSymbol}${formatInvoiceAmt(bill.paidAmountHkd)}`}
            </span>
            <span>Balance:</span>
            <span className="text-right tabular-nums">
              {`${curMeta.subSymbol}${formatInvoiceAmt(bill.balanceDueHkd)}`}
            </span>
          </div>
        </div>

        {(() => {
          const rt = (detail.settings?.receipt_template ?? {}) as Record<string, string | undefined>;
          const bankName = rt.bankName?.trim() || "Hang Seng Bank LTD";
          const bankAddress = rt.bankAddress?.trim() || "Head Office. 83 Des Voeux RoadCentral. H.K.";
          const swiftCode = rt.swiftCode?.trim() || "HASE HKHH";
          const bankCode = rt.bankCode?.trim() || "024";
          const beneficiaryName = rt.beneficiaryName?.trim() || "Hong Kong Harp Centre Ltd.";
          const beneficiaryAcct = rt.beneficiaryAcct?.trim() || "395-417017-883";
          const termsLines = rt.termsLines
            ? rt.termsLines.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
            : [
                "In case of disputes, Hong Kong Harp Centre reserves the right to make the final decision.",
                "All payment non-refundable",
                "Full payment must settled before delivery",
              ];
          const website = rt.website?.trim() || "www.hkHarpCentre.com";
          const email = rt.email?.trim() || "HongKongHarpCentre@gmail.com";
          const tel = rt.tel?.trim() || "25293039";
          const whatsapp = rt.whatsapp?.trim() || "9438 9605";
          return (
            <>
              {/* Bank Details */}
              <div
                className={`mt-7 space-y-1 text-black ${
                  isA5 ? "text-[7.5pt] leading-[1.3]" : "text-[8.5pt] leading-[1.35]"
                }`}
              >
                <div>Bank Name: {bankName}</div>
                <div>Bank Address: {bankAddress}</div>
                <div>Swift Code: {swiftCode}</div>
                <div>Bank Code: {bankCode}</div>
                <div>Beneficiary A/C Name: {beneficiaryName}</div>
                <div>Beneficiary A/C No.: {beneficiaryAcct}</div>
              </div>

              {/* Terms & Staff */}
              <div
                className={`mt-3 flex items-start justify-between gap-4 text-black ${
                  isA5 ? "text-[7.5pt] leading-[1.35]" : "text-[8.5pt] leading-[1.4]"
                }`}
              >
                <div>
                  {termsLines.map((line, i) => (
                    <div key={i} className={i === 0 ? "" : "pl-11"}>
                      {i === 0 ? `Terms: ${line}` : line}
                    </div>
                  ))}
                </div>
                <div className="flex shrink-0 items-baseline gap-8 whitespace-nowrap pt-2">
                  <span>Staff:</span>
                  <span className="min-w-[60px] text-left">{staffName}</span>
                </div>
              </div>

              {/* Centered Contact Footer */}
              <div
                className={`mt-3 text-center text-black ${
                  isA5 ? "text-[7.5pt] leading-[1.35]" : "text-[8.5pt] leading-[1.4]"
                }`}
              >
                <div>{website}</div>
                <div>{email}</div>
                <div>Tel: {tel}&nbsp;&nbsp;&nbsp;Whatsapp: {whatsapp}</div>
              </div>
            </>
          );
        })()}
      </div>
    </div>
  );
}
