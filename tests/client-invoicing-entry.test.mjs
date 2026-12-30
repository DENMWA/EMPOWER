import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

const source = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const exports = {};
vm.runInNewContext(ts.transpileModule(await source("lib/client-invoicing-entry.ts"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText, { exports, URLSearchParams });

const { clientInvoicingHref, getClientInvoicingEntry, selectInvoicingClient, selectInvoicingServices,
  clientInvoicingPilotEnabled, nextClientInvoiceNumber } = exports;

test("a client handoff is pinned, and a missing or ambiguous client never falls back", () => {
  const clients = [{ id: "first" }, { id: "intended" }];
  const entry = getClientInvoicingEntry({ clientId: "intended" });
  assert.equal(selectInvoicingClient(clients, "first", entry), clients[1]);
  for (const invalid of ["other-workspace", "", ["first", "intended"]]) {
    assert.equal(selectInvoicingClient(clients, "first", getClientInvoicingEntry({ clientId: invalid })), undefined);
  }
  assert.equal(selectInvoicingClient(clients, "", getClientInvoicingEntry({})), clients[0]);
});

test("links reuse the billing workspace and treat client IDs as data", () => {
  assert.equal(clientInvoicingHref("test&view=agreement"), "/admin/billing?clientId=test%26view%3Dagreement");
  assert.equal(clientInvoicingHref("test", "agreement"), "/admin/billing?clientId=test&view=agreement");
  assert.equal(getClientInvoicingEntry({ clientId: "test", view: "agreement" }).view, "agreement");
  assert.equal(getClientInvoicingEntry({ clientId: "test", view: ["agreement", "invoice"] }).view, "invoice");
});

test("draft actions only see selected services for the current client and period", () => {
  const delivered = [{ id: "primary", participantId: "intended" }, { id: "other", participantId: "different" }];
  const selection = { primary: true, other: true, outsidePeriod: true };
  assert.deepEqual(Object.keys(selectInvoicingServices(delivered, selection, "intended")), ["primary"]);
  assert.deepEqual(Object.keys(selectInvoicingServices(delivered, selection, undefined)), []);
});

test("only roster Preview enables the handoff and scoped invoices use the workspace sequence", () => {
  assert.equal(clientInvoicingPilotEnabled({ VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: "staging/roster" }), true);
  assert.equal(clientInvoicingPilotEnabled({ VERCEL_ENV: "production", VERCEL_GIT_COMMIT_REF: "staging/roster" }), false);
  assert.equal(clientInvoicingPilotEnabled({ VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: "staging/finance" }), false);
  assert.equal(nextClientInvoiceNumber("EN-2026-", "EN-2026-00019"), "EN-2026-00020");
  assert.throws(() => nextClientInvoiceNumber("EN-2026-", "EN-2026-99999"));
});

test("the scoped load uses the verified client and never runs roster reconciliation or invoice writes", async () => {
  const page = await source("app/admin/billing/page.tsx");
  const profile = await source("components/participants/ClientProfiles.tsx");
  const workspace = await source("components/billing/NativeBillingWorkspace.tsx");
  const client = await source("lib/client-records.ts");
  assert.match(page, /<AdminGate permission="billing">/);
  assert.match(profile, /fetch\("\/api\/auth\/access\?mode=admin&permission=billing"/);
  assert.match(workspace, /const selections = Object.entries\(visibleInvoiceSelections\)/);
  const scoped = workspace.slice(workspace.indexOf("async function loadClientWorkspace"), workspace.indexOf("async function loadRecords"));
  assert.match(scoped, /getVerifiedBillingClient\(entry!?\.clientId, organisationId\)/);
  assert.match(scoped, /expectedOrganisationId: organisationId/);
  assert.match(scoped, /activeOrganisationUpdatedEvent/);
  assert.doesNotMatch(scoped, /reconcileCompletedRosterServices|loadTenantRosterShifts|saveNativeInvoiceBundleToCloud/);
  const verified = client.slice(client.indexOf("export async function getVerifiedBillingClient"), client.indexOf("export async function saveTenantClient"));
  assert.match(verified, /organisation_id: `eq\.\$\{organisationId\}`/);
  assert.doesNotMatch(verified, /getStoredClients|mergeClientRecords/);
});

