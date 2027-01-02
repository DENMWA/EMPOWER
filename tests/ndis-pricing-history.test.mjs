import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { DOMParser } from "@xmldom/xmldom";
import JSZip from "jszip";
import * as crypto from "node:crypto";

async function load(path, imports = {}, globals = {}) {
  const source = await readFile(new URL(`../${path}`, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  });
  const exports = {};
  vm.runInNewContext(outputText, {
    exports, ...globals, require(name) {
      assert.ok(name in imports, `Unexpected dependency: ${name}`);
      return imports[name];
    }
  }, { filename: path });
  return exports;
}

// Official national price limits; use the split on the delivered date, not the invoice date.
// https://www.ndis.gov.au/news/ndis-price-increase-1-december-2026-gender-based-undervaluation-priority-awards-review
const changes = [
  ["01_019_0120_1_1", "House or Yard Maintenance", 59.01, 63.42],
  ["01_020_0120_1_1", "House Cleaning and Other Household Activities", 60.10, 64.59],
  ["01_004_0107_1_1", "Assistance with Personal Domestic Activities", 61.16, 65.73],
  ["01_016_0104_1_1", "Specialised Home-Based Assistance for a Child", 61.16, 65.73]
];
const versions = [
  { id: "old", effectiveFrom: "2026-09-08", effectiveTo: "2026-11-30", status: "superseded", scope: "platform", versionName: "Before December" },
  { id: "new", effectiveFrom: "2026-12-01", effectiveTo: "", status: "active", scope: "platform", versionName: "December" },
  { id: "draft", effectiveFrom: "2026-12-01", effectiveTo: "", status: "draft", scope: "platform" }
];
const items = versions.flatMap((version, index) => changes.map(([code, name, old, next]) => ({
  id: `${version.id}:${code}`, pricingVersionId: version.id, supportItemNumber: code, supportItemName: name, priceLimit: [old, next, 999][index],
  unitType: "hour", claimType: "", effectiveFrom: version.effectiveFrom, effectiveTo: "", stateOrRegion: "National", remoteType: "non_remote"
})));

async function billingFixture(initial = {}) {
  let stored = JSON.stringify({ shifts: [], pricingVersions: versions, supportItems: items, agreements: [], ...initial });
  return load("lib/native-billing.ts", {
    "@/lib/tenant-storage": { tenantStorageKey: (key) => key },
    "@/lib/client-records": { getStoredClients: () => [] },
    "@/lib/ndis-registration-pricing": await load("lib/ndis-registration-pricing.ts")
  }, { window: { sessionStorage: { getItem: () => stored, setItem: (_key, next) => { stored = next; } }, dispatchEvent() {} }, Event });
}

test("all four official changes use the service-local date, including the midnight boundary", async () => {
  const { getBillingServiceDate, getNdisItemsForServiceDate, matchNdisSupportItems } = await billingFixture();
  for (const [code, name, before, after] of changes) {
    for (const [startTime, rate] of [["2026-11-30T12:59:00Z", before], ["2026-11-30T13:00:00Z", after]]) {
      const shift = { startTime, supportType: name, title: name, timezone: "Australia/Sydney" };
      const price = getNdisItemsForServiceDate(getBillingServiceDate(shift), items, versions).find((row) => row.supportItemNumber === code);
      assert.equal(price.priceLimit, rate);
      assert.equal(matchNdisSupportItems(shift, items, versions)[0].item.id, price.id);
    }
  }
  assert.equal(getBillingServiceDate({ startTime: "2026-11-30T13:00:00Z", timezone: "Australia/Perth" }), "2026-11-30");
  assert.equal(getBillingServiceDate({ startTime: "2026-12-01T00:00:00" }), "2026-12-01");
});

test("newer rates replace overlapping older agreement catalogue options without hiding unrelated support codes", async () => {
  const { getNdisItemsForServiceDate } = await billingFixture();
  const override = { ...versions[0], id: "tenant", effectiveTo: "", status: "active", scope: "organisation" };
  const older = { ...items[0], id: "tenant-item", pricingVersionId: "tenant" };
  const sameDate = { ...override, effectiveFrom: "2026-12-01" };
  const latest = getNdisItemsForServiceDate("2026-12-02", [...items, older], [...versions, override]);
  assert.equal(latest.length, 4);
  assert.equal(latest.find((row) => row.supportItemNumber === older.supportItemNumber).priceLimit, 63.42);
  assert.equal(getNdisItemsForServiceDate("2026-12-02", [...items, older], [...versions, sameDate])[0].id, older.id);
  assert.equal(getNdisItemsForServiceDate("2026-08-01", items, versions).length, 0);
});

