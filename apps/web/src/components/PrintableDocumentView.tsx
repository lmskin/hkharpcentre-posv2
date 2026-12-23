"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { PrintButton } from "@/components/PrintButton";
import { FormalInvoiceSheet } from "@/components/FormalInvoiceSheet";
import { HarpCentreLogo } from "@/components/LegacyIcons";
import {
  INVOICE_CURRENCIES,
  ReceiptPreview,
  type InvoiceCurrency,
  type ReceiptDetail,
} from "@/components/ReceiptPreview";
import { DeliverySetupDialog, getTodayHkt } from "@/components/DeliverySetupDialog";
import { BillAttachmentsModal } from "@/components/BillAttachmentsModal";
import { resolveReceiptTemplate } from "@/lib/receipt-template";

const INVOICE_TITLES = [
  "Invoice",
  "Receipt",
  "Harp Invoice",
  "Rental Invoice",
  "OnlineShop Order",
] as const;

export function PrintableDocumentView({ detail: initialDetail }: { detail: ReceiptDetail }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [detail, setDetail] = useState<ReceiptDetail>(initialDetail);
  const [format, setFormat] = useState<"a4" | "a5_harp" | "thermal" | "delivery">(
    searchParams?.get("format") === "thermal" ? "thermal" : "a4",
  );
  const [docTitle, setDocTitle] = useState<(typeof INVOICE_TITLES)[number]>("Invoice");
  const [currency, setCurrency] = useState<InvoiceCurrency>("HK");
  const [showCustomerAddress, setShowCustomerAddress] = useState(false);
  const [showDeliveryDlg, setShowDeliveryDlg] = useState(false);
  const [showAttachmentsDlg, setShowAttachmentsDlg] = useState(false);
  const { bill, lines } = detail;
  const tpl = resolveReceiptTemplate(detail.settings);
  const dlyDate = bill.delivery?.scheduledDate || bill.businessDate;
  const dlyPhone = bill.delivery?.recipientPhone || bill.customer?.phone || "";
  const dlyAddress = bill.delivery?.deliveryAddress || bill.customer?.address || "";

  useEffect(() => {
    if (searchParams?.get("autoprint") === "1" && typeof window !== "undefined") {
      const t = setTimeout(() => {
        try {
          window.print();
        } catch {
          // ignore headless print errors
        }
      }, 250);
      return () => clearTimeout(t);
    }
  }, [searchParams]);

  async function reloadDetail() {
    const res = await fetch(`/api/bills/${encodeURIComponent(bill.invoiceNo)}`);
    if (res.ok) {
      setDetail((await res.json()) as ReceiptDetail);
    }
    router.refresh();
  }

  return (
    <div className="mx-auto max-w-[210mm] print:mx-0 print:w-full print:max-w-none">
      <style media="print">{`
        @page {
          size: ${
            format === "a4"
              ? "A4 portrait"
              : format === "thermal"
                ? "80mm auto"
                : "A5 portrait"
          };
          margin: ${format === "thermal" ? "2mm" : format === "a4" ? "10mm" : "8mm"};
        }
      `}</style>
      <div
        data-testid="print-controls-toolbar"
        className="mb-5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-xs print:mb-0 print:hidden print-hide"
      >
        <div className="flex flex-wrap items-center gap-3">
          <Link href="/" className="text-xs font-medium text-slate-600 hover:text-slate-900 hover:underline">
            ← POS
          </Link>
          <span className="text-slate-300" aria-hidden="true">|</span>
          <Link href="/invoices" className="text-xs font-medium text-indigo-600 hover:underline">
            ← Back to Invoices &amp; AR
          </Link>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-slate-300 bg-slate-50 p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setFormat("a4")}
              className={`rounded-md px-3 py-1 font-medium ${
                format === "a4" ? "bg-slate-900 text-white" : "text-slate-700 hover:bg-slate-100"
              }`}
            >
              A4 Formal Invoice
            </button>
            <button
              type="button"
              onClick={() => setFormat("a5_harp")}
              className={`rounded-md px-3 py-1 font-medium ${
                format === "a5_harp" ? "bg-slate-900 text-white" : "text-slate-700 hover:bg-slate-100"
              }`}
            >
              A5 Invoice (Legacy)
            </button>
            <button
              type="button"
              onClick={() => setFormat("thermal")}
              className={`rounded-md px-3 py-1 font-medium ${
                format === "thermal" ? "bg-slate-900 text-white" : "text-slate-700 hover:bg-slate-100"
              }`}
            >
              80mm Thermal Receipt
            </button>
            <button
              type="button"
              onClick={() => setFormat("delivery")}
              className={`rounded-md px-3 py-1 font-medium ${
                format === "delivery" ? "bg-slate-900 text-white" : "text-slate-700 hover:bg-slate-100"
              }`}
            >
              Delivery Note (送貨單)
            </button>
          </div>
          {format !== "delivery" ? (
            <>
              <div className="inline-flex rounded-lg border border-slate-300 bg-slate-50 p-0.5 text-xs">
                {INVOICE_TITLES.map((titleOption) => (
                  <button
                    key={titleOption}
                    type="button"
                    onClick={() => setDocTitle(titleOption)}
                    className={`rounded-md px-2.5 py-1 font-medium ${
                      docTitle === titleOption ? "bg-indigo-700 text-white" : "text-slate-700 hover:bg-slate-100"
                    }`}
                  >
                    {titleOption}
                  </button>
                ))}
              </div>
              <div
                data-testid="invoice-currency-selector"
                className="inline-flex items-center rounded-lg border border-slate-300 bg-slate-50 p-0.5 text-xs"
              >
                <span className="px-2 font-medium text-slate-600">Currency:</span>
                {INVOICE_CURRENCIES.map((cur) => (
                  <button
                    key={cur}
                    type="button"
                    onClick={() => setCurrency(cur)}
                    className={`rounded-md px-2.5 py-1 font-medium ${
                      currency === cur ? "bg-emerald-700 text-white" : "text-slate-700 hover:bg-slate-100"
                    }`}
                  >
                    {cur}
                  </button>
                ))}
              </div>
              <button
                type="button"
                aria-pressed={showCustomerAddress}
                onClick={() => setShowCustomerAddress((prev) => !prev)}
                className={`rounded-lg border px-3 py-1.5 text-xs font-medium ${
                  showCustomerAddress
                    ? "border-indigo-700 bg-indigo-700 text-white"
                    : "border-slate-300 bg-slate-50 text-slate-700 hover:bg-slate-100"
                }`}
              >
                Show Address
              </button>
            </>
          ) : null}
          <button
            type="button"
            onClick={() => setShowDeliveryDlg(true)}
            className="rounded-lg border border-slate-300 bg-amber-50 px-3 py-1.5 text-xs font-medium text-amber-900 hover:bg-amber-100"
          >
            編輯送貨日期/地址
          </button>
          <button
            type="button"
            onClick={() => setShowAttachmentsDlg(true)}
            className="rounded-lg border border-slate-300 bg-sky-50 px-3 py-1.5 text-xs font-medium text-sky-900 hover:bg-sky-100"
          >
            單據附件影像
          </button>
          <PrintButton documentTitle={bill.invoiceNo} />
        </div>
      </div>

      {format === "delivery" ? (
        <div
          className="mx-auto flex w-[148mm] min-h-[210mm] flex-col border border-slate-300 bg-white p-6 text-[10pt] leading-snug text-black shadow-sm print:min-h-[191mm] print:w-full print:max-w-none print:border-0 print:p-0 print:shadow-none"
          style={{ fontFamily: "'Times New Roman', serif" }}
        >
          <div className="flex items-start justify-between gap-4">
            <HarpCentreLogo variant="invoice" testId="delivery-harp-logo" />
            <div className="text-right text-[8pt] leading-[1.35] text-black">
              {tpl.addressLines.map((line, i) => (
                <div key={i}>{line}</div>
              ))}
            </div>
          </div>
          <div className="mt-1 text-center text-[22pt] font-normal leading-tight">Delivery Note</div>
          <div className="mt-3 flex items-start justify-between gap-4 text-[10pt]">
            <div className="space-y-0.5">
              {bill.customer ? (
                <div>
                  <span className="font-bold">Customer: </span>
                  {bill.customer.nameEn || bill.customer.nameZh} ({bill.customer.legacyId})
                </div>
              ) : null}
            </div>
            <div className="space-y-0.5">
              <div><span className="inline-block w-20 font-bold">Bill No.:</span>{bill.invoiceNo}</div>
              <div><span className="inline-block w-20 font-bold">Date:</span>{bill.issuedAtIso.slice(0, 10).replaceAll("-", "/")}</div>
            </div>
          </div>

          <div className="my-3 border-t border-dashed border-black" />

          <div className="flex-1">
            {tpl.printerFlags.deliveryPrintItems ? (
            <table className="w-full border-collapse text-[10pt]">
              <thead>
                <tr className="border-b border-black text-left font-bold">
                  <th className="w-24 py-1">Prod Code</th>
                  <th className="py-1">Item Description</th>
                  <th className="py-1 text-right">Unit Price</th>
                  <th className="py-1 text-right">Qty</th>
                  <th className="py-1 text-right">Amt.</th>
                </tr>
              </thead>
              <tbody>
                {lines
                  .filter((l) => !l.cancelled && l.dk > 0)
                  .map((l) => (
                    <tr key={l.lineNo} className="align-top border-b border-slate-200">
                      <td className="py-1.5 font-mono text-[9.5pt]">{l.ubc || l.sku}</td>
                      <td className="py-1.5">
                        <div>{l.nameEn || l.nameZh}</div>
                        {l.colorName ? <div>{l.colorName}</div> : null}
                        {l.sizeName && l.sizeName !== "-" ? <div>{l.sizeName}</div> : null}
                        {l.notes ? <div className="whitespace-pre-wrap">{l.notes}</div> : null}
                        {l.serialNo ? <div>S/N : {l.serialNo}</div> : null}
                      </td>
                      <td className="py-1.5 text-right">-</td>
                      <td className="py-1.5 text-right font-mono">{l.quantity}</td>
                      <td className="py-1.5 text-right">-</td>
                    </tr>
                  ))}
              </tbody>
            </table>
            ) : null}
          </div>

          <div className="mt-auto pt-6 space-y-1 text-[10pt]">
            <div className="font-bold uppercase tracking-wide">DELIVERY REF:</div>
            <div className="grid grid-cols-[110px_1fr] gap-y-1">
              <span className="font-bold">Sales Memo:</span>
              <span className="font-mono">{bill.invoiceNo}</span>
              <span className="font-bold">Dly Date:</span>
              <span className="font-mono">{dlyDate.replaceAll("-", "/")}</span>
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
            </div>
          </div>

          <div className="mt-10 border-t border-black pt-3 text-[9.5pt]">
            {tpl.printerFlags.deliveryPrintSignature ? (
              <div className="flex justify-between">
                <span>Customer Signature / 客戶簽收：________________________</span>
                <span>Date / 日期：____________</span>
              </div>
            ) : null}
            <div className="mt-3 text-center text-[7.5pt] leading-[1.35] text-black">
              <div>{tpl.website} · {tpl.email}</div>
              <div>Tel: {tpl.tel}&nbsp;&nbsp;&nbsp;Whatsapp: {tpl.whatsapp}</div>
            </div>
          </div>
        </div>
      ) : format === "thermal" ? (
        <div className="mx-auto w-fit border border-slate-300 bg-white shadow-sm print:mx-0 print:w-full print:border-0 print:bg-transparent print:shadow-none">
          <ReceiptPreview
            detail={detail}
            docTitle={docTitle}
            currency={currency}
            printAdaptive
            printPaperSize="thermal80"
          />
        </div>
      ) : format === "a5_harp" ? (
        <FormalInvoiceSheet
          detail={detail}
          docTitle={docTitle}
          currency={currency}
          paperSize="a5"
          showCustomerAddress={showCustomerAddress}
        />
      ) : (
        <div className="mx-auto w-full max-w-[210mm] border border-slate-300 bg-white p-8 shadow-sm print:mx-0 print:w-full print:max-w-none print:border-0 print:p-0 print:shadow-none">
          <FormalInvoiceSheet
            detail={detail}
            docTitle={docTitle}
            currency={currency}
            paperSize="a4"
            showCustomerAddress={showCustomerAddress}
          />
        </div>
      )}

      {showDeliveryDlg ? (
        <DeliverySetupDialog
          invoiceNo={bill.invoiceNo}
          initialInfo={{
            enabled: true,
            scheduledDate: bill.delivery?.scheduledDate || getTodayHkt(),
            recipientPhone: dlyPhone,
            deliveryAddress: dlyAddress,
            remarks: bill.delivery?.remarks || "",
          }}
          customerPhone={bill.customer?.phone}
          customerAddress={bill.customer?.address}
          onClose={() => setShowDeliveryDlg(false)}
          onSaved={() => {
            setShowDeliveryDlg(false);
            void reloadDetail();
          }}
        />
      ) : null}
      {showAttachmentsDlg ? (
        <BillAttachmentsModal
          invoiceNo={bill.invoiceNo}
          onClose={() => setShowAttachmentsDlg(false)}
        />
      ) : null}
    </div>
  );
}
