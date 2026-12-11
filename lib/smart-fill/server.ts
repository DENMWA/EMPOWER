export const pilotIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const excludedDatabaseHosts = new Set(["sooqmuxxwlefnmwwplzv.supabase.co", "gdufvnhgkqakszvluskz.supabase.co"]);

export function smartFillPilot() {
  const id = process.env.SMART_FILL_PILOT_ORG_ID || "";
  const host = process.env.SMART_FILL_PILOT_SUPABASE_URL?.replace(/\/$/, "");
  try { if (host && excludedDatabaseHosts.has(new URL(host).hostname)) return ""; }
  catch { return ""; }
  return process.env.SMART_FILL_MODE === "simulator" && process.env.VERCEL_ENV !== "production" &&
    host && host === process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/$/, "") && pilotIdPattern.test(id) ? id : "";
}

export function smartFillEmailTransport() {
  return process.env.SMART_FILL_EMAIL_TRANSPORT === "resend" ? "resend" : "simulator";
}

export async function smartFillCommand(tenant: string, actor: string | null, action: string, payload: object = {}) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!tenant || tenant !== smartFillPilot() || !url || !key) throw new Error("Smart Fill is not enabled here.");
  const response = await fetch(`${url}/rest/v1/rpc/smart_fill_command`, {
    method: "POST", cache: "no-store", signal: AbortSignal.timeout(12000),
    headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ tenant, actor, action_name: action, payload: { ...payload, emailTransport: smartFillEmailTransport() } })
  });
  if (!response.ok) throw new Error("Smart Fill could not complete this request. Refresh the roster and try again.");
  return await response.json();
}
