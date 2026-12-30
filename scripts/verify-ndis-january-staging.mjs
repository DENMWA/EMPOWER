import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import vm from "node:vm";
import ts from "typescript";

const require = createRequire(import.meta.url);
const [workbook] = process.argv.slice(2);
assert.ok(workbook, "Pass the official 1 December 2026 NDIS Support Catalogue workbook.");
const bytes = await readFile(workbook);
assert.equal(createHash("sha256").update(bytes).digest("hex"),
  "40bba04fa929034188168811cd52c5203e0bcf7d262a96c4c973b4c74a126fc5",
  "This verification uses the exact December workbook loaded on roster staging.");

async function load(path, imports = {}, globals = {}) {
  const source = await readFile(new URL(`../${path}`, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }
  });
  const exports = {};
  vm.runInNewContext(outputText, {
    Buffer, exports, ...globals, require: (name) => imports[name] ?? require(name)
  }, { filename: path });
  return exports;
}

const parser = await load("lib/ndis-catalogue-parser.ts");
const registration = await load("lib/ndis-registration-pricing.ts");
const monitor = await load("lib/ndis-pricing-monitor.ts", {
  "@/lib/ndis-catalogue-parser": parser,
  "@/lib/ndis-pricing-pages": {},
  "@/lib/ndis-registration-pricing": registration
});
const december = { id: "december", status: "active", scope: "platform", effectiveFrom: "2026-12-01" };
const history = { id: "november", status: "superseded", scope: "platform", effectiveFrom: "2026-09-24", effectiveTo: "2026-11-30" };
const prices = await monitor.readOfficialNdisPrices(bytes, workbook, december.id, december.effectiveFrom);
assert.equal(prices.sourceRows, 998);
assert.equal(prices.items.length, 2382);
assert.equal(new Set(prices.items.map((item) => item.support_item_number)).size, 794);
for (const region of ["non_remote", "remote", "very_remote"]) {
  assert.equal(prices.items.filter((item) => item.remote_type === region).length, 794);
}

const publishedPrices = Array.from(prices.items, (item) => ({
  id: item.id,
  pricingVersionId: item.pricing_version_id,
  supportItemNumber: item.support_item_number,
  supportItemName: item.support_item_name,
  supportCategory: item.support_category ?? "",
  registrationGroup: item.registration_group ?? "",
  unitType: item.unit_type,
  claimType: "",
  stateOrRegion: item.state_or_region,
  remoteType: item.remote_type,
  priceLimit: item.price_limit,
  effectiveFrom: item.effective_from,
  effectiveTo: item.effective_to
}));

// Official July and September schedules and December change notice, not a full archive.
const historicalRates = [
  ["01_019_0120_1_1", 59.01, 63.42],
  ["01_020_0120_1_1", 60.10, 64.59],
  ["01_004_0107_1_1", 61.16, 65.73],
  ["01_016_0104_1_1", 61.16, 65.73]
];
const versions = [history, december];
const items = [...publishedPrices];
for (const [code, novemberRate] of historicalRates) {
  const item = publishedPrices.find((row) => row.supportItemNumber === code && row.remoteType === "non_remote");
  assert.ok(item, code);
  items.push({ ...item, id: "historical:" + code, pricingVersionId: history.id, effectiveFrom: history.effectiveFrom, priceLimit: novemberRate });
}

// NDIA draft schedule, Tables 1 and 15: null means N/A, not a zero rate.
const january = [
  ["01_011_0107_1_1", "Personal care, weekday daytime", [73.58, 103.01, 110.37], [69.17, 96.84, 103.76]],
  ["04_102_0125_6_1", "Community access, public holiday", [163.46, 228.84, 245.19], [130.77, 183.08, 196.16]],
  ["01_832_0138_1_1", "SIL night-time sleepover", [311.79, 436.51, 467.69], [null, null, null]],
  ["01_019_0120_1_1", "House or yard maintenance", [63.42, 88.79, 95.13], [63.42, 88.79, 95.13]]
];
const startTime = "2026-12-31T13:00:00Z";
const shift = { id: "january-shift", startTime, endTime: "2026-12-31T15:00:00Z", timezone: "Australia/Sydney",
  participantId: "fixture-client", participantName: "Test only", assignedStaffCount: 1, serviceAgreementId: "fixture-agreement",
  status: "completed", noteRecordId: "fixture-note" };
const existingInvoice = { id: "prior-fixture", invoiceNumber: "FIXTURE-DEC", totalAmount: 118.02, status: "paid" };
const existingLine = { id: "prior-line", invoiceId: existingInvoice.id, serviceDate: "2026-11-30", rate: 59.01, amount: 118.02 };
let store = JSON.stringify({
  shifts: [shift], supportItems: items, pricingVersions: versions,
  agreements: [{ id: "fixture-agreement", startDate: "2026-11-30", endDate: "2027-01-31", invoiceRecipientType: "plan_managed" }],
  invoices: [existingInvoice], invoiceLines: [existingLine]
});
const billing = await load("lib/native-billing.ts", {
  "@/lib/client-records": { getStoredClients: () => [] },
  "@/lib/tenant-storage": { tenantStorageKey: (key) => key },
  "@/lib/ndis-registration-pricing": registration
}, { Event, window: { sessionStorage: { getItem: () => store, setItem: (_key, value) => { store = value; } }, dispatchEvent() {} } });
const select = (date, code, region) => billing.getNdisItemsForServiceDate(date, items, versions)
  .find((item) => item.supportItemNumber === code && item.remoteType === region);
