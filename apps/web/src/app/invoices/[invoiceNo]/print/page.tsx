import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { getInvoiceDetailByNo } from "@hkharp/db";
import { PrintableDocumentView } from "@/components/PrintableDocumentView";
import { getCurrentSession, isAuthRequired } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ invoiceNo: string }>;
}): Promise<Metadata> {
  const { invoiceNo } = await params;
  return {
    title: decodeURIComponent(invoiceNo),
  };
}

export default async function PrintableInvoicePage({
  params,
}: {
  params: Promise<{ invoiceNo: string }>;
}) {
  const session = await getCurrentSession();
  if (!session && isAuthRequired()) {
    redirect("/login");
  }
  const { invoiceNo } = await params;
  const detail = await getInvoiceDetailByNo(decodeURIComponent(invoiceNo));
  if (!detail) notFound();
  if (session?.shopId && detail.bill.shopId && detail.bill.shopId !== session.shopId) {
    notFound();
  }

  return <PrintableDocumentView detail={detail} />;
}
