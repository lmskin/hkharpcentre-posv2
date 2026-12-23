import { redirect } from "next/navigation";
import { listInvoices } from "@hkharp/db";
import { InvoiceSettlementClient, type InvoiceListItem } from "@/components/InvoiceSettlementClient";
import { getCurrentSession, isAuthRequired } from "@/lib/session";

export const dynamic = "force-dynamic";

export default async function InvoicesPage() {
  const session = await getCurrentSession();
  if (!session && isAuthRequired()) {
    redirect("/login");
  }
  const initialInvoices = (await listInvoices({
    statusFilter: "open",
    limit: 60,
    shopId: session?.shopId || undefined,
  })) as InvoiceListItem[];
  return <InvoiceSettlementClient initialInvoices={initialInvoices} />;
}
