import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import ts from "typescript";

const require = createRequire(import.meta.url);
const loaded = new Map();
function load(name) {
  if (loaded.has(name)) return loaded.get(name);
  const exports = {};
  const file = new URL(`../${name}.ts`, import.meta.url);
  const js = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText;
  const folder = name.slice(0, name.lastIndexOf("/"));
  const localRequire = (path) => path.startsWith("@/") ? load(path.slice(2)) : path.startsWith("./") ? load(`${folder}/${path.slice(2)}`) : require(path);
  new Function("exports", "require", js)(exports, localRequire);
  loaded.set(name, exports);
  return exports;
}

const { financeDate, monthRange, parseManualRecord, expenseAmounts, parseMinor, recordKey } = load("lib/finance/model");
const { buildFinanceReport } = load("lib/finance/report");
const { buildAccountantCsv } = load("lib/finance/accountant-csv");
const { buildAccountantPdf } = load("lib/finance/accountant-pdf");
const range = { start: "2026-12-01", end: "2026-12-31" };
const today = "2026-12-09";
const paidInvoice = { id: "in_practice", payer: "cus_external", date: "2026-12-01", amount: 12999, currency: "AUD", gst: 1182, category: "Subscription", recurring: true, status: "paid" };
const charge = { id: "txn_charge", source: "ch_practice", payer: "cus_external", invoice: "in_practice", date: "2026-12-01", amount: 12999, fee: 244, net: 12755, type: "charge", currency: "AUD" };
const fee = { id: "txn_fee", source: "", date: "2026-12-02", amount: -91, fee: 9, net: -100, type: "fee", currency: "AUD" };
const payout = { id: "po_december", date: "2026-12-07", amount: 12655, currency: "AUD", status: "paid", transactions: [charge.id, fee.id] };
const snapshot = (override = {}) => ({ startedAt: "2026-10-01", throughDate: today, lastSuccess: "2026-12-09T10:00:00Z", invoices: [paidInvoice], credits: [], balance: [charge, fee], payouts: [payout], warnings: [], ...override });
const manual = (kind, fields = {}) => ({ service: "Stripe", ref: "reference", date: "2026-12-01", evidence: "Source statement", kind, ...fields });
const classified = (ref, classification) => manual("classification", { ref, classification });
const external = classified("cus_external", "external");
const run = (data, items = [], error) => buildFinanceReport(range, today, data, items, error);

