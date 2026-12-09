import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { syncStripeFinance } from "@/lib/finance/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  const sent = Buffer.from(request.headers.get("authorization") || "");
  const expected = Buffer.from(`Bearer ${secret || ""}`);
  if (!secret || sent.length !== expected.length || !timingSafeEqual(sent, expected)) {
    return NextResponse.json({ error: "Unauthorised." }, { status: 401 });
  }
  try {
    const result = await syncStripeFinance();
    return NextResponse.json(result, { status: result.ok ? 200 : 502 });
  } catch {
    return NextResponse.json({ error: "Finance sync could not be saved." }, { status: 503 });
  }
}
