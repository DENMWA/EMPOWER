import { NextResponse } from "next/server";
import { verifyServerAccess } from "@/lib/security/server-access";
import { buildAccountantCsv } from "@/lib/finance/accountant-csv";
import { buildAccountantPdf } from "@/lib/finance/accountant-pdf";
import { financeDate, monthRange, parseManualRecord, validDate, validRange } from "@/lib/finance/model";
import { buildFinanceReport } from "@/lib/finance/report";
import { readFinanceStore, saveFinanceRecords, syncStripeFinance } from "@/lib/finance/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;
const headers = { "Cache-Control": "private, no-store" };

export async function GET(request: Request) {
  const access = await verifyServerAccess(request, "platform");
  if (!access.allowed) return NextResponse.json({ error: access.reason }, { status: access.status, headers });
  const today = financeDate(new Date());
  const params = new URL(request.url).searchParams;
  const defaults = monthRange(today, params.get("period") === "last" ? -1 : 0);
  const start = params.get("start") || defaults.start;
  const end = params.get("end") || defaults.end;
  if (!validRange(start, end) || start > today) return NextResponse.json({ error: "Choose valid dates in a range of up to 13 months." }, { status: 400, headers });
  const chartStart = monthRange(start, -5).start;
  try {
    const store = await readFinanceStore();
    const snapshot = store.snapshot ?? null;
    const report = buildFinanceReport({ start, end }, today, snapshot, store.records, store.error);
    const format = params.get("format");
    if (format === "csv" || format === "pdf") {
      const exportReport = { ...report, range: { start, end }, today };
      return new Response(format === "pdf" ? buildAccountantPdf(exportReport) : buildAccountantCsv(exportReport), {
        headers: {
          ...headers,
          "Content-Type": format === "pdf" ? "application/pdf" : "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="empowernotes-finance-${start}-to-${end}.${format}"`,
          "X-Content-Type-Options": "nosniff",
        }
      });
    }
    const trends = buildFinanceReport({ start: chartStart, end }, today, snapshot, store.records).months;
    return NextResponse.json({ ...report, range: { start, end }, today, trends, lastAttempt: store.attempted_at ?? null }, { headers });
  } catch (cause) {
    return NextResponse.json({ error: cause instanceof Error ? cause.message : "Finance could not be loaded." }, { status: 503, headers });
  }
}

export async function POST(request: Request) {
  const access = await verifyServerAccess(request, "platform");
  if (!access.allowed) return NextResponse.json({ error: access.reason }, { status: access.status, headers });
  const raw = await request.text();
  if (raw.length > 100_000) return NextResponse.json({ error: "Import up to 100 records per file." }, { status: 413, headers });
  let input: { action?: string; records?: unknown[] };
  try {
    input = JSON.parse(raw);
    if (!input || typeof input !== "object") throw new Error();
  } catch {
    return NextResponse.json({ error: "Enter valid finance data." }, { status: 400, headers });
  }
  if (input.action === "sync") {
    try {
      const result = await syncStripeFinance();
      return NextResponse.json(result, { status: result.ok ? 200 : 502, headers });
    } catch {
      return NextResponse.json({ error: "Finance sync status could not be recorded." }, { status: 503, headers });
    }
  }
  let records;
  try {
    if (!Array.isArray(input.records) || !input.records.length || input.records.length > 100) throw new Error("Provide 1 to 100 finance records.");
    records = input.records.map(parseManualRecord);
    const today = financeDate(new Date());
    if (records.some((item) => validDate(item.settlementDate) && item.settlementDate > today)) throw new Error("A bank settlement date cannot be in the future.");
  } catch (cause) {
    return NextResponse.json({ error: cause instanceof Error ? cause.message : "Check the imported records." }, { status: 400, headers });
  }
  try {
    const changed = await saveFinanceRecords(access.userId, records);
    return NextResponse.json({ changed }, { headers });
  } catch (cause) {
    return NextResponse.json({ error: cause instanceof Error ? cause.message : "Finance could not be saved." }, { status: 422, headers });
  }
}