test("creating a draft persists the historical rate, date, version and amount, and rejects stale or draft item IDs", async () => {
  const code = changes[0][0];
  const agreement = { id: "agreement", startDate: "2026-11-30", endDate: "2026-12-31", status: "active", invoiceRecipientName: "TEST ONLY" };
  const shifts = [
    { id: "historical", startTime: "2026-11-30T08:00:00Z", endTime: "2026-11-30T10:00:00Z" },
    { id: "current", startTime: "2026-11-30T13:00:00Z", endTime: "2026-11-30T15:00:00Z" }
  ].map((shift) => ({ ...shift, participantId: "test-client", participantName: "TEST ONLY", serviceAgreementId: agreement.id, assignedStaffCount: 1, status: "completed" }));
  const billing = await billingFixture({ shifts, agreements: [agreement] });
  const selection = (shiftId, version, rateSource = "ndis_catalogue") => ({ shiftId, rateSource, supportItemId: `${version}:${code}`, approved: true, manualRate: 50 });
  for (const invalid of [selection("historical", "new"), selection("current", "old"), selection("current", "draft"), selection("current", "old", "manual")]) {
    assert.match(billing.createInvoiceFromServices([invalid], [], undefined, true).error, /service date/);
  }
  assert.equal(billing.getNativeBillingRecords().invoices.length, 0);
  const draft = billing.createInvoiceFromServices([selection("historical", "old"), selection("current", "new")], [], undefined, true);
  assert.equal(draft.error, "");
  assert.equal(draft.invoice.totalAmount, 244.86);
  assert.equal(draft.lines[0].serviceDate, "2026-11-30");
  assert.equal(draft.lines[0].pricingVersionId, "old");
  assert.equal(draft.lines[0].rate, 59.01);
  assert.equal(draft.lines[1].serviceDate, "2026-12-01");
  assert.equal(draft.lines[1].pricingVersionId, "new");
  assert.equal(draft.lines[1].rate, 63.42);
});

test("catalogue reads pass the API row cap and do not return partial data after a failed page", async () => {
  const { readNdisPricingPages } = await load("lib/ndis-pricing-pages.ts");
  const rows = Array.from({ length: 1544 }, (_, id) => id);
  const full = await readNdisPricingPages(async (offset, limit) => ({ data: rows.slice(offset, offset + Math.min(limit, 300)), error: "" }));
  assert.deepEqual([...full.data], rows);
  const failed = await readNdisPricingPages(async (offset) => offset ? { data: null, error: "failed page" } : { data: [1, 2], error: "" });
  assert.equal(failed.data, null);
  assert.equal(failed.error, "failed page");
});