test("accountant export keeps amounts, GST, allocations and cash coverage separate", () => {
  const shared = { ...parseManualRecord(manual("expense", { service: "Supabase", ref: "Supabase December", periodEnd: range.end,
    amount: 2000, currency: "USD", gst: 200, fx: "1.5", allocation: "shared", shareBps: 5000 })), ref: 'Bill, "December"' };
  const ignored = parseManualRecord(manual("expense", { service: "Other", ref: "Personal ChatGPT", periodEnd: range.end,
    amount: 8000, currency: "AUD", allocation: "excluded" }));
  const budget = parseManualRecord(manual("budget", { ...shared, kind: "budget", ref: "Private budget" }));
  const hostile = parseManualRecord(manual("expense", { ...shared, ref: "2nd expense" }));
  const data = run(snapshot(), [classified("cus_external", "internal"), shared, ignored, budget]);
  data.rows.push({ id: "unsafe", date: range.start, kind: "Expense", service: "\t=HYPERLINK(1)", source: "Manual", amount: -100, gst: null, groups: ["cost"], manual: hostile });
  const csv = buildAccountantCsv({ ...data, range, today });
  assert.match(csv, /^\uFEFF"EmpowerNotes/);
  assert.match(csv, /"External revenue \(ex GST\)",0,"Confirmed"/);
  assert.match(csv, /"Operating costs per dashboard",16\.94,"Incomplete/);
  assert.match(csv, /"Known cost GST",1\.5,/);
  assert.match(csv, /"Net cash movement",,"Incomplete/);
  assert.match(csv, /"Bill, ""December""",,"Ex GST[^\r\n]+"USD",20,2,50,"1\.5",,"Bank posting unconfirmed",30,15/);
  assert.match(csv, /"Transfer; not revenue",126\.55/);
  assert.match(csv, /"Payment collected","Stripe","Stripe","txn_charge","internal"/);
  assert.match(csv, /"'\t=HYPERLINK\(1\)"[^\r\n]+,-1,,/);
  assert.doesNotMatch(csv, /Personal ChatGPT|Private budget|cus_external/);
});

test("accountant PDF shares report figures and repeats its branding when reconciliation spans pages", () => {
  const normal = { ...run(snapshot(), [external]), range, today };
  const pdf = Buffer.from(buildAccountantPdf(normal)).toString("ascii");
  assert.match(pdf, /^%PDF-1\.4/);
  assert.match(pdf, /\(Finance report\)/);
  assert.match(pdf, /\(1 Dec 2026 to 31 Dec 2026 \| Australia\/Sydney \| As at 9 Dec 2026\)/);
  assert.match(pdf, /\(\$118\.17\)/);
  assert.match(pdf, /\(Sales: \$11\.82\)/);
  assert.match(pdf, /\(Pending\)/);
  assert.match(pdf, /\(Stripe deposits are transfers, not revenue\./);
  assert.doesNotMatch(pdf, /cus_external|txn_charge|po_december/);
  const internal = Buffer.from(buildAccountantPdf({ ...run(snapshot(), [classified("cus_external", "internal")]), range, today })).toString("ascii");
  assert.match(internal, /\(\$0\.00\)/);
  assert.doesNotMatch(internal, /\$118\.17|\$129\.99/);
  const issues = Array.from({ length: 35 }, (_, n) => `Reconciliation issue ${n} (unconfirmed) ` + "supplier evidence ".repeat(8));
  const multi = Buffer.from(buildAccountantPdf({ ...normal, issues })).toString("ascii");
  const count = [...multi.matchAll(/\/Type \/Page\b/g)].length;
  assert.ok(count > 2);
  assert.equal([...multi.matchAll(/\(EmpowerNotes\)/g)].length - 1, count);
  assert.match(multi, /Reconciliation issue 34 \\\(unconfirmed\\\)/);
  assert.ok(multi.includes(`(Page ${count} of ${count})`));
});

test("Sydney months roll over independently of UTC, including daylight saving", () => {
  assert.equal(financeDate(new Date("2026-11-30T13:00:00Z")), "2026-12-01");
  assert.deepEqual(monthRange("2027-01-10", -1), range);
  assert.equal(financeDate(new Date("2026-06-30T14:00:00Z")), "2026-07-01");
});

test("A$129.99 invoice reports A$118.17 before fees and never includes payments or payouts as revenue", () => {
  const records = [external, manual("bank_confirmation", { ref: payout.id, settlementDate: "2026-12-07" })];
  const report = run(snapshot(), records);
  assert.equal(report.totals.invoiced, 11817);
  assert.equal(report.totals.revenue, 11817);
  assert.equal(report.totals.gst, 1182);
  assert.equal(report.totals.collected, 12999);
  assert.equal(report.totals.cost, 344);
  assert.equal(report.totals.result, 11473);
  assert.equal(report.totals.cash, 12655);
  assert.equal(report.totals.providers, 1);
  assert.deepEqual(report.payouts[0].detail, { gross: 12999, refunds: 0, fees: 344, adjustments: 0, net: 12655 });
  const imported = manual("payout", { ref: payout.id, currency: "AUD", amount: payout.amount, settlementDate: "2026-12-07" });
  assert.equal(run(snapshot(), [...records, imported]).totals.cash, 12655);
  assert.equal(run(snapshot({ payouts: [] }), [external, imported]).totals.revenue, 11817);
});

test("credit and refund reverse revenue only once, with GST from the credit note", () => {
  const credit = { id: "cn_test", invoice: "in_practice", payer: "cus_external", date: "2026-12-03", amount: 2200, gst: 200, currency: "AUD", refunds: [{ id: "re_test", amount: 2200 }] };
  const refund = { ...charge, id: "txn_refund", source: "re_test", date: "2026-12-04", amount: -2200, net: -2200, fee: 0, type: "refund" };
  const report = run(snapshot({ credits: [credit], balance: [charge, refund] }), [external, manual("refund", { ref: "re_test", related: credit.invoice, currency: "AUD", amount: 2200, gst: 200 })]);
  assert.equal(report.totals.credits, -2000);
  assert.equal(report.totals.gst, 982);
  assert.equal(report.totals.refunds, 2200);
  assert.equal(report.totals.revenue, 9817);
});

test("internal and unclassified payers add no external revenue or providers, while fees remain actual costs", () => {
  const internal = run(snapshot(), [classified("cus_external", "internal"), classified("in_practice", "external")]);
  assert.deepEqual([internal.totals.revenue, internal.totals.providers, internal.totals.cost], [0, 0, 344]);
  const unknown = run(snapshot(), []);
  assert.deepEqual([unknown.totals.revenue, unknown.totals.providers, unknown.unclassified], [0, 0, 2]);
  assert.equal(unknown.revenueComplete, false);
});

test("shared foreign expenses use actual AUD settlement ahead of FX and expose the full bill", () => {
  const bill = parseManualRecord(manual("expense", { service: "Supabase", ref: "SUP-DEC", periodEnd: "2026-12-31", settlementDate: "2026-12-08",
    amount: 8037, currency: "USD", aud: 12120, fx: "1.50000000", allocation: "shared", shareBps: 1667 }));
  const report = run(null, [bill]);
  assert.equal(expenseAmounts(bill).full, 12120);
  assert.equal(report.totals.cost, 2020);
  assert.equal(report.totals.supplierPaid, 2020);
  assert.equal(report.totals.costGst, 0);
  assert.ok(report.issues.some((issue) => /GST.*unconfirmed/.test(issue)));
  const fxOnly = run(null, [{ ...bill, aud: undefined }]);
  assert.equal(fxOnly.totals.cost, 2010);
  assert.equal(fxOnly.totals.supplierPaid, 0);
  assert.equal(fxOnly.cashComplete, false);
  assert.equal(parseMinor("80.37", "USD"), 8037);
});

test("an actual bill replaces the usage estimate while budgets, founder time and excluded ChatGPT stay outside actual totals", () => {
  const base = { service: "OpenAI API", ref: "usage", periodEnd: "2026-12-31", amount: 10000, currency: "AUD", matchingKey: "Dec-project" };
  const estimate = parseManualRecord(manual("estimate", base));
  const actual = parseManualRecord(manual("expense", { ...base, ref: "invoice", amount: 12000, gst: 0 }));
  const budget = parseManualRecord(manual("budget", { ...base, ref: "budget" }));
  const founder = parseManualRecord(manual("founder_time", { service: "Founder support", ref: "hours", currency: "AUD", amount: 5000 }));
  const chat = parseManualRecord(manual("expense", { service: "Other", ref: "ChatGPT personal", currency: "AUD", amount: 8000, periodEnd: range.end, allocation: "excluded" }));
  assert.equal(run(null, [estimate]).totals.estimates, 10000);
  const report = run(null, [estimate, actual, budget, founder, chat]);
  assert.deepEqual([report.totals.cost, report.totals.estimates, report.totals.budget, report.totals.founderTime], [12000, 0, 10000, 5000]);
  assert.ok(report.rows.some((row) => row.kind === "Reconciled estimate"));
});

test("unconfirmed settlements and unavailable data are marked incomplete", () => {
  const empty = run(null);
  assert.equal(empty.operatingComplete, false);
  assert.equal(empty.cashComplete, false);
  assert.equal(empty.revenueComplete, false);
  assert.match(empty.issues[0], /no recorded data/);
  const unconfirmed = run(snapshot(), [external]);
  assert.equal(unconfirmed.totals.deposits, 0);
  assert.ok(unconfirmed.issues.some((issue) => issue.includes("awaiting bank confirmation")));
  assert.equal(unconfirmed.revenueComplete, true);
  assert.equal(run(snapshot(), [external], "Sync failed").revenueComplete, false);
});

test("manual payout components reconcile to the net deposit and never create revenue or fees", () => {
  const fields = { ref: "po_fixture", currency: "AUD", amount: 12655, settlementDate: "2026-12-07",
    payoutBreakdown: { gross: 12999, refunds: 0, fees: 344, adjustments: 0 } };
  const entry = parseManualRecord(manual("payout", fields));
  const report = run(null, [entry]);
  assert.equal(report.totals.cash, 12655);
  assert.equal(report.totals.revenue, 0);
  assert.equal(report.totals.fees, 0);
  assert.equal(report.payouts[0].detail.fees, 344);
  assert.throws(() => parseManualRecord(manual("payout", { ...fields, amount: 12000 })), /must match/);
});

test("proration remains exact over adjacent billing windows", () => {
  const expense = manual("expense", { service: "Vercel", currency: "AUD", amount: 100, gst: 0, periodEnd: "2026-12-03" });
  const day = (d) => buildFinanceReport({ start: `2026-12-0${d}`, end: `2026-12-0${d}` }, today, null, [expense]).totals.cost;
  assert.equal(day(1) + day(2) + day(3), 100);
});

test("outside-Stripe bank receipt can be confirmed without duplicating invoice revenue", () => {
  const invoice = manual("invoice", { ref: "manual-inv", related: "ch_external", payer: "cus_external", currency: "AUD", amount: 11000, gst: 1000 });
  const receipt = manual("collection", { ref: "Bank-1", related: invoice.ref, payer: "cus_external", currency: "AUD", amount: 11000, outsideStripe: true, settlementDate: "2026-12-05" });
  const report = run(null, [external, parseManualRecord(invoice), parseManualRecord(receipt)]);
  assert.deepEqual([report.totals.revenue, report.totals.collected, report.totals.cash], [10000, 11000, 11000]);
  assert.notEqual(recordKey(classified("cus_ABC", "external")), recordKey(classified("cus_abc", "external")));
});

test("finance storage and routes keep writes owner-audited and deny unauthorised users", async () => {
  const sql = readFileSync(new URL("../supabase/platform-finance.sql", import.meta.url), "utf8");
  const page = readFileSync(new URL("../app/platform/finance/page.tsx", import.meta.url), "utf8");
  assert.match(sql, /enable row level security/);
  assert.match(sql, /revoke all on public\.platform_finance_manual, public\.platform_finance_audit, public\.platform_finance_sync from public, anon, authenticated/);
  assert.match(sql, /previous_record, new_record/);
  assert.match(page, /<PlatformGate>/);
  const response = await load("app/api/cron/platform-finance/route").GET(new Request("http://localhost/api/cron/platform-finance"));
  assert.equal(response.status, 401);
});

test("finance exports use the platform guard before reading or returning any report data", async (t) => {
  const access = load("lib/security/server-access");
  const store = load("lib/finance/store");
  const { GET } = load("app/api/platform/finance/route");
  let status = 401;
  t.mock.method(access, "verifyServerAccess", async (_request, mode) => {
    assert.equal(mode, "platform");
    return { allowed: status === 200, status, reason: "Fixture access denied" };
  });
  const read = t.mock.method(store, "readFinanceStore", async () => ({ records: [], snapshot: null }));
  const request = (format) => new Request(`http://localhost/api/platform/finance?format=${format}&start=2025-11-01&end=2025-11-30`);
  for (const denied of [401, 403]) {
    status = denied;
    for (const format of ["csv", "pdf"]) {
      const response = await GET(request(format));
      assert.equal(response.status, denied);
      assert.match(response.headers.get("content-type"), /^application\/json/);
    }
  }
  assert.equal(read.mock.callCount(), 0);
  status = 200;
  const response = await GET(request("csv"));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.match(response.headers.get("content-type"), /^text\/csv/);
  assert.match(response.headers.get("content-disposition"), /empowernotes-finance-2025-11-01-to-2025-11-30\.csv/);
  assert.match(await response.text(), /Stripe sync has no recorded data/);
  const pdf = await GET(request("pdf"));
  assert.equal(pdf.status, 200);
  assert.equal(pdf.headers.get("cache-control"), "private, no-store");
  assert.equal(pdf.headers.get("content-type"), "application/pdf");
  assert.match(pdf.headers.get("content-disposition"), /empowernotes-finance-2025-11-01-to-2025-11-30\.pdf/);
  assert.match(await pdf.text(), /^%PDF-1\.4/);
});

test("Stripe sync uses only GET and only the configured live account, and excludes test invoices and charges", async (t) => {
  const account = process.env.STRIPE_FINANCE_ACCOUNT_ID;
  const key = process.env.STRIPE_FINANCE_READ_KEY;
  process.env.STRIPE_FINANCE_ACCOUNT_ID = "acct_fixture";
  process.env.STRIPE_FINANCE_READ_KEY = "rk_live_fixture";
  t.after(() => {
    if (account === undefined) delete process.env.STRIPE_FINANCE_ACCOUNT_ID;
    else process.env.STRIPE_FINANCE_ACCOUNT_ID = account;
    if (key === undefined) delete process.env.STRIPE_FINANCE_READ_KEY;
    else process.env.STRIPE_FINANCE_READ_KEY = key;
  });
  const stamp = Date.parse("2026-12-02T02:30:00Z") / 1000;
  const sourceInvoice = { id: "in_fixture", customer: "cus_fixture", status: "paid", total: 12999, total_excluding_tax: 11817, created: stamp, currency: "aud", lines: { data: [], has_more: false } };
  const sourceCharge = { id: "txn_charge", source: "ch_fixture", created: stamp, amount: 12999, fee: 344, net: 12655, reporting_category: "charge", type: "charge", currency: "aud" };
  const rows = {
    "/v1/invoices": [{ ...sourceInvoice, livemode: true }, { ...sourceInvoice, id: "in_test", livemode: false }],
    "/v1/payouts": [{ id: "po_fixture", livemode: true, status: "paid", arrival_date: stamp, automatic: true, reconciliation_status: "completed", amount: 12655, currency: "aud" }],
    "/v1/credit_notes": [],
    "/v1/invoice_payments": [{ id: "inpay_fixture", invoice: "in_fixture", payment: { type: "payment_intent", payment_intent: "pi_fixture" } }]
  };
  let verifiedAccount = "acct_fixture";
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(options.method, "GET");
    assert.equal(options.headers.Authorization, "Bearer rk_live_fixture");
    const request = new URL(url);
    if (request.pathname === "/v1/account") return Response.json({ id: verifiedAccount });
    if (request.pathname === "/v1/charges/ch_fixture") return Response.json({ id: "ch_fixture", livemode: true, customer: "cus_fixture", payment_intent: "pi_fixture", amount: 12999, currency: "aud" });
    if (request.pathname === "/v1/charges/ch_test") return Response.json({ id: "ch_test", livemode: false });
    if (request.pathname === "/v1/balance_transactions") {
      const payout = request.searchParams.has("payout");
      return Response.json({ data: payout ? [sourceCharge, { ...sourceCharge, id: "txn_payout", source: "po_fixture", reporting_category: "payout" }] : [sourceCharge, { ...sourceCharge, id: "txn_test", source: "ch_test" }], has_more: false });
    }
    assert.ok(request.pathname in rows, request.pathname);
    return Response.json({ data: rows[request.pathname], has_more: false });
  });
  const { readStripeFinance } = load("lib/finance/stripe");
  const synced = await readStripeFinance(new Date("2026-12-09T00:00:00Z"));
  assert.equal(synced.invoices.length, 1);
  assert.equal(synced.invoices[0].gst, 1182);
  assert.equal(synced.balance.length, 1);
  assert.equal(synced.balance[0].invoice, "in_fixture");
  assert.deepEqual(synced.payouts[0].transactions, ["txn_charge"]);
  verifiedAccount = "acct_other";
  await assert.rejects(() => readStripeFinance(), /different account/);
});
