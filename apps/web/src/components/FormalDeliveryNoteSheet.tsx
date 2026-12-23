import { HarpCentreLogo } from "@/components/LegacyIcons";
import type { ReceiptDetail } from "@/components/ReceiptPreview";
import { resolveReceiptTemplate } from "@/lib/receipt-template";

function formatDeliveryStatusZh(status: string | null | undefined): string {
  if (status === "delivered") return "已提貨";
  if (status === "rejected") return "已拒收";
  if (status === "problem") return "問題單";
  return "待提貨";
}

export function FormalDeliveryNoteSheet({
  detail,
  paperSize = "a5",
  printAdaptive = false,
  embeddedPreview = false,
  compact = false,
  suppressTestIds = false,
}: {
  detail: ReceiptDetail;
  paperSize?: "auto" | "a4" | "a5";
  printAdaptive?: boolean;
  embeddedPreview?: boolean;
  compact?: boolean;
  suppressTestIds?: boolean;
}) {
  const { bill, lines } = detail;
  const tpl = resolveReceiptTemplate(detail.settings);
  const isA5 = paperSize === "a5";
  const isCompact = embeddedPreview && compact;
  const printPaperClass =
    paperSize === "a5" ? "pos-print-a5" : paperSize === "auto" ? "pos-print-auto" : "pos-print-a4";

  const dlyDate = (bill.delivery?.scheduledDate || bill.businessDate).replaceAll("-", "/");
  const dlyPhone = bill.delivery?.recipientPhone || bill.customer?.phone || "";
  const dlyAddress = bill.delivery?.deliveryAddress || bill.customer?.address || "";
  const pickupStatus = formatDeliveryStatusZh(bill.delivery?.deliveryStatus ?? bill.deliveryStatus);
  const printableLines = lines.filter((l) => !l.cancelled && l.dk > 0);

  return (
    <div
      data-testid={suppressTestIds ? undefined : "formal-delivery-note-sheet"}
      className={`mx-auto flex flex-col bg-white text-black ${
        isCompact
          ? "w-full min-h-[420px] border border-slate-200 p-2.5 text-[7pt] leading-[1.3] shadow-xs"
          : embeddedPreview
            ? isA5
              ? "w-full max-w-[148mm] min-h-[520px] border border-slate-200 p-5 text-[8.5pt] leading-[1.32] shadow-xs"
              : "w-full min-h-[560px] border border-slate-200 p-6 text-[10pt] leading-[1.35] shadow-xs"
            : isA5
              ? "w-[148mm] min-h-[190mm] border border-slate-300 p-6 text-[10pt] leading-snug shadow-sm print:w-full print:min-h-[190mm] print:max-w-none print:border-0 print:p-0 print:shadow-none"
              : "w-full min-h-[268mm] text-[10pt] leading-[1.35] print:w-full print:min-h-[268mm] print:p-0"
      } ${
        printAdaptive ? `pos-adaptive-print-doc pos-print-sheet pos-print-formal ${printPaperClass}` : ""
      }`}
      style={{ fontFamily: "'Times New Roman', 'PMingLiU', Georgia, serif" }}
    >
      <div className="pos-print-header">
        <div className={`flex items-start justify-between ${isCompact ? "gap-2" : "gap-4"}`}>
          <HarpCentreLogo
            variant={isCompact ? "invoice-compact" : "invoice"}
            testId={suppressTestIds ? "" : "delivery-harp-logo"}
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
          className={`pos-print-title mt-1 text-center font-normal leading-tight text-black ${
            isCompact ? "text-[14pt]" : isA5 ? "text-[20pt]" : "text-[22pt]"
          }`}
        >
          Delivery Note
        </h1>

        <div
          className={`pos-print-meta flex items-start justify-between ${
            isCompact ? "mt-2 gap-2 text-[7pt]" : "mt-3 gap-4 text-[10pt]"
          }`}
        >
          <div className="min-w-0 space-y-0.5">
            {bill.customer ? (
              <div>
                <span className="font-bold">Customer: </span>
                {bill.customer.nameEn || bill.customer.nameZh} ({bill.customer.legacyId})
              </div>
            ) : null}
          </div>
          <div className="shrink-0 space-y-0.5">
            <div>
              <span className={`inline-block font-bold ${isCompact ? "w-12" : "w-20"}`}>Bill No.:</span>
              {bill.invoiceNo}
            </div>
            <div>
              <span className={`inline-block font-bold ${isCompact ? "w-12" : "w-20"}`}>Date:</span>
              {bill.issuedAtIso.slice(0, 10).replaceAll("-", "/")}
            </div>
          </div>
        </div>
      </div>

      <div className={`border-t border-dashed border-black ${isCompact ? "my-2" : "my-3"}`} />

      <div className="pos-print-body flex-1">
        {tpl.printerFlags.deliveryPrintItems ? (
          <table className={`w-full border-collapse text-black ${isCompact ? "text-[6.5pt]" : "text-[10pt]"}`}>
            <thead>
              <tr className="border-b border-black text-left font-bold">
                <th className={`py-1 ${isCompact ? "w-[22%] pr-1" : "w-24 pr-2"}`}>Prod Code</th>
                <th className={`py-1 ${isCompact ? "pr-1" : "pr-2"}`}>Item Description</th>
                <th className={`py-1 text-right whitespace-nowrap ${isCompact ? "pr-1" : "pr-2"}`}>Unit Price</th>
                <th className={`py-1 text-right whitespace-nowrap ${isCompact ? "pr-1" : "pr-2"}`}>Qty</th>
                <th className="py-1 text-right whitespace-nowrap">Amt.</th>
              </tr>
            </thead>
            <tbody>
              {printableLines.map((l) => (
                <tr key={l.lineNo} className="align-top border-b border-slate-200">
                  <td className={`${isCompact ? "py-1 pr-1" : "py-1.5 pr-2"} font-mono whitespace-nowrap`}>
                    {l.ubc || l.sku}
                  </td>
                  <td className={isCompact ? "py-1 pr-1" : "py-1.5 pr-2"}>
                    <div>{l.nameEn || l.nameZh}</div>
                    {l.colorName ? <div>{l.colorName}</div> : null}
                    {l.sizeName && l.sizeName !== "-" ? <div>{l.sizeName}</div> : null}
                    {l.notes ? <div className="whitespace-pre-wrap">{l.notes}</div> : null}
                    {l.serialNo ? <div>S/N : {l.serialNo}</div> : null}
                  </td>
                  <td className={`${isCompact ? "py-1 pr-1" : "py-1.5 pr-2"} text-right`}>-</td>
                  <td className={`${isCompact ? "py-1 pr-1" : "py-1.5 pr-2"} text-right font-mono`}>{l.quantity}</td>
                  <td className={`${isCompact ? "py-1" : "py-1.5"} text-right`}>-</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
      </div>

      <div className="pos-print-footer mt-auto break-inside-avoid">
        <div className={`${isCompact ? "pt-3 space-y-0.5 text-[7pt]" : "pt-6 space-y-1 text-[10pt]"}`}>
          <div className="font-bold uppercase tracking-wide">DELIVERY REF:</div>
          <div className={`grid gap-y-0.5 ${isCompact ? "grid-cols-[72px_1fr]" : "grid-cols-[110px_1fr] gap-y-1"}`}>
            <span className="font-bold">Sales Memo:</span>
            <span className="font-mono">{bill.invoiceNo}</span>
            <span className="font-bold">Dly Date:</span>
            <span className="font-mono">{dlyDate}</span>
            <span className="font-bold">Tel:</span>
            <span className="font-mono">{dlyPhone || "-"}</span>
            <span className="font-bold">Addr:</span>
            <span className="whitespace-pre-wrap">{dlyAddress || "-"}</span>
            {bill.delivery?.remarks ? (
              <>
                <span className="font-bold">Remarks:</span>
                <span className="whitespace-pre-wrap">{bill.delivery.remarks}</span>
              </>
            ) : null}
            <span className="font-bold">Status:</span>
            <span>提貨狀態：{pickupStatus}</span>
          </div>
        </div>

        <div className={`border-t border-black ${isCompact ? "mt-4 pt-2 text-[6.8pt]" : "mt-10 pt-3 text-[9.5pt]"}`}>
          {tpl.printerFlags.deliveryPrintSignature ? (
            <div className="flex flex-wrap justify-between gap-2">
              <span>
                {isCompact
                  ? "Signature / 簽收：____________"
                  : "Customer Signature / 客戶簽收：________________________"}
              </span>
              <span>{isCompact ? "Date / 日期：________" : "Date / 日期：____________"}</span>
            </div>
          ) : null}
          <div
            className={`text-center text-black ${
              isCompact ? "mt-2 text-[6.5pt] leading-[1.3]" : "mt-3 text-[8pt] leading-[1.4]"
            }`}
          >
            <div>{tpl.website}</div>
            <div>{tpl.email}</div>
            <div>Tel: {tpl.tel}&nbsp;&nbsp;&nbsp;Whatsapp: {tpl.whatsapp}</div>
          </div>
        </div>
      </div>
    </div>
  );
}
