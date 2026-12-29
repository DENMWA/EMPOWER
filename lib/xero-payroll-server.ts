import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";

const stagingDatabase = "https://zszaxthnldhxcrutredp.supabase.co";
export const pilotOrganisationId = "89548377-5894-4b5f-95d2-2b2236bc1613";
export const settingsPath = "/admin/settings";
export const flowCookie = "empower_xero_flow";
export const returnCookie = "empower_xero_return";
export const cookieOptions = { httpOnly: true, secure: true, sameSite: "lax" as const, maxAge: 600, path: "/" };

export class XeroError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

export function pilotRedirectUri(env: NodeJS.ProcessEnv = process.env) {
  if (env.XERO_PAYROLL_PILOT !== "true" || env.VERCEL_ENV !== "preview" ||
      env.VERCEL_GIT_COMMIT_REF !== "staging/roster" ||
      env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/$/, "") !== stagingDatabase ||
      !env.SUPABASE_SERVICE_ROLE_KEY?.trim() || !env.XERO_CLIENT_ID?.trim() || !env.XERO_CLIENT_SECRET?.trim()) return null;
  try {
    const callback = new URL(env.XERO_REDIRECT_URI || "");
    if (!env.VERCEL_BRANCH_URL || callback.host !== env.VERCEL_BRANCH_URL ||
        !callback.hostname.endsWith(".vercel.app") ||
        callback.href !== `https://${callback.hostname}/api/xero/callback`) return null;
    return callback.href;
  } catch { return null; }
}
export const isId = (value: unknown): value is string =>
  typeof value === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);

function encryptionKey(purpose: string) {
  const secret = process.env.XERO_CLIENT_SECRET;
  if (!secret) throw new XeroError("Xero is not configured.", 503);
  return createHmac("sha256", secret).update("EmpowerNotes Xero v1 " + purpose).digest();
}

export function seal(value: unknown, purpose: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(purpose), iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64url");
}

export function open<T>(value: string, purpose: string): T {
  const data = Buffer.from(value, "base64url");
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(purpose), data.subarray(0, 12));
  decipher.setAuthTag(data.subarray(12, 28));
  return JSON.parse(Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString()) as T;
}

export async function db<T>(path: string, query: Record<string, string> = {}, init: RequestInit = {}): Promise<T> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new XeroError("Payroll storage is not configured.", 503);
  const response = await fetch(`${url}/rest/v1/${path}?${new URLSearchParams(query)}`, {
    ...init, cache: "no-store", signal: AbortSignal.timeout(8000),
    headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json", Prefer: "return=representation", ...init.headers }
  });
  if (response.status === 409) throw new XeroError("This Xero organisation is already linked.", 409);
  if (!response.ok) throw new XeroError("Payroll storage is unavailable. Check the Xero database migration.", 503);
  return (response.status === 204 ? null : await response.json()) as T;
}

type Tokens = { access: string; refresh: string; expires: number };
type Connection = {
  organisation_id: string; tenant_id: string; connection_id: string;
  tenant_name: string; credentials: string; refresh_lock_until: string | null;
};

