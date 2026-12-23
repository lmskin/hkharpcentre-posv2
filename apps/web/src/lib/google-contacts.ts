import { getAppSettings } from "@hkharp/db";

export const GOOGLE_CONTACTS_OAUTH_SCOPE = "https://www.googleapis.com/auth/contacts";

export interface GoogleContactsConfig {
  enabled: boolean;
  accountEmail: string;
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  connectedAtIso: string | null;
}

export interface GoogleContactSyncResult {
  synced: boolean;
  account: string;
  resourceName?: string;
  reason?: string;
}

export function resolveRequestOrigin(request: Request): string {
  const url = new URL(request.url);
  const forwardedHost = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  const host = forwardedHost || request.headers.get("host")?.trim() || url.host;
  const forwardedProto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
  const proto = forwardedProto || url.protocol.replace(/:$/, "") || "http";
  return `${proto}://${host}`;
}

export function buildGoogleOAuthRedirectUri(request: Request): string {
  return `${resolveRequestOrigin(request)}/api/google-contacts/oauth/callback`;
}

export function buildGoogleOAuthAuthorizeUrl(params: {
  clientId: string;
  redirectUri: string;
  state: string;
  loginHint?: string;
}): string {
  const qs = new URLSearchParams({
    client_id: params.clientId,
    redirect_uri: params.redirectUri,
    response_type: "code",
    scope: GOOGLE_CONTACTS_OAUTH_SCOPE,
    access_type: "offline",
    include_granted_scopes: "true",
    prompt: "consent",
    state: params.state,
  });
  if (params.loginHint?.trim()) {
    qs.set("login_hint", params.loginHint.trim());
  }
  return `https://accounts.google.com/o/oauth2/v2/auth?${qs.toString()}`;
}

export async function exchangeGoogleOAuthCode(params: {
  code: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}): Promise<{ accessToken: string; refreshToken: string | null; scope: string }> {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code: params.code,
      client_id: params.clientId,
      client_secret: params.clientSecret,
      redirect_uri: params.redirectUri,
      grant_type: "authorization_code",
    }),
    signal: AbortSignal.timeout(10000),
  });
  const data = (await res.json().catch(() => ({}))) as {
    access_token?: string;
    refresh_token?: string;
    scope?: string;
    error?: string;
    error_description?: string;
  };
  if (!res.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || `Google OAuth token exchange failed (${res.status})`);
  }
  return {
    accessToken: data.access_token,
    refreshToken: typeof data.refresh_token === "string" && data.refresh_token.trim() ? data.refresh_token.trim() : null,
    scope: typeof data.scope === "string" ? data.scope : "",
  };
}

export async function resolveGoogleContactsConfig(): Promise<GoogleContactsConfig> {
  const settings = await getAppSettings().catch(() => ({} as Record<string, Record<string, unknown>>));
  const gc = (settings.google_contacts ?? {}) as Record<string, unknown>;

  const accountEmail =
    (typeof gc.accountEmail === "string" && gc.accountEmail.trim()) ||
    process.env.GOOGLE_CONTACTS_ACCOUNT?.trim() ||
    "hk.harpcentre@gmail.com";
  const clientId =
    (typeof gc.clientId === "string" && gc.clientId.trim()) ||
    process.env.GOOGLE_CONTACTS_CLIENT_ID?.trim() ||
    "";
  const clientSecret =
    (typeof gc.clientSecret === "string" && gc.clientSecret.trim()) ||
    process.env.GOOGLE_CONTACTS_CLIENT_SECRET?.trim() ||
    "";
  const refreshToken =
    (typeof gc.refreshToken === "string" && gc.refreshToken.trim()) ||
    process.env.GOOGLE_CONTACTS_REFRESH_TOKEN?.trim() ||
    "";
  const connectedAtIso =
    typeof gc.connectedAtIso === "string" && gc.connectedAtIso.trim() ? gc.connectedAtIso.trim() : null;
  const enabled = gc.enabled !== false;

  return { enabled, accountEmail, clientId, clientSecret, refreshToken, connectedAtIso };
}

async function fetchGoogleAccessToken(cfg: GoogleContactsConfig): Promise<string> {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      refresh_token: cfg.refreshToken,
      grant_type: "refresh_token",
    }),
    signal: AbortSignal.timeout(8000),
  });
  const data = (await res.json().catch(() => ({}))) as { access_token?: string; error_description?: string; error?: string };
  if (!res.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || `Google OAuth token error (${res.status})`);
  }
  return data.access_token;
}

