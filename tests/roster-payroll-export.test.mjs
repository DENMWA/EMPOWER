import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import ts from "typescript";

function load(path, modules = {}, fetch = () => assert.fail("Unexpected network request")) {
  const { outputText } = ts.transpileModule(readFileSync(new URL("../" + path, import.meta.url), "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  });
  const exports = {};
  new Function("exports", "require", "fetch", outputText)(exports, (name) => {
    assert.ok(modules[name], `Unexpected module: ${name}`);
    return modules[name];
  }, fetch);
  return exports;
}

const calc = load("lib/roster-payroll-export.ts");
const period = { start: "2026-12-28", end: "2027-01-04" };
const worker = "4014fc7f-589e-49a8-ba09-85de89ba6408";
const invite = "24ecb716-024a-4a34-a00b-3e0a0f5d715d";
const shift = "8e811aa2-90bf-44db-b447-7dfc4dfd2462";
const others = "653c4160-4987-4a5e-9215-a92de610fe0e";
const row = (patch = {}, staff = {}) => ({
  staff_user_id: worker, staff_invite_id: invite, ...staff,
  support_shifts: {
    id: shift, source_roster_shift_id: shift, start_time: "2026-12-29T02:00:00Z",
    actual_start_time: "2026-12-29T02:00:00Z", actual_end_time: "2026-12-29T04:00:00Z",
    shift_approved_at: "2026-12-29T06:00:00Z", shift_signoff_status: "approved", shift_signed_off_by: worker,
    support_type: "Community access", timezone: "Australia/Sydney",
    participant_id: "secret-client-id", participant_name: "secret-client-name", shift_signoff_note: "secret-care-note",
    location: "secret-house", rate: "secret-rate", ...patch
  }
});
const staff = new Map([[invite, { name: "Roster Pilot Owner (test worker)", employment_type: "other" }]]);
const build = (rows, range = period, invites = staff) => calc.buildPayrollCsv(range, rows, new Map(), invites);

test("BRICS fixture exports one approved shift, a day subtotal and a period total without client data", () => {
  const result = build([row(), row(), row({ id: others })]);
  assert.equal(result.shiftCount, 1);
  assert.equal(result.reviewCount, 0);
  assert.match(result.csv, /"Period total".*"2\.0000"/);
  assert.match(result.csv, /"Day subtotal".*"2026-12-29".*"2\.0000"/);
  assert.match(result.csv, /"Approved shift".*"2026-12-29 13:00:00","2026-12-29 15:00:00","2\.0000"/);
  assert.match(result.csv, /Employment type unverified/);
  assert.doesNotMatch(result.csv, /secret-|Community access/);
});

test("possible penalties, overtime, meal breaks and a public holiday are flagged without turning them into pay lines", () => {
  const result = build([
    row({ source_roster_shift_id: null, actual_start_time: "2026-12-27T21:00:00Z", actual_end_time: "2026-12-28T09:00:00Z" }),
    row({ id: others, source_roster_shift_id: null, actual_start_time: "2027-01-02T11:00:00Z", actual_end_time: "2027-01-02T21:00:00Z", support_type: "Sleepover - unwanted free text" })
  ]);
  assert.match(result.csv, /NSW public holiday/);
  assert.match(result.csv, /Long shift: review possible overtime/);
  assert.match(result.csv, /Confirm meal break/);
  assert.match(result.csv, /Weekend: review penalty rates/);
  assert.match(result.csv, /Overnight shift/);
  assert.match(result.csv, /Sleepover: review allowance and active work/);
  assert.doesNotMatch(result.csv, /unwanted free text/);
  assert.equal((result.csv.match(/"Day subtotal"/g) || []).length, 1);
});

test("flags same-day work periods and excludes overlaps, unsigned or incomplete work and boundary-spanning hours", () => {
  const conflict = row({ id: others, source_roster_shift_id: null });
  assert.equal(build([row(), conflict]).reviewCount, 2);
  assert.match(build([row(), conflict]).csv, /Multiple work periods.*Overlapping clocks/);
  const pending = build([row({ shift_approved_at: null })]);
  assert.match(pending.csv, /Manager approval pending/);
  assert.doesNotMatch(pending.csv, /"2\.0000"/);
  const unverified = build([row({ shift_signed_off_by: others })]);
  assert.match(unverified.csv, /Worker clock not individually verified/);
  assert.doesNotMatch(unverified.csv, /13:00:00/);
  assert.match(build([row({ actual_end_time: null })]).csv, /Clock times missing/);
  assert.match(build([row({ timezone: null })]).csv, /Work timezone unverified/);
  const crossing = build([row({ actual_end_time: "2026-12-29T14:00:00Z" })], { start: "2026-12-29", end: "2026-12-29" });
  assert.match(crossing.csv, /Crosses pay-period boundary/);
  assert.equal(crossing.reviewCount, 1);
});

test("groups one person's invite and user assignments, keeps local dates, and neutralizes spreadsheet formulas", () => {
  const result = build([row({}, { staff_invite_id: null }), row()], period,
    new Map([[invite, { name: "\n @sum(1,2)\"\r\n", employment_type: "casual" }]]));
  assert.equal(result.shiftCount, 1);
  assert.ok(result.csv.includes(`"'  @sum(1,2)"" "`));
  assert.equal(calc.payrollLocalDate(Date.parse("2026-12-28T14:00:00Z")), "2026-12-29");
  assert.equal(calc.parsePayrollPeriod("2026-02-30", "2026-03-15"), null);
  assert.equal(calc.parsePayrollPeriod("2026-01-01", "2026-02-01"), null);
});

function setup({ access = { allowed: true, role: "owner", organisationId: calc.payrollPilotOrgId }, env = {} } = {}) {
  const calls = [];
  const route = load("app/api/admin/roster/payroll-export/route.ts", {
    "@/lib/security/server-access": { verifyServerAccess: async (_request, mode, permission) => {
      assert.deepEqual([mode, permission], ["admin", "settings"]);
      return access;
    } },
    "@/lib/roster-payroll-export": { ...calc, rosterPayrollExportEnabled: () => calc.rosterPayrollExportEnabled({
      VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: "staging/roster", NEXT_PUBLIC_SUPABASE_URL: calc.payrollPilotDatabase,
      SUPABASE_SERVICE_ROLE_KEY: "synthetic", ...env
    }) }
  }, async (url, init) => {
    const target = new URL(url);
    assert.equal(target.origin, calc.payrollPilotDatabase);
    assert.equal(target.searchParams.get("organisation_id"), `eq.${calc.payrollPilotOrgId}`);
    assert.equal(init.method ?? "GET", "GET");
    assert.doesNotMatch(target.searchParams.get("select"), /participant|invoice|note|address|location|email/);
    calls.push(target);
    return Response.json(target.pathname.endsWith("shift_staff") ? [row()] :
      target.pathname.endsWith("staff_invites") ? [{ id: invite, name: "Test worker" }] : [{ id: worker, name: "Test worker" }]);
  });
  const run = (query = new URLSearchParams(period)) => route.GET(new Request(`https://preview.vercel.app/api/admin/roster/payroll-export?${query}`));
  return { calls, run };
}

test("CSV endpoint is read-only and scopes staff and shifts to the verified workspace", async () => {
  const previous = process.env.SUPABASE_SERVICE_ROLE_KEY;
  process.env.SUPABASE_SERVICE_ROLE_KEY = "synthetic";
  try {
    const { calls, run } = setup();
    const response = await run();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.match(response.headers.get("content-disposition"), /^attachment;/);
    assert.equal(response.headers.get("x-payroll-shift-count"), "1");
    assert.match(await response.text(), /Approved shift/);
    assert.equal(calls.length, 3);
    assert.equal(calls[0].searchParams.get("support_shifts.organisation_id"), `eq.${calc.payrollPilotOrgId}`);
  } finally {
    if (previous === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = previous;
  }
});

test("export denies production, Finance, other workspaces, restricted managers and unsigned users", async () => {
  for (const cases of [
    { status: 404, env: { VERCEL_ENV: "production" } },
    { status: 404, env: { VERCEL_GIT_COMMIT_REF: "staging/finance" } },
    { status: 404, env: { NEXT_PUBLIC_SUPABASE_URL: "https://another.supabase.co" } },
    { status: 403, access: { allowed: true, role: "owner", organisationId: others } },
    { status: 403, access: { allowed: true, role: "team_leader", organisationId: calc.payrollPilotOrgId } },
    { status: 401, access: { allowed: false, status: 401, reason: "Sign in." } }
  ]) {
    const { run, calls } = setup(cases);
    assert.equal((await run()).status, cases.status);
    assert.equal(calls.length, 0);
  }
  assert.equal((await setup().run("start=2026-02-30&end=2026-03-05")).status, 400);
});
