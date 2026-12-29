import { createServer, request as forward } from "node:http";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import vm from "node:vm";
import ts from "typescript";

// Loopback-only synthetic REST backend. It never reads credentials or calls a cloud API.
const require = createRequire(import.meta.url);
async function load(path, libraries = {}) {
  const source = await readFile(new URL(`../${path}`, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }
  });
  const exports = {};
  vm.runInNewContext(outputText, { Buffer, exports, require: (name) => libraries[name] ?? require(name) });
  return exports;
}

const parser = await load("lib/ndis-catalogue-parser.ts");
const { readOfficialNdisPrices } = await load("lib/ndis-pricing-monitor.ts", { "@/lib/ndis-catalogue-parser": parser, "@/lib/ndis-pricing-pages": {} });
const user = "c9bbf541-3ac4-4d4c-a804-13b9f1db39b1";
const org = "c9bbf541-3ac4-4d4c-a804-13b9f1db39b2";
const client = "c9bbf541-3ac4-4d4c-a804-13b9f1db39b3";
const agreement = "c9bbf541-3ac4-4d4c-a804-13b9f1db39b4";
const historical = "ab21de5b-3a0c-49ca-8916-2f16f0f07701";
const current = "ab21de5b-3a0c-49ca-8916-2f16f0f07702";
const code = "01_019_0120_1_1";
const { items } = await readOfficialNdisPrices(await readFile(process.argv[2]), "catalogue.xlsx", current, "2026-12-01");
const currentItem = items.find((item) => item.support_item_number === code && item.state_or_region === "National");
if (items.length !== 2382 || currentItem?.price_limit !== 63.42 || currentItem.unit_type !== "hour") throw Error("Unexpected December catalogue");
const previousItem = { ...currentItem, id: "c9bbf541-3ac4-4d4c-a804-13b9f1db39b5", pricing_version_id: historical, price_limit: 59.01, effective_from: "2026-09-24" };
const prices = [...items, previousItem].sort((a, b) => a.support_item_number.localeCompare(b.support_item_number) || a.id.localeCompare(b.id));
const created = "2026-11-15T00:00:00Z";
const title = "House or Yard Maintenance";
const email = "owner@ndis-fixture.example";
const token = `fixture.${Buffer.from(JSON.stringify({ sub: user, email, exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url")}.local`;
const profile = { id: user, organisation_id: org, name: "Staging Owner", email, role: "owner" };
const invoiceRows = [];
const lineRows = [];
const shifts = ["08", "13"].map((hour, index) => ({
  id: `c9bbf541-3ac4-4d4c-a804-13b9f1db39c${index}`, organisation_id: org, participant_id: client,
  service_agreement_id: agreement, title, support_type: title, timezone: "Australia/Sydney", status: "completed", staffing_ratio: "1:1",
  start_time: `2026-11-30T${hour}:00:00Z`, end_time: `2026-11-30T${Number(hour) + 2}:00:00Z`,
  location: "Test home", note_completed: true, created_at: created
}));
const notes = shifts.map((shift, index) => ({ shift_id: shift.id, note_id: `test-note-${index}` }));
const tables = {
  users: [profile],
  organisation_memberships: [{ id: user, organisation_id: org, role: "owner", access_status: "active" }],
  organisations: [{ id: org, name: "NDIS pricing staging fixture", platform_access_status: "active" }],
  organisation_profiles: [{ organisation_name: "NDIS Pricing Test", include_in_downloads: true }],
  participants_or_clients: [{ id: client, organisation_id: org, name: "NDIS Pricing Test Client", status: "active", created_at: created }],
  support_shifts: shifts,
  shift_staff: shifts.map((shift) => ({ shift_id: shift.id, staff_user_id: user })),
  shift_notes: notes,
  retained_records: notes.map(({ note_id }) => ({ id: note_id, record_type: "progress-note", title: "Synthetic evidence", body: "Synthetic test only", saved_at: created })),
  service_agreements: [{ id: agreement, organisation_id: org, participant_id: client, agreement_name: "Test agreement", start_date: "2026-11-01", end_date: "2026-12-31", billing_frequency: "monthly", invoice_recipient_name: "TEST ONLY", invoice_recipient_type: "plan_managed", status: "active", created_at: created }],
  ndis_pricing_versions: [
    { id: current, version_name: "December official catalogue", effective_from: "2026-12-01", status: "active" },
    { id: historical, version_name: "November historical fixture", effective_from: "2026-09-24", effective_to: "2026-11-30", status: "superseded" }
  ],
  ndis_support_items: prices,
  native_invoices: invoiceRows,
  native_invoice_lines: lineRows
};
const fixturePort = 4083;
const nextPort = 3005;
const sends = (res, status, body) => {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
};
const bodyOf = async (req) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString() || "{}");
};
createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${fixturePort}`);
  if (url.pathname === "/fixture-signin") {
    res.writeHead(200, { "Content-Type": "text/html", "Cache-Control": "no-store" });
    return res.end(`<script>localStorage.setItem('sb-127-auth-token', ${JSON.stringify(JSON.stringify({ access_token: token }))});location.replace('/admin/billing')</script>`);
  }
  if (url.pathname === "/fixture-result") return sends(res, 200, { invoices: invoiceRows, lines: lineRows, catalogueRows: prices.length });
  if (url.pathname.startsWith("/auth/") || url.pathname.startsWith("/rest/")) {
    const access = req.headers.authorization;
    if (access !== `Bearer ${token}` && access !== "Bearer fixture-service") return sends(res, 401, {});
    if (url.pathname === "/auth/v1/user") return sends(res, 200, { id: user, email });
    const resource = url.pathname.replace("/rest/v1/", "");
    if (resource === "rpc/current_user_organisation_id") return sends(res, 200, org);
    if (resource === "rpc/sync_native_invoice_bundle" && req.method === "POST") {
      const { invoice_rows, invoice_line_rows } = await bodyOf(req);
      if (invoice_rows.some((row) => row.organisation_id !== org) || invoice_line_rows.some((row) => row.organisation_id !== org)) return sends(res, 403, {});
      invoiceRows.push(...invoice_rows);
      lineRows.push(...invoice_line_rows);
      return sends(res, 200, invoice_rows.length);
    }
    let rows = tables[resource] ?? [];
    if (url.searchParams.has("roster_series_id")) rows = rows.filter((row) => row.roster_series_id);
    for (const field of ["id", "invoice_id", "organisation_id"]) {
      const filter = url.searchParams.get(field);
      if (filter?.startsWith("eq.")) rows = rows.filter((row) => !row[field] || row[field] === filter.slice(3));
    }
    const offset = Number(url.searchParams.get("offset") || 0);
    // Emulate a PostgREST row cap lower than the app's requested page size.
    return sends(res, 200, rows.slice(offset, offset + Math.min(Number(url.searchParams.get("limit") || 300), 300)));
  }
  const proxy = forward(`http://127.0.0.1:${nextPort}${url.pathname}${url.search}`, { method: req.method, headers: req.headers }, (upstream) => {
    res.writeHead(upstream.statusCode || 502, upstream.headers);
    upstream.pipe(res);
  });
  proxy.on("error", () => sends(res, 502, { error: "Start the local Next.js pricing build on port 3005." }));
  req.pipe(proxy);
}).listen(fixturePort, "127.0.0.1", () => console.log(`Pricing fixtures ready at http://127.0.0.1:${fixturePort}/fixture-signin`));