export async function testGoogleContactsConnection(): Promise<{
  ok: boolean;
  account: string;
  totalContacts?: number;
  error?: string;
}> {
  const cfg = await resolveGoogleContactsConfig();
  if (!cfg.clientId || !cfg.clientSecret || !cfg.refreshToken) {
    return {
      ok: false,
      account: cfg.accountEmail,
      error: "尚未完成 Google OAuth 2 憑證設定（請填寫 Client ID、Client Secret 並授權連結 Google 帳號）",
    };
  }
  try {
    const accessToken = await fetchGoogleAccessToken(cfg);
    const res = await fetch(
      "https://people.googleapis.com/v1/people/me/connections?pageSize=1&personFields=names",
      {
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(8000),
      },
    );
    const data = (await res.json().catch(() => ({}))) as {
      totalPeople?: number;
      totalItems?: number;
      error?: { message?: string };
    };
    if (!res.ok) {
      return {
        ok: false,
        account: cfg.accountEmail,
        error: data.error?.message || `Google People API error (${res.status})`,
      };
    }
    return {
      ok: true,
      account: cfg.accountEmail,
      totalContacts: Number(data.totalPeople ?? data.totalItems ?? 0),
    };
  } catch (err) {
    return {
      ok: false,
      account: cfg.accountEmail,
      error: err instanceof Error ? err.message : "無法連線至 Google People API",
    };
  }
}

export async function syncNewCustomerToGoogleContacts(customer: {
  legacyId: string;
  nameZh: string;
  nameEn?: string;
  phone?: string;
  phone2?: string;
  email?: string;
  address?: string;
  remarks?: string;
}): Promise<GoogleContactSyncResult> {
  const cfg = await resolveGoogleContactsConfig();
  if (!cfg.enabled) {
    return { synced: false, account: cfg.accountEmail, reason: "disabled" };
  }
  if (!cfg.clientId || !cfg.clientSecret || !cfg.refreshToken) {
    return {
      synced: false,
      account: cfg.accountEmail,
      reason: "Google Contacts OAuth credentials not configured (set in Back Office Settings or .env)",
    };
  }

  try {
    const accessToken = await fetchGoogleAccessToken(cfg);
    const primaryName = (customer.nameZh || customer.nameEn || `Member ${customer.legacyId}`).trim();
    const phoneNumbers: Array<{ value: string; type: string }> = [];
    if (customer.phone?.trim()) phoneNumbers.push({ value: customer.phone.trim(), type: "mobile" });
    if (customer.phone2?.trim()) phoneNumbers.push({ value: customer.phone2.trim(), type: "other" });

    const noteParts = [`POS Member #${customer.legacyId}`];
    if (customer.nameEn?.trim() && customer.nameEn.trim() !== primaryName) {
      noteParts.push(`EN: ${customer.nameEn.trim()}`);
    }
    if (customer.remarks?.trim()) noteParts.push(customer.remarks.trim());

    const personPayload: Record<string, unknown> = {
      names: [{ givenName: primaryName }],
      biographies: [{ value: noteParts.join(" | "), contentType: "TEXT_PLAIN" }],
    };
    if (phoneNumbers.length > 0) personPayload.phoneNumbers = phoneNumbers;
    if (customer.email?.trim()) personPayload.emailAddresses = [{ value: customer.email.trim() }];
    if (customer.address?.trim()) personPayload.addresses = [{ formattedValue: customer.address.trim() }];

    const createRes = await fetch("https://people.googleapis.com/v1/people:createContact", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(personPayload),
      signal: AbortSignal.timeout(8000),
    });
    const created = (await createRes.json().catch(() => ({}))) as {
      resourceName?: string;
      error?: { message?: string };
    };
    if (!createRes.ok) {
      throw new Error(created.error?.message || `Google People API error (${createRes.status})`);
    }
    return {
      synced: true,
      account: cfg.accountEmail,
      resourceName: created.resourceName,
    };
  } catch (err) {
    return {
      synced: false,
      account: cfg.accountEmail,
      reason: err instanceof Error ? err.message : "Google Contacts sync failed",
    };
  }
}
