import { NextResponse } from "next/server";
import { listOpenInvoices } from "@hkharp/db";
import { INITIAL_OPEN_INVOICES } from "@/lib/sample-catalog";
import { requireAuthenticatedSession } from "@/lib/session";

export async function GET() {
  const auth = await requireAuthenticatedSession(1);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  try {
    const dbInvoices = await listOpenInvoices(50, auth.session.shopId || undefined);
    if (dbInvoices !== null) {
      return NextResponse.json({ source: "mysql8", invoices: dbInvoices });
    }
  } catch {
    // Fallback gracefully to starter open invoices until MySQL 8 is migrated and ETL-loaded
  }

  return NextResponse.json({
    source: "starter_fallback",
    invoices: INITIAL_OPEN_INVOICES,
  });
}