for (const [code, novemberRate, decemberRate] of historicalRates) {
  assert.equal(select("2026-11-30", code, "non_remote").priceLimit, novemberRate);
  assert.equal(select("2026-12-01", code, "non_remote").priceLimit, decemberRate);
}
assert.equal(billing.getBillingServiceDate({ ...shift, startTime: "2026-12-31T12:59:59Z" }), "2026-12-31");
const januaryDate = billing.getBillingServiceDate(shift);
assert.equal(januaryDate, "2027-01-01");
assert.equal(billing.getBillingServiceDate({ ...shift, timezone: "Australia/Perth" }), "2026-12-31");

const headers = "Support Item Number,Support Item Name,Unit,National,National Registered,Remote Registered,Very Remote Registered,National Unregistered,Remote Unregistered,Very Remote Unregistered";
const draftInput = Buffer.from([headers, ...january.map(([code, name, registered, unregistered]) =>
  [code, `"${name}"`, code === "01_832_0138_1_1" ? "E" : "H", "", ...registered, ...unregistered.map((price) => price ?? "N/A")].join(","))].join("\n"));
const simulated = await monitor.readOfficialNdisPrices(draftInput, "january-draft-fixture.csv", "january", januaryDate);
assert.equal(simulated.items.length, 12);
assert.equal(billing.getNdisItemsForServiceDate(januaryDate, items, versions).length, 0);

const results = [];
const januaryVersion = { id: "january", status: "active", scope: "platform", effectiveFrom: januaryDate, registrationPricingVerified: true };
const simulatedItems = Array.from(simulated.items, (item) => ({
  id: item.id, pricingVersionId: item.pricing_version_id, supportItemNumber: item.support_item_number,
  unitType: item.unit_type, claimType: "", remoteType: item.remote_type, stateOrRegion: item.state_or_region,
  priceLimit: item.price_limit, registrationPricing: item.metadata.registrationPricing, effectiveFrom: item.effective_from
}));
const withJanuary = [...versions, januaryVersion];
function resolve(code, region, status) {
  const checks = status ? [{ registrationGroup: registration.ndisRegistrationGroup(code), status, effectiveFrom: januaryDate, effectiveTo: "2027-01-02" }] : [];
  return billing.getNdisItemsForServiceDate(januaryDate, simulatedItems, withJanuary, checks)
    .find((item) => item.supportItemNumber === code && item.remoteType === region)?.priceLimit ?? null;
}
for (const [code, name, registered, unregistered] of january) {
  for (const [index, region] of ["non_remote", "remote", "very_remote"].entries()) {
    const before = select("2026-12-31", code, region);
    assert.equal(before.priceLimit, registered[index], `${code} December ${region}`);
    const withoutEvidence = resolve(code, region);
    assert.equal(resolve(code, region, "registered"), registered[index]);
    assert.equal(resolve(code, region, "unregistered"), unregistered[index]);
    assert.equal(withoutEvidence, registered[index] === unregistered[index] ? registered[index] : null);
    results.push({ code, name, region, registered: registered[index], unregistered: unregistered[index], withoutEvidence });
  }
}
const selected = simulatedItems.find((item) => item.supportItemNumber === "04_102_0125_6_1" && item.remoteType === "non_remote");
store = JSON.stringify({ ...JSON.parse(store), pricingVersions: withJanuary, supportItems: simulatedItems,
  registrationChecks: [{ registrationGroup: "0125", status: "unregistered", effectiveFrom: januaryDate, effectiveTo: "2027-01-02" }] });
const attempted = billing.createInvoiceFromServices(
  [{ shiftId: shift.id, rateSource: "ndis_catalogue", supportItemId: selected.id, approved: true }],
  [{ id: "fixture-note" }], undefined, true
);
assert.equal(attempted.error, "");
assert.equal(attempted.lines[0].serviceDate, januaryDate);
assert.equal(attempted.lines[0].rate, 130.77);
assert.equal(attempted.invoice.totalAmount, 261.54);
assert.deepEqual(JSON.parse(store).invoices.find((item) => item.id === existingInvoice.id), existingInvoice);
assert.deepEqual(JSON.parse(store).invoiceLines.find((item) => item.id === existingLine.id), existingLine);
console.log(JSON.stringify({
  workbook: { sourceRows: prices.sourceRows, pricedRows: prices.items.length },
  historicalNationalChecks: historicalRates.length,
  januarySydneyBoundaryCorrect: true, januaryDecemberFallbackBlocked: true,
  simulatedUnregisteredCommunityAccess: { appTotal: attempted.invoice.totalAmount, draftExpectedTotal: 261.54 },
  draftRateCases: results, priorInvoiceUnchanged: true, finalJanuaryWorkbookTested: false
}, null, 2));

