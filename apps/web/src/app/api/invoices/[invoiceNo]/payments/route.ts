import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { CardLast4Schema, RecordPaymentInputSchema, TenderCodeSchema } from "@hkharp/contracts";
import {
  authorizeManagerOverride,
  bills,
  cancelInvoicePaymentTx,
  hasRolePermission,
  requireSharedDb,
  settleInvoiceArTx,
  updateInvoicePaymentTx,
} from "@hkharp/db";
import { requireAuthenticatedSession } from "@/lib/session";

const UpdatePaymentBodySchema = z
  .object({
    paymentId: z.number().int().positive(),
    tenderCode: TenderCodeSchema,
    amountHkd: z.number().positive(),
    remarks: z.string().max(255).optional(),
    referenceNo: z.string().max(64).optional(),
    approvalCode: z.string().max(16).optional(),
    cardLast4: z.preprocess(
      (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
      CardLast4Schema.optional(),
    ),
    managerPin: z.string().trim().max(32).optional(),
  })
  .superRefine((val, ctx) => {
    if (val.tenderCode === "OCTOPUS") {
      const exactCents = val.amountHkd * 100;
      const cents = Math.round(exactCents);
      if (Math.abs(cents - exactCents) > 1e-4 || cents % 10 !== 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["amountHkd"],
          message: "Octopus deduction must be a multiple of HK$0.10 (10 cents)",
        });
      }
      if (val.amountHkd > 3000) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["amountHkd"],
          message: "Octopus deduction exceeds HK$3,000 maximum limit",
        });
      }
    }
  });

const DeletePaymentBodySchema = z.object({
  paymentId: z.number().int().positive(),
  reason: z.string().max(200).optional(),
  managerPin: z.string().trim().max(32).optional(),
});

async function assertInvoiceSameShop(invoiceNo: string, sessionShopId: number) {
  if (!sessionShopId) return null;
  const { db } = requireSharedDb();
  const [bill] = await db.select({ shopId: bills.shopId }).from(bills).where(eq(bills.invoiceNo, invoiceNo)).limit(1);
  if (bill && bill.shopId !== sessionShopId) {
    return NextResponse.json({ error: "不能跨分店處理單據付款" }, { status: 403 });
  }
  return null;
}

export async function POST(
  request: Request,
  context: { params: Promise<{ invoiceNo: string }> },
) {
  const auth = await requireAuthenticatedSession(1);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  if (!(await hasRolePermission(auth.session.roleLevel, "SETTLE_AR"))) {
    return NextResponse.json({ error: "權限不足（需要 SETTLE_AR 權限）" }, { status: 403 });
  }

  const { invoiceNo: rawInvoiceNo } = await context.params;
  const decodedNo = decodeURIComponent(rawInvoiceNo);
  const crossShopErr = await assertInvoiceSameShop(decodedNo, auth.session.shopId);
  if (crossShopErr) return crossShopErr;

  const raw = await request.json().catch(() => null);
  const parsed = RecordPaymentInputSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid payment payload", issues: parsed.error.issues }, { status: 400 });
  }

  try {
    const { db } = requireSharedDb();
    const res = await settleInvoiceArTx(db, {
      invoiceNo: decodedNo,
      staffId: auth.session.staffId,
      payment: parsed.data,
    });
    return NextResponse.json(res);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Settlement failed" },
      { status: 422 },
    );
  }
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ invoiceNo: string }> },
) {
  const auth = await requireAuthenticatedSession(1);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const { invoiceNo: rawInvoiceNo } = await context.params;
  const decodedNo = decodeURIComponent(rawInvoiceNo);
  const crossShopErr = await assertInvoiceSameShop(decodedNo, auth.session.shopId);
  if (crossShopErr) return crossShopErr;

  const raw = await request.json().catch(() => null);
  const parsed = UpdatePaymentBodySchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid payment update payload", issues: parsed.error.issues }, { status: 400 });
  }

  let actorStaffId = auth.session.staffId;
  const canEdit =
    auth.session.roleLevel >= 3 ||
    ((await hasRolePermission(auth.session.roleLevel, "SETTLE_AR")) &&
      (await hasRolePermission(auth.session.roleLevel, "PRICE_OVERRIDE")));
  if (!canEdit) {
    const supervisor = parsed.data.managerPin ? await authorizeManagerOverride(parsed.data.managerPin, 3) : null;
    if (!supervisor) {
      return NextResponse.json({ error: "權限不足（修改已收訂金需要主管/經理權限或 PIN 覆核）" }, { status: 403 });
    }
    actorStaffId = supervisor.staffId;
  }

  try {
    const { db } = requireSharedDb();
    const { managerPin: _pin, ...updateData } = parsed.data;
    const res = await updateInvoicePaymentTx(db, {
      invoiceNo: decodedNo,
      staffId: actorStaffId,
      ...updateData,
    });
    return NextResponse.json(res);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to update deposit payment" },
      { status: 422 },
    );
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ invoiceNo: string }> },
) {
  const auth = await requireAuthenticatedSession(1);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const { invoiceNo: rawInvoiceNo } = await context.params;
  const decodedNo = decodeURIComponent(rawInvoiceNo);
  const crossShopErr = await assertInvoiceSameShop(decodedNo, auth.session.shopId);
  if (crossShopErr) return crossShopErr;

  const url = new URL(request.url);
  const qPaymentId = url.searchParams.get("paymentId");
  const rawBody = await request.json().catch(() => null);
  const rawInput =
    rawBody && typeof rawBody === "object"
      ? rawBody
      : qPaymentId
        ? {
            paymentId: Number(qPaymentId),
            reason: url.searchParams.get("reason") ?? undefined,
            managerPin: url.searchParams.get("managerPin") ?? undefined,
          }
        : null;
  const parsed = DeletePaymentBodySchema.safeParse(rawInput);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid cancel payment payload", issues: parsed.error.issues }, { status: 400 });
  }

  let actorStaffId = auth.session.staffId;
  const canVoidPmt =
    auth.session.roleLevel >= 4 || (await hasRolePermission(auth.session.roleLevel, "VOID_BILL"));
  if (!canVoidPmt) {
    const supervisor = parsed.data.managerPin ? await authorizeManagerOverride(parsed.data.managerPin, 4) : null;
    if (!supervisor) {
      return NextResponse.json({ error: "權限不足（取消已收訂金需要 VOID_BILL 權限或經理 PIN 覆核）" }, { status: 403 });
    }
    actorStaffId = supervisor.staffId;
  }

  try {
    const { db } = requireSharedDb();
    const res = await cancelInvoicePaymentTx(db, {
      invoiceNo: decodedNo,
      staffId: actorStaffId,
      paymentId: parsed.data.paymentId,
      reason: parsed.data.reason,
    });
    return NextResponse.json(res);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to cancel deposit payment" },
      { status: 422 },
    );
  }
}
