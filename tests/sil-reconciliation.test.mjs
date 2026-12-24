import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { numericInput, weekEnd, reconcileSilWeek, summarizeSilInvoiceRecords } from "../lib/sil-reconciliation.ts";

const base = {
  method: "weekly", weekStart: "2027-01-04", agreementStart: "2027-01-01", agreementEnd: "2027-01-31",
  agreedRate: 1000, plannedSupportHours: 14, verifiedSupportHours: 12, plannedEligibleUnits: 14, verifiedEligibleUnits: 12,
  plannedLabourCost: 750, actualLabourCost: 830
};
test("weekly SIL uses the one agreed bundle, not shift hours or labour cost", () => {
  const result = reconcileSilWeek(base);
  assert.deepEqual(result, { fullWeek: true, forecast: 1000, verifiedValue: null, careGap: 2, labourVariance: 80 });
  assert.equal(reconcileSilWeek({ ...base, plannedEligibleUnits: 40, verifiedEligibleUnits: 38 }).forecast, 1000);
});

test("hourly SIL uses reviewed eligible units independently of support hours and payroll", () => {
  const result = reconcileSilWeek({ ...base, method: "hourly", agreedRate: 70 });
  assert.equal(result.forecast, 980);
  assert.equal(result.verifiedValue, 840);
  const separateUnits = reconcileSilWeek({ ...base, method: "hourly", agreedRate: 70, plannedSupportHours: 2, verifiedSupportHours: 2, plannedEligibleUnits: null, verifiedEligibleUnits: null });
  assert.equal(separateUnits.forecast, null);
  assert.equal(separateUnits.verifiedValue, null);
});

test("unknown method, missing units or costs and agreement boundaries do not create forecasts", () => {
  assert.equal(reconcileSilWeek({ ...base, method: "unknown" }).forecast, null);
  assert.equal(reconcileSilWeek({ ...base, agreementEnd: "2027-01-09" }).forecast, null);
  assert.equal(reconcileSilWeek({ ...base, agreementStart: "2027-01-05" }).forecast, null);
  assert.equal(reconcileSilWeek({ ...base, agreedRate: null, actualLabourCost: null }).labourVariance, null);
  assert.equal(reconcileSilWeek({ ...base, agreedRate: -5 }).forecast, null);
  assert.equal(reconcileSilWeek({ ...base, method: "hourly", agreedRate: 70, plannedEligibleUnits: 0 }).forecast, 0);
  assert.equal(reconcileSilWeek({ ...base, method: "hourly", agreedRate: 70, verifiedEligibleUnits: null }).verifiedValue, null);
  assert.equal(numericInput(""), null);
  assert.equal(numericInput("-1"), null);
  assert.equal(numericInput("0"), 0);
  assert.equal(weekEnd("2027-02-30"), null);
  assert.equal(weekEnd("2027-01-29"), "2027-02-04");
});

test("invoice states and unallocated amounts stay separate, scoped to agreement, participant and service date", () => {
  const invoice = (id, status, paymentStatus="unpaid", participantId="p") => ({ id, status, paymentStatus, participantId });
  const line = (id, invoiceId, amount, approvalStatus, serviceAgreementItemId="item", extra={}) => ({ id, invoiceId, amount, approvalStatus, serviceAgreementItemId, participantId:"p", serviceAgreementId:"a", serviceDate:"2027-01-05", ...extra });
  const totals = summarizeSilInvoiceRecords({ participantId:"p", agreementId:"a", start:"2027-01-04",
    items:[{ id:"item", participantId:"p", serviceAgreementId:"a", status:"active" }],
    invoices:[invoice("paid","paid","paid"),invoice("approved","approved"),invoice("draft","draft"),invoice("review","review_required"),invoice("void","void"),invoice("other","approved","unpaid","q")],
    lines:[
      line("l1","paid",300,"approved"),line("l2","approved",200,"approved",""),line("l3","draft",100,"draft"),
      line("l4","review",250,"needs_correction"),line("l5","void",70,"approved"),
      line("l6","approved",999,"approved","item",{serviceAgreementId:"different"}),
      line("l7","approved",999,"approved","item",{serviceDate:"2027-01-11"}),
      line("l8","other",10,"approved"),line("l1","paid",300,"approved"),
      line("l9","approved",40,"approved","archived"),
      line("l10","approved",999,"approved","item",{participantId:"q"})
    ]
  });
  assert.deepEqual(totals, { approvedLinked:300, approvedUnallocated:240, draft:100, review:250, voided:70, markedPaid:300, unresolved:2 });
});

test("pilot is off by default in existing gated billing workspace and has no writes", () => {
  const panel = readFileSync("components/billing/SilReconciliationPilot.tsx","utf8");
  const page = readFileSync("app/admin/billing/page.tsx","utf8");
  const workspace = readFileSync("components/billing/NativeBillingWorkspace.tsx","utf8");
  assert.match(page, /AdminGate permission="billing"/);
  assert.match(workspace, /NEXT_PUBLIC_ENABLE_SIL_RECONCILIATION_PILOT === "true" && selectedAgreement/);
  assert.match(workspace, /key=\{selectedAgreement.id\}/);
  assert.match(panel, /Not confirmed/);
  assert.match(panel, /w-full min-w-0 max-w-full/);
  assert.match(panel, /nothing is saved, invoiced or claimed/);
  assert.doesNotMatch(panel, /fetch\(|sessionStorage|localStorage|saveNative|createInvoice|supabaseRequest/);
});

test("the rendered billing panel begins unconfirmed and shows separate invoice states", async () => {
  const { createRequire } = await import("node:module");
  const { default: ts } = await import("typescript");
  const { default: React } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const helper = await import("../lib/sil-reconciliation.ts");
  const require = createRequire(import.meta.url);
  const compiled = ts.transpileModule(readFileSync("components/billing/SilReconciliationPilot.tsx", "utf8"), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS }
  }).outputText;
  const mod = { exports: {} };
  new Function("require", "module", "exports", compiled)(name => name === "@/lib/sil-reconciliation" ? helper : require(name), mod, mod.exports);
  const agreement = { id:"a", participantId:"p", agreementName:"Fictional agreement", participantName:"Fictional participant", startDate:"2027-01-04", endDate:"2027-01-31" };
  const records = { agreements:[agreement], agreementItems:[], invoices:[], invoiceLines:[] };
  const html = renderToStaticMarkup(React.createElement(mod.exports.SilReconciliationPilot, { agreement, records, rosterShifts:[] }));
  assert.match(html, /SIL weekly reconciliation \(pilot\)/);
  assert.match(html, /value="unknown" selected=""/);
  assert.match(html, /Approved, awaiting allocation/);
  assert.match(html, /Not established/);
  assert.match(html, /nothing is saved, invoiced or claimed/);
});
