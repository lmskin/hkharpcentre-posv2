import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import {
  authorizeManagerOverride,
  bills,
  getErunMaintConfig,
  hasRolePermission,
  requireSharedDb,
  voidBillTx,
} from "@hkharp/db";
import { requireAuthenticatedSession } from "@/lib/session";

const VoidBodySchema = z.object({
  reason: z.string().trim().max(200).default(""),
  managerPin: z.string().trim().max(16).optional(),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ invoiceNo: string }> },
) {
  const auth = await requireAuthenticatedSession(1);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const { invoiceNo } = await context.params;
  const decodedNo = decodeURIComponent(invoiceNo);
  const raw = await request.json().catch(() => null);
  const parsed = VoidBodySchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid void payload" }, { status: 400 });
  }

  const [canVoid, erunCfg] = await Promise.all([
    hasRolePermission(auth.session.roleLevel, "VOID_BILL"),
    getErunMaintConfig(),
  ]);

  const reason = parsed.data.reason.trim();
  if (erunCfg.posParams.cancelReasonMandatory && !reason) {
    return NextResponse.json({ error: "Void reason required" }, { status: 400 });
  }

  let authorizedByStaffId: number | undefined;
  if (!canVoid) {
    const supervisor = parsed.data.managerPin
      ? await authorizeManagerOverride(parsed.data.managerPin, 4)
      : null;
    if (!supervisor) {
      return NextResponse.json(
        { error: "Insufficient authority level (requires VOID_BILL permission or valid Manager PIN)." },
        { status: 403 },
      );
    }
    authorizedByStaffId = supervisor.staffId;
  }

  try {
    const { db } = requireSharedDb();
    if (auth.session.shopId) {
      const [targetBill] = await db.select({ shopId: bills.shopId }).from(bills).where(eq(bills.invoiceNo, decodedNo)).limit(1);
      if (targetBill && targetBill.shopId !== auth.session.shopId) {
        return NextResponse.json({ error: "不能跨分店取消單據" }, { status: 403 });
      }
    }
    const res = await voidBillTx(db, {
      invoiceNo: decodedNo,
      staffId: auth.session.staffId,
      reason: reason || "未填取消原因",
      authorizedByStaffId,
    });
    return NextResponse.json(res);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Void failed" },
      { status: 422 },
    );
  }
}
