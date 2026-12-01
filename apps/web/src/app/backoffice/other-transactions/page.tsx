import { listPosMenusWithButtons } from "@hkharp/db";
import { OfficeTransactionClient } from "@/components/OfficeTransactionClient";
import { getCurrentSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export default async function OtherTransactionsPage() {
  const [menus, session] = await Promise.all([
    listPosMenusWithButtons().catch(() => []),
    getCurrentSession().catch(() => null),
  ]);
  const staffLabel = session ? `${session.legacyId} ${session.displayName}` : "5002 Morris";
  return <OfficeTransactionClient menus={menus} staffLabel={staffLabel} />;
}
