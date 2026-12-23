import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { auditLogs, hasRolePermission, requireSharedDb, upsertAppSetting } from "@hkharp/db";
import { requireAuthenticatedSession } from "@/lib/session";
import {
  buildGoogleOAuthRedirectUri,
  exchangeGoogleOAuthCode,
  resolveGoogleContactsConfig,
  resolveRequestOrigin,
} from "@/lib/google-contacts";

export const dynamic = "force-dynamic";

const OAUTH_STATE_COOKIE = "hkharp_gc_oauth_state";

function redirectSettings(origin: string, params: Record<string, string>) {
  const qs = new URLSearchParams(params);
  const res = NextResponse.redirect(`${origin}/backoffice/settings?${qs.toString()}`);
  res.cookies.delete({ name: OAUTH_STATE_COOKIE, path: "/api/google-contacts/oauth" });
  return res;
}

export async function GET(request: Request) {
  const auth = await requireAuthenticatedSession(1);
  const origin = resolveRequestOrigin(request);
  if (!auth.ok) {
    return redirectSettings(origin, { google_oauth: "error", reason: "請先登入後再授權 Google Contacts" });
  }

  const canManage =
    auth.session.roleLevel >= 5 || (await hasRolePermission(auth.session.roleLevel, "MANAGE_SETTINGS"));
  if (!canManage) {
    return redirectSettings(origin, { google_oauth: "error", reason: "權限不足（需要系統設定權限 L5）" });
  }

  const url = new URL(request.url);
  const oauthError = url.searchParams.get("error");
  if (oauthError) {
    const desc = url.searchParams.get("error_description") || oauthError;
    return redirectSettings(origin, { google_oauth: "error", reason: desc });
  }

  const code = url.searchParams.get("code")?.trim() || "";
  const state = url.searchParams.get("state")?.trim() || "";
  if (!code || !state) {
    return redirectSettings(origin, { google_oauth: "error", reason: "Google 回傳缺少授權碼或 state 參數" });
  }

  const cookieStore = await cookies();
  const rawCookie = cookieStore.get(OAUTH_STATE_COOKIE)?.value;
  let expectedState = "";
  let redirectUri = buildGoogleOAuthRedirectUri(request);
  if (rawCookie) {
    try {
      const parsed = JSON.parse(rawCookie) as { state?: string; redirectUri?: string };
      expectedState = parsed.state ?? "";
      if (parsed.redirectUri) redirectUri = parsed.redirectUri;
    } catch {
      expectedState = "";
    }
  }
  if (!expectedState || expectedState !== state) {
    return redirectSettings(origin, {
      google_oauth: "error",
      reason: "OAuth state 驗證失敗或已逾時，請重新點擊授權連結",
    });
  }

  const cfg = await resolveGoogleContactsConfig();
  if (!cfg.clientId || !cfg.clientSecret) {
    return redirectSettings(origin, {
      google_oauth: "error",
      reason: "找不到已儲存的 OAuth Client ID 或 Client Secret",
    });
  }

  try {
    const exchanged = await exchangeGoogleOAuthCode({
      code,
      clientId: cfg.clientId,
      clientSecret: cfg.clientSecret,
      redirectUri,
    });

    const nextRefreshToken = exchanged.refreshToken || cfg.refreshToken;
    if (!nextRefreshToken) {
      return redirectSettings(origin, {
        google_oauth: "error",
        reason: "Google 未回傳 Refresh Token；請於 Google 帳號移除舊授權後再重新授權",
      });
    }

    const connectedAtIso = new Date().toISOString();
    await upsertAppSetting(
      "google_contacts",
      {
        enabled: true,
        accountEmail: cfg.accountEmail || "hk.harpcentre@gmail.com",
        clientId: cfg.clientId,
        clientSecret: cfg.clientSecret,
        refreshToken: nextRefreshToken,
        connectedAtIso,
      },
      0,
    );

    const { db } = requireSharedDb();
    await db.insert(auditLogs).values({
      shopId: auth.session.shopId || 0,
      staffId: auth.session.staffId,
      action: "GOOGLE_CONTACTS_OAUTH_CONNECTED",
      entityType: "app_settings",
      entityId: "google_contacts",
      details: { accountEmail: cfg.accountEmail, scope: exchanged.scope, connectedAtIso },
    });

    return redirectSettings(origin, { google_oauth: "connected" });
  } catch (err) {
    return redirectSettings(origin, {
      google_oauth: "error",
      reason: err instanceof Error ? err.message : "OAuth 授權交換失敗",
    });
  }
}