test("the invoice period, service picker and preview share the service-local pricing date", async () => {
  const workspace = await readFile(new URL("../components/billing/NativeBillingWorkspace.tsx", import.meta.url), "utf8");
  assert.match(workspace, /const deliveredServices = useMemo[\s\S]*?const date = getBillingServiceDate\(service\);[\s\S]*?date >= invoicePeriodStart[\s\S]*?date <= invoicePeriodEnd/);
  assert.match(workspace, /shiftDate: getBillingServiceDate\(service\)/);
  assert.match(workspace, /const uninvoicedDates[\s\S]*?\.map\(getBillingServiceDate\)/);
  assert.match(workspace, /const serviceDate = getBillingServiceDate\(shift\);[\s\S]*?const serviceLine = \{ shiftId, date: serviceDate/);
});

test("the December worksheet format imports only real price columns and normalises hourly units", async () => {
  const parser = await load("lib/ndis-catalogue-parser.ts", { jszip: { default: JSZip }, "@xmldom/xmldom": { DOMParser } }, { Buffer });
  const { readOfficialNdisPrices } = await load("lib/ndis-pricing-monitor.ts", {
    "node:crypto": crypto, "@xmldom/xmldom": { DOMParser }, "@/lib/ndis-catalogue-parser": parser,
    "@/lib/ndis-pricing-pages": {},
    "@/lib/ndis-registration-pricing": await load("lib/ndis-registration-pricing.ts")
  }, { Buffer });
  const csv = Buffer.from([
    "Support Item Number,Support Item Name,Support Category Number,Support Category Name,Unit,Quote,Start date,End Date,National,Remote,Very Remote,Non-Face-to-Face Support Provision,Type",
    "01_019_0120_1_1,House or Yard Maintenance,1,Daily living,H,No,20261201,99991231,63.42,88.79,95.13,1,Priced Supports",
    "QUOTE,Quote only,1,Daily living,H,Yes,20261201,99991231,999,,,,Quotable Supports"
  ].join("\n"));
  const { items } = await readOfficialNdisPrices(csv, "december.csv", "new", "2026-12-01");
  assert.deepEqual(Array.from(items, (item) => item.price_limit), [63.42, 88.79, 95.13]);
  assert.ok(items.every((item) => item.unit_type === "hour" && item.effective_to === null && item.support_category === "Daily living"));
  assert.equal(items[0].state_or_region, "National");
  assert.equal(items[0].remote_type, "non_remote");
});

test("January parsing preserves registration columns, common prices and explicit N/A", async () => {
  const parser = await load("lib/ndis-catalogue-parser.ts", { jszip: { default: JSZip }, "@xmldom/xmldom": { DOMParser } }, { Buffer });
  const { readOfficialNdisPrices } = await load("lib/ndis-pricing-monitor.ts", {
    "node:crypto": crypto, "@xmldom/xmldom": { DOMParser }, "@/lib/ndis-catalogue-parser": parser,
    "@/lib/ndis-pricing-pages": {}, "@/lib/ndis-registration-pricing": await load("lib/ndis-registration-pricing.ts")
  }, { Buffer });
  const fixture = [
    "Support Item Number,Support Item Name,Unit,National Registered,Remote Registered,Very Remote Registered,National Unregistered,Remote Unregistered,Very Remote Unregistered",
    "04_102_0125_6_1,Community access public holiday,H,163.46,228.84,245.19,130.77,183.08,196.16",
    "01_832_0138_1_1,SIL sleepover,E,311.79,436.51,467.69,N/A,N/A,N/A",
    "01_019_0120_1_1,Yard maintenance,H,63.42,88.79,95.13,63.42,88.79,95.13"
  ].join("\n");
  const parse = (csv) => readOfficialNdisPrices(Buffer.from(csv), "draft-test.csv", "january", "2027-01-01");
  const { items } = await parse(fixture);
  assert.equal(items.length, 9);
  for (const invalid of ["Bereavement", "BereavementX", "INVALID", "04_102_0125_6_1_X2"]) {
    await assert.rejects(parse(fixture.replace("04_102_0125_6_1", invalid)), /Unverified Bereavement|Unknown January/);
  }
  await assert.rejects(parse(fixture.replace("01_019_0120_1_1", "Other")), /Unknown January/);
  const held = ["821", "822"].flatMap((id) => ["", "_ADL"].map((suffix) =>
    `01_${id}_0138_1_1${suffix},Unpriced,WK,,,,N/A,N/A,N/A`));
  assert.equal((await parse([fixture, ...held].join("\n"))).items.length, 9);
  await assert.rejects(parse(fixture + "\n" + held[0].replace("821", "823")), /Unclear January/);
  await assert.rejects(parse(fixture + "\n" + held[0].replace("WK,", "WK,100")), /Unclear January/);
  for (const value of ["311.79000000000002", "311.791", "-311.79", "31$1.79"]) {
    await assert.rejects(parse(fixture.replace("311.79", value)), /Unclear January/);
  }
  async function workbook(value, numeric = true) {
    const zip = new JSZip();
    const xml = fixture.replace("Very Remote Unregistered", "Very Remote Unregistered,Registration Group").split("\n").map((line, i) => "<row>" + line.split(",").map((entry, j) => {
      const ref = String.fromCharCode(65 + j) + (i + 1);
      if (ref === "D3" && numeric) return `<c r="${ref}"><v>${value}</v></c>`;
      return `<c r="${ref}" t="inlineStr"><is><t>${ref === "D3" ? value : entry}</t></is></c>`;
    }).join("") + "</row>").join("");
    zip.file("xl/worksheets/sheet1.xml", `<worksheet><sheetData>${xml}</sheetData></worksheet>`);
    return readOfficialNdisPrices(await zip.generateAsync({ type: "nodebuffer" }), "test.xlsx", "january", "2027-01-01");
  }
  assert.equal((await workbook("311.79000000000002")).items[3].price_limit, 311.79);
  await assert.rejects(workbook("311.79000000000002", false), /Unclear January/);
  await assert.rejects(workbook("311.791"), /Unclear January/);
  assert.equal(items[0].metadata.registrationPricing.unregisteredLimit, 130.77);
  assert.equal(items[1].metadata.registrationPricing.unregisteredLimit, 183.08);
  assert.equal(items[2].metadata.registrationPricing.unregisteredLimit, 196.16);
  assert.equal(items[3].metadata.registrationPricing.unregisteredLimit, null);
  assert.equal(items[6].metadata.registrationPricing.kind, "common");
  await assert.rejects(() => parse(fixture.replace("130.77", "")), /Unclear January/);
  await assert.rejects(() => parse(fixture.replace("130.77", "170.00")), /Unclear January/);
  await assert.rejects(() => parse(fixture.replace("Very Remote Unregistered", "Unverified Column")), /incomplete/);
  await assert.rejects(() => parse("Support Item Number,Support Item Name,Unit,National\n04_102_0125_6_1,Community access,H,163.46"), /separate registered and unregistered/);
});

test("January requires the verified shared catalogue and matching registration evidence, without falling back", async () => {
  const { getNdisItemsForServiceDate } = await billingFixture();
  const jan = { id: "jan", status: "active", effectiveFrom: "2027-01-01", scope: "platform", registrationPricingVerified: true };
  const code = "04_102_0125_6_1";
  const differentiated = { id: "jan-item", pricingVersionId: "jan", supportItemNumber: code, remoteType: "non_remote",
    claimType: "", priceLimit: 163.46, registrationPricing: { kind: "differentiated", unregisteredLimit: 130.77 } };
  const evidence = { registrationGroup: "0125", status: "unregistered", effectiveFrom: "2027-01-01", effectiveTo: "2027-01-15" };
  const quote = (checks, vs = [jan], item = differentiated, date = "2027-01-01") =>
    getNdisItemsForServiceDate(date, [...items, item], [...versions, ...vs], checks)[0]?.priceLimit ?? null;
  assert.equal(quote([evidence], []), null);
  assert.equal(quote([evidence], [{ ...jan, registrationPricingVerified: false }]), null);
  assert.equal(quote([evidence], [{ ...jan, scope: "organisation" }]), null);
  assert.equal(quote([evidence], [{ ...jan, status: "draft" }]), null);
  assert.equal(quote([]), null);
  assert.equal(quote([{ ...evidence, registrationGroup: "0138" }]), null);
  assert.equal(quote([evidence, { ...evidence, status: "registered" }]), null);
  assert.equal(quote([evidence], [jan], differentiated, "2027-01-16"), null);
  const checks = [evidence, { ...evidence, status: "registered", effectiveFrom: "2027-01-16", effectiveTo: "2027-01-31" }];
  assert.equal(quote(checks, [jan], differentiated, "2027-01-15"), 130.77);
  assert.equal(quote(checks, [jan], differentiated, "2027-01-16"), 163.46);
  assert.equal(quote([{ ...evidence, status: "pending" }]), null);
  assert.equal(quote([{ ...evidence, status: "registered", registrationGroup: "0137" }]), null);
  assert.equal(quote([evidence]), 130.77);
  assert.equal(quote([{ ...evidence, status: "registered" }]), 163.46);
  assert.equal(quote([evidence], [jan], { ...differentiated, registrationPricing: { kind: "differentiated", unregisteredLimit: null } }), null);
  assert.equal(quote([], [jan], { ...differentiated, registrationPricing: { kind: "common" } }), 163.46);
});

test("January draft cannot bypass registration pricing with manual rates and leaves earlier saved rows untouched", async () => {
  const jan = { id: "jan", status: "active", effectiveFrom: "2027-01-01", scope: "platform", registrationPricingVerified: true };
  const price = { id: "eligible-item", pricingVersionId: jan.id, supportItemNumber: "04_102_0125_6_1", claimType: "", unitType: "hour",
    priceLimit: 163.46, registrationPricing: { kind: "differentiated", unregisteredLimit: 130.77 } };
  const earlier = { id: "existing", totalAmount: 244.86, status: "paid" };
  const agreement = { id: "agreement", invoiceRecipientType: "plan_managed", startDate: "2026-12-01", endDate: "2027-01-31" };
  const fixture = {
    shifts: [{ id: "new-shift", startTime: "2026-12-31T13:00:00Z", endTime: "2026-12-31T15:00:00Z", timezone: "Australia/Sydney",
      status: "completed", noteRecordId: "evidence", serviceAgreementId: agreement.id, participantId: "participant", participantName: "Synthetic" }],
    agreements: [agreement], invoices: [earlier], supportItems: [price], pricingVersions: [jan]
  };
  const selection = { shiftId: "new-shift", supportItemId: price.id, rateSource: "ndis_catalogue", approved: true };
  for (const rateSource of ["manual", "service_agreement"]) {
    const lower = await billingFixture({ ...fixture,
      agreementItems: [{ id: "lower", unitType: "hour", status: "active", agreedRate: 100, serviceAgreementId: agreement.id, supportItemNumber: price.supportItemNumber }],
      registrationChecks: [{ registrationGroup: "0125", status: "registered", effectiveFrom: "2027-01-01", effectiveTo: "2027-01-31" }]
    });
    const choice = { ...selection, rateSource, manualRate: 100, agreementItemId: "lower" };
    assert.match(lower.createInvoiceFromServices([{ ...choice, approved: false }], [], undefined, true).error, /Approve/);
    const draft = lower.createInvoiceFromServices([choice], [{ id: "evidence" }], undefined, true);
    assert.equal(draft.error, "");
    assert.equal(draft.invoice.totalAmount, 200);
  }
  const unverified = await billingFixture(fixture);
  assert.match(unverified.createInvoiceFromServices([selection], [], undefined, true).error, /provider's registration/);
  const billing = await billingFixture({ ...fixture, registrationChecks: [
    { registrationGroup: "0125", status: "unregistered", effectiveFrom: "2027-01-01", effectiveTo: "2027-01-02" }
  ] });
  const create = (override) => billing.createInvoiceFromServices([{ ...selection, ...override }], [{ id: "evidence" }], undefined, true);
  assert.match(create({ rateSource: "manual", manualRate: 163.46 }).error, /above the verified/);
  assert.match(create({ includeTravel: true }).error, /January travel/);
  const result = create({});
  assert.equal(result.error, "");
  assert.equal(result.invoice.totalAmount, 261.54);
  assert.equal(result.lines[0].ndisSupportItemId, price.id);
  assert.equal(result.lines[0].serviceDate, "2027-01-01");
  assert.equal(JSON.stringify(billing.getNativeBillingRecords().invoices.find((invoice) => invoice.id === "existing")), JSON.stringify(earlier));
});

test("a January draft and exports retain December and January weekday service rates", async () => {
  const code = "01_400_0104_1_1";
  const dates = ["2026-12-31", "2027-01-04"];
  const shifts = dates.map((day) => ({
    id: day, startTime: day + "T00:00:00Z", endTime: day + "T01:00:00Z", timezone: "Australia/Sydney",
    status: "completed", serviceAgreementId: "a", participantId: "fixture", participantName: "Synthetic"
  }));
  const base = { supportItemNumber: code, unitType: "hour", claimType: "", remoteType: "non_remote", priceLimit: 79.60 };
  const billing = await billingFixture({
    shifts, agreements: [{ id: "a", invoiceRecipientType: "plan_managed", startDate: dates[0], endDate: dates[1], invoiceRecipientName: "Fixture", invoiceRecipientEmail: "test@example.invalid" }],
    pricingVersions: [{ ...versions[1], effectiveTo: dates[0], status: "superseded" },
      { id: "jan", scope: "platform", status: "active", effectiveFrom: "2027-01-01", registrationPricingVerified: true }],
    supportItems: [{ ...base, id: "dec-item", pricingVersionId: "new" }, { ...base, id: "jan-item", pricingVersionId: "jan",
      registrationPricing: { kind: "differentiated", unregisteredLimit: 74.82 } }],
    registrationChecks: [{ registrationGroup: "0104", status: "unregistered", effectiveFrom: "2027-01-01", effectiveTo: "2027-01-31" }]
  });
  const result = billing.createInvoiceFromServices(dates.map((shiftId, i) => ({
    shiftId, supportItemId: i ? "jan-item" : "dec-item", rateSource: "ndis_catalogue", approved: true
  })), [], undefined, true);
  assert.equal(result.error, "");
  assert.equal(result.invoice.totalAmount, 154.42);
  const csv = billing.buildInvoiceCsv(result.invoice, result.lines);
  const { createInvoicePdf } = await load("lib/invoice-pdf.ts", { "node:zlib": await import("node:zlib") }, { TextEncoder });
  const pdf = Buffer.from(createInvoicePdf(result.invoice, result.lines, { organisationName: "Fixture" })).toString();
  assert.ok(pdf.includes("$154.42"));
  for (const [i, rate] of [79.60, 74.82].entries()) {
    assert.equal(result.lines[i].serviceDate, dates[i]);
    assert.equal(result.lines[i].rate, rate);
    assert.ok(csv.split("\n").some((line) => line.includes(dates[i]) && line.includes(String(rate))));
    assert.ok(pdf.includes("$" + rate.toFixed(2)));
  }
});

if (process.env.NDIS_JANUARY_V13_XLSX) test("reviewed January workbook keeps special payments out of selectable rates", async () => {
  const parser = await load("lib/ndis-catalogue-parser.ts", { jszip: { default: JSZip }, "@xmldom/xmldom": { DOMParser } }, { Buffer });
  const { importOfficialNdisPricingUpload } = await load("lib/ndis-pricing-monitor.ts", {
    "node:crypto": crypto, "@xmldom/xmldom": { DOMParser }, "@/lib/ndis-catalogue-parser": parser,
    "@/lib/ndis-pricing-pages": await load("lib/ndis-pricing-pages.ts"),
    "@/lib/ndis-registration-pricing": await load("lib/ndis-registration-pricing.ts")
  }, { Buffer, fetch: mockRest });
  const writes = {};
  async function mockRest(url, options) {
    const table = new URL(url).pathname.split("/").pop();
    if (!options.body) return Response.json([]);
    const body = JSON.parse(options.body);
    (writes[table] ??= []).push(...[body].flat());
    return Response.json([body]);
  }
  const path = process.env.NDIS_JANUARY_V13_XLSX;
  const file = new File([await readFile(path)], path.split(/[\\/]/).pop());
  const config = { url: "https://fixture.invalid", serviceKey: "fixture" };
  await importOfficialNdisPricingUpload(config, file, "2027-01-01");
  const [draft] = writes.ndis_pricing_versions;
  assert.equal(draft.status, "draft");
  assert.equal(draft.checksum, "7a973d5786f6a8ca854ed0b16415b28ad93b64356ad9b6d1a21fb193f4b3d7e3");
  const { sourceRows, rows, numericPairs, held } = draft.import_summary;
  assert.deepEqual([sourceRows, rows, numericPairs, held.length], [998, 2373, 2376, 3]);
  assert.deepEqual(held.map((item) => item.region), ["national", "remote", "very remote"]);
  assert.ok(held.every((item) => item.identifier === "Bereavement" && item.group === "0127" && item.unit === "MON"
    && item.registered === 104.45 && item.unregistered === "N/A" && item.status === "held_for_special_payment_review"));
  assert.match(writes.ndis_pricing_source_monitors[0].detail, /Bereavement/);
  const items = writes.ndis_support_items;
  assert.equal(items.length, rows);
  assert.ok(items.every((item) => item.price_limit > 0 && item.support_item_number !== "Bereavement"));
  for (const region of ["non_remote", "remote", "very_remote"]) {
    assert.equal(items.filter((item) => item.remote_type === region).length, 791);
  }
});
