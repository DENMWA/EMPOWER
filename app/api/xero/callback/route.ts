import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { cookieOptions, flowCookie, isRosterRelease, open, returnCookie, seal, settingsPath, xeroRedirectUri } from "@/lib/xero-payroll-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const redirectUri = xeroRedirectUri();
  if (!redirectUri || (isRosterRelease() && new URL(request.url).origin !== new URL(redirectUri).origin)) {
    return NextResponse.json({ error: "Xero is not configured for this Preview." }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
  const jar = cookies();
  const params = new URL(request.url).searchParams;
  const flow = jar.get(flowCookie)?.value;
  const redirect = new URL(settingsPath, redirectUri);
  try {
    const data = open<{ state: string; user: string; org: string; expires: number }>(flow || "", "flow");
    const code = params.get("code");
    if (!code || data.state !== params.get("state") || data.expires < Date.now()) throw new Error();
    jar.set(returnCookie, seal({ ...data, code }, "return"), cookieOptions);
    redirect.searchParams.set("xero", "returned");
  } catch {
    jar.delete(returnCookie);
    redirect.searchParams.set("xero", "cancelled");
  }
  jar.delete(flowCookie);
  return NextResponse.redirect(redirect, { headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
}
