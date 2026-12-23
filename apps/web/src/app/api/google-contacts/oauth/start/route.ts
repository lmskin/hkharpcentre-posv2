import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { hasRolePermission } from "@hkharp/db";
import { requireAuthenticatedSession } from "@/lib/session";
import {
  buildGoogleOAuthAuthorizeUrl,
  buildGoogleOAuthRedirectUri,
  resolveGoogleContactsConfig,
  resolveRequestOrigin,
} from "@/lib/google-contacts";

export const dynamic = "force-dynamic";

const OAUTH_STATE_COOKIE = "hkharp_gc_oauth_state";

export async function GET(request: Request) {
  const auth = await requireAuthenticatedSession(1);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const canManage =
    auth.session.roleLevel >= 5 || (await hasRolePermission(auth.session.roleLevel, "MANAGE_SETTINGS"));
  if (!canManage) {
    return NextResponse.json({ error: "Insufficient authority level (requires MANAGE_SETTINGS / L5)" }, { status: 403 });
  }

  const origin = resolveRequestOrigin(request);
  const cfg = await resolveGoogleContactsConfig();
  if (!cfg.clientId || !cfg.clientSecret) {
    return NextResponse.redirect(
      `${origin}/backoffice/settings?google_oauth=error&reason=${encodeURIComponent("請先填寫並儲存 OAuth Client ID 及 Client Secret")}`,
    );
  }

  const state = crypto.randomBytes(24).toString("hex");
  const redirectUri = buildGoogleOAuthRedirectUri(request);
  const authUrl = buildGoogleOAuthAuthorizeUrl({
    clientId: cfg.clientId,
    redirectUri,
    state,
    loginHint: cfg.accountEmail || "hk.harpcentre@gmail.com",
  });

  const payload = JSON.stringify({ state, redirectUri });
  const response = NextResponse.redirect(authUrl);
  response.cookies.set(OAUTH_STATE_COOKIE, payload, {
    httpOnly: true,
    sameSite: "lax",
    path: "/api/google-contacts/oauth",
    maxAge: 600,
    secure: origin.startsWith("https://"),
  });
  return response;
}
