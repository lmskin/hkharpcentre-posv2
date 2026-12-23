import { NextResponse } from "next/server";
import {
  BillDocTypeSchema,
  BillStatusSchema,
  PaymentStatusSchema,
  SettleInvoiceInputSchema,
  TenderCodeSchema,
} from "@hkharp/contracts";
import { settleInvoicePayment, type InvoiceState } from "@hkharp/domain";
import { z } from "zod";
import { requireAuthenticatedSession } from "@/lib/session";

const SettleBodySchema = SettleInvoiceInputSchema.extend({
  currentInvoice: z.object({
    invoiceNo: z.string(),
    docType: BillDocTypeSchema,
    status: BillStatusSchema,
    paymentStatus: PaymentStatusSchema,
    netAmountHkd: z.number(),
    paidAmountHkd: z.number(),
    balanceDueHkd: z.number(),
    issuedAtIso: z.string(),
    paidAtIso: z.string().optional(),
    payments: z.array(
      z.object({
        tenderCode: TenderCodeSchema,
        amountHkd: z.number(),
        paidAtIso: z.string(),
        referenceNo: z.string().optional(),
      }),
    ),
  }),
});

export async function POST(request: Request) {
  const auth = await requireAuthenticatedSession(1);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = SettleBodySchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: "Validation failed", issues: parsed.error.issues }, { status: 400 });
  }

  try {
    const updated: InvoiceState = settleInvoicePayment(parsed.data.currentInvoice, {
      tenderCode: parsed.data.payment.tenderCode,
      amountHkd: parsed.data.payment.amountHkd,
      paidAtIso: parsed.data.payment.paidAtIso ?? new Date().toISOString(),
      referenceNo: parsed.data.payment.referenceNo,
    });
    return NextResponse.json({ invoice: updated });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Settlement error" },
      { status: 422 },
    );
  }
}
