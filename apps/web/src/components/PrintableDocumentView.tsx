"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { PrintButton } from "@/components/PrintButton";
import { FormalDeliveryNoteSheet } from "@/components/FormalDeliveryNoteSheet";
import { FormalInvoiceSheet } from "@/components/FormalInvoiceSheet";
import {
  INVOICE_CURRENCIES,
  ReceiptPreview,
  type InvoiceCurrency,
  type ReceiptDetail,
} from "@/components/ReceiptPreview";
import { DeliverySetupDialog, getTodayHkt } from "@/components/DeliverySetupDialog";
import { BillAttachmentsModal } from "@/components/BillAttachmentsModal";

const INVOICE_TITLES = [
  "Invoice",
  "Receipt",
  "Harp Invoice",
  "Rental Invoice",
  "OnlineShop Order",
] as const;

type PrintFormat = "a4" | "a5_harp" | "thermal" | "delivery";

function resolveInitialFormat(raw: string | null | undefined): PrintFormat {
  if (raw === "a4" || raw === "a5_harp" || raw === "thermal" || raw === "delivery") {
    return raw;
  }
  if (raw === "a5") return "a5_harp";
  if (raw === "thermal80") return "thermal";
  return "a4";
}

function resolveInitialTitle(raw: string | null | undefined): (typeof INVOICE_TITLES)[number] {
  if (raw && (INVOICE_TITLES as readonly string[]).includes(raw)) {
    return raw as (typeof INVOICE_TITLES)[number];
  }
  return "Invoice";
}

function resolveInitialCurrency(raw: string | null | undefined): InvoiceCurrency {
  if (raw && (INVOICE_CURRENCIES as readonly string[]).includes(raw)) {
    return raw as InvoiceCurrency;
  }
  return "HK";
}

export function PrintableDocumentView({ detail: initialDetail }: { detail: ReceiptDetail }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [detail, setDetail] = useState<ReceiptDetail>(initialDetail);
  const [format, setFormat] = useState<PrintFormat>(() =>
    resolveInitialFormat(searchParams?.get("format")),
  );
  const [docTitle, setDocTitle] = useState<(typeof INVOICE_TITLES)[number]>(() =>
    resolveInitialTitle(searchParams?.get("title")),
  );
  const [currency, setCurrency] = useState<InvoiceCurrency>(() =>
    resolveInitialCurrency(searchParams?.get("currency")),
  );
  const [showCustomerAddress, setShowCustomerAddress] = useState(
    () => searchParams?.get("showAddress") === "1",
  );
  const [showDeliveryDlg, setShowDeliveryDlg] = useState(false);
  const [showAttachmentsDlg, setShowAttachmentsDlg] = useState(false);
  const { bill } = detail;
  const dlyPhone = bill.delivery?.recipientPhone || bill.customer?.phone || "";
  const dlyAddress = bill.delivery?.deliveryAddress || bill.customer?.address || "";

  useEffect(() => {
    if (searchParams?.get("autoprint") === "1" && typeof window !== "undefined") {
      const t = setTimeout(() => {
        const prevTitle = document.title;
        document.title = bill.invoiceNo;
        const restore = () => {
          document.title = prevTitle;
          window.removeEventListener("afterprint", restore);
        };
        window.addEventListener("afterprint", restore);
        try {
          window.print();
        } catch {
          restore();
        }
        setTimeout(restore, 2000);
      }, 250);
      return () => clearTimeout(t);
    }
  }, [searchParams, bill.invoiceNo]);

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
          @top-left { content: ""; }
          @top-center { content: ""; }
          @top-right { content: ""; }
          @bottom-left { content: ""; }
          @bottom-center { content: ""; }
          @bottom-right { content: ""; }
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
        <FormalDeliveryNoteSheet detail={detail} paperSize="a5" />
      ) : format === "thermal" ? (
        <div className="mx-auto w-fit border border-slate-300 bg-white shadow-sm print:mx-0 print:w-full print:border-0 print:bg-transparent print:shadow-none">
          <ReceiptPreview
            detail={detail}
            docTitle={docTitle}
            currency={currency}
            printAdaptive
            printPaperSize="thermal80"
            showCustomerAddress={showCustomerAddress}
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