export async function exchange(params: Record<string, string>): Promise<Tokens> {
  const auth = Buffer.from(`${process.env.XERO_CLIENT_ID}:${process.env.XERO_CLIENT_SECRET}`).toString("base64");
  const response = await fetch("https://identity.xero.com/connect/token", {
    method: "POST", cache: "no-store", signal: AbortSignal.timeout(8000),
    headers: { Authorization: `Basic ${auth}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params)
  });
  if (!response.ok) throw new XeroError("Xero authorisation failed. Reconnect and try again.", 502);
  const result = await response.json() as { access_token?: string; refresh_token?: string; expires_in?: number };
  if (!result.access_token || !result.refresh_token || !result.expires_in) throw new XeroError("Xero returned incomplete authorisation.", 502);
  return { access: result.access_token, refresh: result.refresh_token, expires: Date.now() + result.expires_in * 1000 };
}

export async function connection(org: string) {
  const [row] = await db<Connection[]>("xero_payroll_connections", { organisation_id: `eq.${org}`, limit: "1" });
  return row;
}

export async function accessToken(row: Connection) {
  const purpose = `tokens:${row.organisation_id}:${row.tenant_id}`;
  let tokens: Tokens;
  try { tokens = open<Tokens>(row.credentials, purpose); }
  catch { throw new XeroError("Reconnect Xero to update the saved credentials.", 409); }
  if (tokens.expires > Date.now() + 60000) return tokens.access;

  const table = "xero_payroll_connections";
  const match = { organisation_id: `eq.${row.organisation_id}`, credentials: `eq.${row.credentials}` };
  const until = new Date(Date.now() + 30000).toISOString();
  const [locked] = await db<Connection[]>(table, {
    ...match, or: `(refresh_lock_until.is.null,refresh_lock_until.lt.${new Date().toISOString()})`
  }, { method: "PATCH", body: JSON.stringify({ refresh_lock_until: until }) });
  if (!locked) throw new XeroError("The Xero connection is being refreshed. Try again shortly.", 409);
  const next = await exchange({ grant_type: "refresh_token", refresh_token: tokens.refresh });
  const [saved] = await db<Connection[]>(table, { ...match, refresh_lock_until: `eq.${until}` }, {
    method: "PATCH", body: JSON.stringify({ credentials: seal(next, purpose), refresh_lock_until: null })
  });
  if (!saved) throw new XeroError("The Xero connection changed. Refresh and try again.", 409);
  return next.access;
}

export function xero(path: string, token: string, tenant?: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${token}`);
  headers.set("Accept", "application/json");
  if (tenant) headers.set("xero-tenant-id", tenant);
  return fetch(`https://api.xero.com${path}`, { ...init, headers, cache: "no-store", signal: AbortSignal.timeout(12000) });
}

type AuthorisedConnection = { id: string; tenantId: string; tenantName: string; tenantType: string };

export async function getAuthorisedPilotConnection(token: string, authenticationEventId: string) {
  const list = async (path: string): Promise<unknown> => {
    const response = await xero(path, token);
    if (!response.ok) throw new XeroError("Xero organisations could not be loaded.", 502);
    return response.json();
  };
  let entries = await list("/connections?authEventId=" + encodeURIComponent(authenticationEventId));
  // Continuing with an existing Xero connection may not create a new connection event.
  if (Array.isArray(entries) && entries.length === 0) entries = await list("/connections");
  const selected = Array.isArray(entries) && entries.length === 1 ? entries[0] as AuthorisedConnection : null;
  if (!selected || selected.tenantType !== "ORGANISATION" || !isId(selected.id) || !isId(selected.tenantId) ||
      typeof selected.tenantName !== "string" || !selected.tenantName.trim()) {
    throw new XeroError("Reconnect and authorise exactly one Xero organisation.", 403);
  }
  await requireAustralianDemo(token, selected.tenantId);
  return selected;
}

export async function payroll<T>(path: string, token: string, tenant: string): Promise<T> {
  const response = await xero(`/payroll.xro/1.0/${path}`, token, tenant);
  if (!response.ok) throw new XeroError("Xero Payroll is unavailable. Check the organisation's payroll setup and Payroll Admin access.", 502);
  return await response.json() as T;
}

export async function requireAustralianDemo(token: string, tenant: string) {
  if (!isId(tenant)) throw new XeroError("Xero did not identify the connected organisation.", 502);
  // Xero scopes this endpoint to the OAuth tenant header, not the accounting OrganisationID.
  const response = await xero("/api.xro/2.0/Organisation", token, tenant);
  if (!response.ok) throw new XeroError("The Xero Demo Company could not be verified.", 502);
  const result = await response.json() as { Organisations?: Array<{ IsDemoCompany?: boolean; CountryCode?: string; Version?: string }> };
  const entries = result.Organisations;
  const org = Array.isArray(entries) && entries.length === 1 ? entries[0] : null;
  if (!org || org.IsDemoCompany !== true) {
    throw new XeroError("Xero did not confirm this organisation is a Demo Company. Select Demo Company (AU).", 403);
  }
  if ((org.CountryCode || org.Version) !== "AU") {
    throw new XeroError("Xero did not confirm this Demo Company is Australian. Select Demo Company (AU).", 403);
  }
}

