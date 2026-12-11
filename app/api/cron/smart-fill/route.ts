import { randomUUID, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { pilotIdPattern, smartFillCommand, smartFillPilot } from "@/lib/smart-fill/server";
import { dispatchSmartFillEmails } from "@/lib/smart-fill/resend";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function authorised(request: Request) {
  const secret = process.env.CRON_SECRET;
  const actual = Buffer.from(request.headers.get("authorization") || "");
  const expected = Buffer.from(`Bearer ${secret || ""}`);
  return Boolean(secret && expected.length === actual.length && timingSafeEqual(expected, actual));
}

export async function GET(request: Request) {
  const tenant = smartFillPilot();
  if (!tenant || !authorised(request)) return NextResponse.json({ error: "Not found." }, { status: 404 });
  try {
    const status = await smartFillCommand(tenant, null, "tick");
    const mail = status.ok ? await dispatchSmartFillEmails(tenant) : null;
    return NextResponse.json({ ...status, mail });
  } catch { return NextResponse.json({ error: "Smart Fill job unavailable." }, { status: 503 }); }
}

export async function POST(request: Request) {
  const tenant = smartFillPilot();
  if (!tenant || !authorised(request)) return NextResponse.json({ error: "Not found." }, { status: 404 });
  const input = await request.json().catch(() => null);
  if (!input || typeof input.from !== "string" || !/^\+614[0-9]{8}$/.test(input.from) ||
    typeof input.body !== "string" || input.body.length > 30 ||
    (input.eventId !== undefined && (typeof input.eventId !== "string" || !pilotIdPattern.test(input.eventId)))) {
    return NextResponse.json({ error: "Use a simulator mobile, reply and optional UUID." }, { status: 400 });
  }
  try {
    const result = await smartFillCommand(tenant, null, "sms_reply", {
      from: input.from, body: input.body, eventId: input.eventId || randomUUID()
    });
    if (result.ok) await smartFillCommand(tenant, null, "tick").catch(() => undefined);
    return NextResponse.json(result);
  } catch {
    return NextResponse.json({ error: "Simulator unavailable." }, { status: 503 });
  }
}
