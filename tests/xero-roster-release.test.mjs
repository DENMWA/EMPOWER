import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import ts from "typescript";

const require = createRequire(import.meta.url);
const callback = "https://empower-git-release-roster-core-dennismwangy-3717s-projects.vercel.app/api/xero/callback";
const staging = {
  VERCEL_GIT_COMMIT_REF: "release/roster-core",
  VERCEL_ENV: "preview",
  XERO_PAYROLL_PILOT: "true",
  XERO_REDIRECT_URI: callback,
  NEXT_PUBLIC_SUPABASE_URL: "https://zszaxthnldhxcrutredp.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: "test-value"
};
const tenant = "00000000-0000-4000-8000-000000000001";

async function load(path, overrides = {}) {
  const source = await readFile(new URL(path, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  });
  const exports = {};
  new Function("require", "exports", outputText)((id) => Object.hasOwn(overrides, id) ? overrides[id] : require(id), exports);
  return exports;
}

test("roster release accepts only its exact staging callback and leaves production unchanged", async () => {
  const { xeroRedirectUri } = await load("../lib/xero-payroll-server.ts");
  assert.equal(xeroRedirectUri(staging), callback);
  for (const override of [
    { VERCEL_ENV: "production" }, { XERO_PAYROLL_PILOT: "false" },
    { XERO_REDIRECT_URI: "https://www.empowernotes.org/api/xero/callback" },
    { NEXT_PUBLIC_SUPABASE_URL: "https://example.invalid" }, { SUPABASE_SERVICE_ROLE_KEY: "" }
  ]) assert.equal(xeroRedirectUri({ ...staging, ...override }), null);
  assert.equal(xeroRedirectUri({ VERCEL_ENV: "production", VERCEL_GIT_COMMIT_REF: "main" }),
    "https://www.empowernotes.org/api/xero/callback");
});

test("Xero must independently confirm one Australian demo organisation", async (t) => {
  const previous = process.env.VERCEL_GIT_COMMIT_REF;
  process.env.VERCEL_GIT_COMMIT_REF = "release/roster-core";
  t.after(() => {
    if (previous === undefined) delete process.env.VERCEL_GIT_COMMIT_REF;
    else process.env.VERCEL_GIT_COMMIT_REF = previous;
  });
  const { verifyRosterPilotDemo } = await load("../lib/xero-payroll-server.ts");
  let response;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, "https://api.xero.com/api.xro/2.0/Organisation");
    assert.equal(init.headers.get("xero-tenant-id"), tenant);
    return response;
  });
  const auDemo = { IsDemoCompany: true, CountryCode: "AU" };
  response = Response.json({ Organisations: [auDemo] });
  await verifyRosterPilotDemo("test", tenant);
  for (const Organisations of [
    [], [auDemo, auDemo], [{ ...auDemo, IsDemoCompany: false }], [{ ...auDemo, CountryCode: "NZ" }]
  ]) {
    response = Response.json({ Organisations });
    await assert.rejects(verifyRosterPilotDemo("test", tenant), { status: 403 });
  }
  response = new Response(null, { status: 401 });
  await assert.rejects(verifyRosterPilotDemo("test", tenant), { status: 502 });
});

test("Preview payroll rejects a worker, another organisation, and an unverified tenant before sending", async () => {
  const brics = "89548377-5894-4b5f-95d2-2b2236bc1613";
  const access = { allowed: true, organisationId: brics, role: "owner", userId: tenant };
  class XeroError extends Error {
    constructor(message, status = 400) { super(message); this.status = status; }
  }
  let name = "Demo Company (AU)";
  let accessTokenCalls = 0;
  const { POST } = await load("../app/api/xero/payroll/route.ts", {
    "next/server": { NextResponse: { json: Response.json } },
    "next/headers": {},
    "@/lib/security/server-access": { verifyServerAccess: async () => access },
    "@/lib/xero-payroll-server": {
      XeroError, rosterPilotOrganisation: brics, isRosterRelease: () => true,
      configured: () => true, xeroRedirectUri: () => callback,
      connection: async () => ({ tenant_id: tenant, tenant_name: name }),
      accessToken: async () => { accessTokenCalls++; return "test"; },
      verifyRosterPilotDemo: async () => { throw new XeroError("Not an Australian demo", 403); }
    }
  });
  const send = () => POST(new Request(new URL("/api/xero/payroll", callback), {
    method: "POST", body: JSON.stringify({ action: "send" })
  }));
  access.role = "support_worker";
  assert.equal((await send()).status, 403);
  access.role = "owner";
  access.organisationId = tenant;
  assert.equal((await send()).status, 403);
  access.organisationId = brics;
  name = "Live Company";
  assert.equal((await send()).status, 403);
  assert.equal(accessTokenCalls, 0);
  name = "Demo Company (AU)";
  assert.equal((await send()).status, 403);
  assert.equal(accessTokenCalls, 1);
});
