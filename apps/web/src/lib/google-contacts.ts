import { getAppSettings } from "@hkharp/db";

export interface GoogleContactsConfig {
  enabled: boolean;
  accountEmail: string;
  clientId: string;
  clientSecret: string;
  refreshToken: string;
}

export interface GoogleContactSyncResult {
  synced: boolean;
  account: string;
  resourceName?: string;
  reason?: string;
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
  const enabled = gc.enabled !== false;

  return { enabled, accountEmail, clientId, clientSecret, refreshToken };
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
