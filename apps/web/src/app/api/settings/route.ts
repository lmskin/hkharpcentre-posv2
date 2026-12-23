import { NextResponse } from "next/server";
import { z } from "zod";
import { getAppSettings, hasRolePermission, upsertAppSetting } from "@hkharp/db";
import { requireAuthenticatedSession } from "@/lib/session";

const UpsertSettingSchema = z.object({
  key: z.string().trim().min(1).max(64),
  shopId: z.number().int().nonnegative().default(0),
  value: z.record(z.unknown()),
});

export async function GET() {
  const auth = await requireAuthenticatedSession(1);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const rawSettings = await getAppSettings(auth.session.shopId);
  const { erun_coupons: _redactedCoupons, ...settings } = rawSettings;
  return NextResponse.json({ settings });
}

export async function POST(request: Request) {
  const auth = await requireAuthenticatedSession(1);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const raw = await request.json().catch(() => null);
  const parsed = UpsertSettingSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid settings payload" }, { status: 400 });
  }

  // Allow POS cashier fx_rates ("上數落價") for L2+ / MANAGE_SETTINGS, require L5 / MANAGE_SETTINGS for system keys
  if (parsed.data.key === "fx_rates") {
    if (auth.session.roleLevel < 2 && !(await hasRolePermission(auth.session.roleLevel, "MANAGE_SETTINGS"))) {
      return NextResponse.json({ error: "Insufficient authority level to update FX rates" }, { status: 403 });
    }
  } else {
    const canManage =
      auth.session.roleLevel >= 5 || (await hasRolePermission(auth.session.roleLevel, "MANAGE_SETTINGS"));
    if (!canManage) {
      return NextResponse.json({ error: "Insufficient authority level (requires MANAGE_SETTINGS / L5)" }, { status: 403 });
    }
  }

  const res = await upsertAppSetting(parsed.data.key, parsed.data.value, parsed.data.shopId);
  return NextResponse.json(res);
}
