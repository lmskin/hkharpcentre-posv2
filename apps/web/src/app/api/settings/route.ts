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
  const { erun_coupons: _redactedCoupons, google_contacts: rawGc, ...rest } = rawSettings;
  const gcObj = (rawGc ?? {}) as Record<string, unknown>;
  const hasEnvCreds = Boolean(
    process.env.GOOGLE_CONTACTS_CLIENT_ID?.trim() &&
      process.env.GOOGLE_CONTACTS_CLIENT_SECRET?.trim() &&
      process.env.GOOGLE_CONTACTS_REFRESH_TOKEN?.trim(),
  );
  const hasDbSecret = typeof gcObj.clientSecret === "string" && gcObj.clientSecret.trim().length > 0;
  const hasDbRefresh = typeof gcObj.refreshToken === "string" && gcObj.refreshToken.trim().length > 0;
  const clientId =
    (typeof gcObj.clientId === "string" && gcObj.clientId.trim()) ||
    process.env.GOOGLE_CONTACTS_CLIENT_ID?.trim() ||
    "";
  const settings = {
    ...rest,
    google_contacts: {
      enabled: gcObj.enabled !== false,
      accountEmail:
        (typeof gcObj.accountEmail === "string" && gcObj.accountEmail.trim()) ||
        process.env.GOOGLE_CONTACTS_ACCOUNT?.trim() ||
        "hk.harpcentre@gmail.com",
      clientId,
      hasClientSecret: hasDbSecret || Boolean(process.env.GOOGLE_CONTACTS_CLIENT_SECRET?.trim()),
      hasRefreshToken: hasDbRefresh || Boolean(process.env.GOOGLE_CONTACTS_REFRESH_TOKEN?.trim()),
      connectedAtIso: typeof gcObj.connectedAtIso === "string" ? gcObj.connectedAtIso : null,
      configured: Boolean((clientId && hasDbSecret && hasDbRefresh) || hasEnvCreds),
    },
  };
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

  let nextValue = parsed.data.value;
  if (parsed.data.key === "google_contacts") {
    const existing = ((await getAppSettings(parsed.data.shopId)).google_contacts ?? {}) as Record<string, unknown>;
    nextValue = {
      enabled: nextValue.enabled !== false,
      accountEmail:
        typeof nextValue.accountEmail === "string" && nextValue.accountEmail.trim()
          ? nextValue.accountEmail.trim()
          : "hk.harpcentre@gmail.com",
      clientId: typeof nextValue.clientId === "string" ? nextValue.clientId.trim() : String(existing.clientId ?? ""),
      clientSecret:
        typeof nextValue.clientSecret === "string" && nextValue.clientSecret.trim()
          ? nextValue.clientSecret.trim()
          : String(existing.clientSecret ?? ""),
      refreshToken:
        typeof nextValue.refreshToken === "string" && nextValue.refreshToken.trim()
          ? nextValue.refreshToken.trim()
          : String(existing.refreshToken ?? ""),
      connectedAtIso:
        typeof existing.connectedAtIso === "string" ? existing.connectedAtIso : null,
    };
  }

  const res = await upsertAppSetting(parsed.data.key, nextValue, parsed.data.shopId);
  return NextResponse.json(res);
}
