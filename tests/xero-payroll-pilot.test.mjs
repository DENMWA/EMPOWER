import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createRequire } from "node:module";
import ts from "typescript";

const require = createRequire(import.meta.url);
const alias = "empower-git-staging-roster-example.vercel.app";
const root = `https://${alias}`;
const env = {
  XERO_PAYROLL_PILOT: "true", VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: "staging/roster",
  VERCEL_BRANCH_URL: alias, XERO_REDIRECT_URI: root + "/api/xero/callback",
  NEXT_PUBLIC_SUPABASE_URL: "https://zszaxthnldhxcrutredp.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: "synthetic", XERO_CLIENT_ID: "synthetic", XERO_CLIENT_SECRET: "synthetic"
};
const id = (n) => `0059ee4c-6f94-4c30-ae81-${String(n).padStart(12, "0")}`;
const [user, employee, rate, calendar, shift, tenant, draftId, overtime] = [1, 2, 3, 4, 5, 6, 7, 11].map(id);
const period = { start: "2026-01-05", end: "2026-01-11", worker: user, employee };
const review = {
  reviewed: true, mapping: { ordinary: rate, overtime },
  allocations: [{ id: shift, ordinary: 300, penalty: 0, overtime: 60, unpaid: 30 }]
};
const paths = new Map();

function load(path, modules = {}, fetch = () => assert.fail("Unexpected network request")) {
  if (!paths.has(path)) {
    paths.set(path, ts.transpileModule(readFileSync(new URL("../" + path, import.meta.url), "utf8"), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
    }).outputText);
  }
  const exports = {};
  new Function("exports", "require", "fetch", paths.get(path))(exports, (name) => modules[name] || require(name), fetch);
  return exports;
}

const actualServer = load("lib/xero-payroll-server.ts");
const timesheetValidation = load("lib/xero-timesheet-validation.ts", { "@/lib/xero-payroll-server": actualServer });
const reviewedPay = load("lib/xero-reviewed-payroll.ts", { "@/lib/xero-payroll-server": actualServer });
const timeline = load("lib/roster-payroll-timeline.ts", {
  "@/lib/roster-payroll-export": load("lib/roster-payroll-export.ts")
});
const nextServer = { NextResponse: { json: Response.json.bind(Response), redirect: (url, opts) => new Response(null, {
  status: 307, headers: { ...opts.headers, Location: String(url) }
}) } };

function fakePayroll(options = {}) {
  let reserved = false;
  let draftLines = [];
  let multiplier = 1.5;
  const calls = [];
  const org = actualServer.pilotOrganisationId;
  const db = async (path, query, init) => {
    calls.push(["db", path, query, init]);
    if (path === "staff_invites") return [];
    if (path === "users") return [{ id: user, name: "Test worker", email: null }];
    if (path === "shift_staff") return options.multiple && !query.or
      ? [{ shift_id: shift, staff_user_id: user }, { shift_id: shift, staff_user_id: id(8) }]
      : [{ shift_id: shift, staff_user_id: user, staff_invite_id: null }];
    if (path === "support_shifts") return [{
      id: shift, actual_start_time: "2026-01-04T22:00:00Z", actual_end_time: "2026-01-05T04:30:00Z",
      shift_approved_at: "2026-01-05T07:00:00Z", shift_signed_off_by: user, status: "completed",
      shift_signoff_status: "approved", timezone: "Australia/Sydney", ...options.shiftFields
    }];
    if (path === "rpc/reserve_reviewed_xero_payroll_export") {
      if (reserved) return false;
      reserved = true;
      return true;
    }
    if (path === "xero_payroll_exports") return init?.method === "PATCH" ? [{ id: draftId }] : [];
    assert.fail("Unexpected storage request: " + path);
  };
  const route = load("app/api/xero/payroll/route.ts", {
    "next/headers": {},
    "next/server": nextServer,
    "@/lib/xero-reviewed-payroll": reviewedPay,
    "@/lib/xero-timesheet-validation": timesheetValidation,
    "@/lib/roster-payroll-timeline": timeline,
    "@/lib/security/server-access": { verifyServerAccess: async () => ({
      allowed: true, organisationId: options.org ?? org, role: options.role ?? "owner", userId: user
    }) },
    "@/lib/xero-payroll-server": {
      ...actualServer, pilotRedirectUri: () => actualServer.pilotRedirectUri(options.env ?? env), db,
      connection: async () => ({ tenant_id: tenant }), accessToken: async () => "fake",
      requireAustralianDemo: async () => {
        if (options.nonDemo) throw new actualServer.XeroError("Demo Company only", 403);
      },
      payroll: async (path) => path === "PayItems" ? { PayItems: { EarningsRates: [
        { EarningsRateID: rate, Name: "Ordinary Hours", CurrentRecord: true, EarningsType: "ORDINARYTIMEEARNINGS", RateType: "RATEPERUNIT", TypeOfUnits: "Hours" },
        { EarningsRateID: overtime, Name: "Overtime Hours", CurrentRecord: true, EarningsType: "OVERTIMEEARNINGS",
          RateType: "MULTIPLE", Multiplier: multiplier, IsExemptFromSuper: true }
      ] } } : { Employees: [{ EmployeeID: employee, Status: "ACTIVE", PayrollCalendarID: options.noCalendar ? null : calendar }] },
      xero: async (path, _token, _tenant, init) => {
        calls.push(["xero", path, init]);
        if (path.startsWith("/payroll.xro/2.0/Timesheets?")) {
          assert.equal(new URL(path, root).searchParams.get("filter"), `employeeId==${employee}`);
          if (options.unavailableHistory) return Response.json({ problem: { detail: "Could not read timesheets" } }, { status: 403 });
          return Response.json({ timesheets: (options.history ?? []).map((endDate) => ({ employeeID: employee, endDate })) });
        }
        if (options.ambiguous) return new Response(null, { status: 503 });
        if (init?.method === "POST" && options.rejection) {
          return Response.json(options.rejection, { status: 400, headers: { "xero-correlation-id": id(10) } });
        }
        if (init?.method === "POST") draftLines = JSON.parse(init.body).timesheetLines;
        return Response.json({ timesheet: { timesheetID: draftId, status: "Draft", employeeID: employee, payrollCalendarID: calendar,
          timesheetLines: options.readbackMismatch && !init ? [] : draftLines } });
      }
    }
  });
  const post = (data, origin = root) => route.POST(new Request(origin + "/api/xero/payroll", {
    method: "POST", body: JSON.stringify({ ...period, ...review, ...data })
  }));
  return { post, calls, org, changeRate: () => { multiplier = 2; } };
}

test("configuration requires the exact protected roster branch and Sydney project; disabled is the default", () => {
  assert.equal(actualServer.pilotRedirectUri(env), env.XERO_REDIRECT_URI);
  for (const patch of [
    { XERO_PAYROLL_PILOT: "" }, { VERCEL_ENV: "production" },
    { VERCEL_GIT_COMMIT_REF: "staging/finance" }, { NEXT_PUBLIC_SUPABASE_URL: "https://another-project.supabase.co" },
    { XERO_REDIRECT_URI: "https://www.empowernotes.org/api/xero/callback" },
    { XERO_REDIRECT_URI: env.XERO_REDIRECT_URI + "?test=true" }, { VERCEL_BRANCH_URL: "" }
  ]) assert.equal(actualServer.pilotRedirectUri({ ...env, ...patch }), null);
});

test("Xero must confirm the header-scoped organisation is its Australian demo tenant", async () => {
  const valid = { OrganisationID: id(9), CountryCode: "AU", IsDemoCompany: true, Version: "AU" };
  let entries = [valid];
  const server = load("lib/xero-payroll-server.ts", {}, (url, init) => {
    assert.equal(url, "https://api.xero.com/api.xro/2.0/Organisation");
    assert.equal(init.headers.get("xero-tenant-id"), tenant);
    return Response.json({ Organisations: entries });
  });
  await server.requireAustralianDemo("fake", tenant);
  entries = [{ IsDemoCompany: true, Version: "AU" }];
  await server.requireAustralianDemo("fake", tenant);
  for (const patch of [{ IsDemoCompany: false }, { CountryCode: "NZ" }, { IsDemoCompany: "true" },
    { CountryCode: undefined, Version: undefined }]) {
    entries = [{ ...valid, ...patch }];
    await assert.rejects(server.requireAustralianDemo("fake", tenant), { status: 403 });
  }
  entries = [valid, valid];
  await assert.rejects(server.requireAustralianDemo("fake", tenant), { status: 403 });
  await assert.rejects(server.requireAustralianDemo("fake", ""), { status: 502 });
});

test("existing Xero consent reconnects only a single verified Australian demo", async () => {
  const demo = { id: id(8), tenantId: tenant, tenantName: "Demo Company (AU)", tenantType: "ORGANISATION" };
  const event = id(9);
  const calls = [];
  let eventEntries = [];
  let entries = [demo];
  let demoFlag = true;
  const server = load("lib/xero-payroll-server.ts", {}, (url, init) => {
    const path = new URL(url).pathname + new URL(url).search;
    calls.push(path);
    if (path === "/connections?authEventId=" + event) return Response.json(eventEntries);
    if (path === "/connections") return Response.json(entries);
    assert.equal(path, "/api.xro/2.0/Organisation");
    assert.equal(init.headers.get("xero-tenant-id"), tenant);
    return Response.json({ Organisations: [{ CountryCode: "AU", IsDemoCompany: demoFlag }] });
  });
  assert.deepEqual(await server.getAuthorisedPilotConnection("fake", event), demo);
  assert.deepEqual(calls, ["/connections?authEventId=" + event, "/connections", "/api.xro/2.0/Organisation"]);
  calls.length = 0;
  entries = [demo, { ...demo, tenantId: id(10) }];
  await assert.rejects(server.getAuthorisedPilotConnection("fake", event), { status: 403 });
  assert.deepEqual(calls, ["/connections?authEventId=" + event, "/connections"]);
  calls.length = 0;
  eventEntries = [demo];
  demoFlag = false;
  await assert.rejects(server.getAuthorisedPilotConnection("fake", event), { status: 403 });
  assert.deepEqual(calls, ["/connections?authEventId=" + event, "/api.xro/2.0/Organisation"]);
});

test("callback accepts only the staging alias and the current one-time OAuth state", async () => {
  const values = new Map();
  const jar = { get: (name) => ({ value: values.get(name) }), set: (name, value) => values.set(name, value), delete: (name) => values.delete(name) };
  const route = load("app/api/xero/callback/route.ts", {
    "next/headers": { cookies: () => jar }, "next/server": nextServer,
    "@/lib/xero-payroll-server": {
      ...actualServer, pilotRedirectUri: () => env.XERO_REDIRECT_URI, open: JSON.parse, seal: JSON.stringify
    }
  });
  const invite = { state: "state", user, org: actualServer.pilotOrganisationId, expires: Date.now() + 10000 };
  values.set(actualServer.flowCookie, JSON.stringify(invite));
  assert.equal((await route.GET(new Request("https://www.empowernotes.org/api/xero/callback?code=demo&state=state"))).status, 404);
  const invalid = await route.GET(new Request(env.XERO_REDIRECT_URI + "?code=demo&state=wrong"));
  assert.equal(new URL(invalid.headers.get("Location")).searchParams.get("xero"), "cancelled");
  assert.equal(values.has(actualServer.returnCookie), false);
  values.set(actualServer.flowCookie, JSON.stringify(invite));
  const valid = await route.GET(new Request(env.XERO_REDIRECT_URI + "?code=demo&state=state"));
  assert.equal(valid.headers.get("Location"), root + "/admin/settings?xero=returned");
  assert.equal(values.has(actualServer.flowCookie), false);
  assert.equal(JSON.parse(values.get(actualServer.returnCookie)).code, "demo");
});

test("rejects unauthorised roles, other workspaces, other hostnames and non-demo tenants before storage or sending", async () => {
  for (const [config, origin, status] of [
    [{ role: "support_worker" }, root, 403], [{ org: id(9) }, root, 403], [{ nonDemo: true }, root, 403],
    [{}, "https://www.empowernotes.org", 409], [{ env: {} }, root, 404]
  ]) {
    const pilot = fakePayroll(config);
    assert.equal((await pilot.post({ action: "send" }, origin)).status, status);
    assert.deepEqual(pilot.calls, []);
  }
});

test("active v1 and v2 hourly multipliers are recognised without accepting fixed amounts or inactive rates", () => {
  const base = { EarningsType: "OVERTIMEEARNINGS", CurrentRecord: true, Name: "Demo overtime" };
  const items = reviewedPay.hourlyPayItems([
    { ...base, EarningsRateID: id(12), RateType: "MULTIPLE", Multiplier: 1.5 },
    { ...base, EarningsRateID: id(13), RateType: "MULTIPLEOFORDINARYEARNINGSRATE", MultipleOfOrdinaryEarningsRate: 2 },
    { ...base, EarningsRateID: id(14), RateType: "MULTIPLE", Multiplier: 0 },
    { ...base, EarningsRateID: id(15), RateType: "MULTIPLE", Multiplier: 1.5, CurrentRecord: false },
    { ...base, EarningsRateID: id(16), RateType: "FIXEDAMOUNT", Multiplier: 1.5 },
    { ...base, EarningsRateID: id(17), RateType: "MULTIPLE", Multiplier: 1.5, EarningsType: "ALLOWANCE" }
  ]);
  assert.deepEqual(items.map((item) => item.id), [id(12), id(13)]);
  assert.ok(items.every((item) => item.category === "overtime"));
});

test("preview is read-only; one draft sends separate same-date earnings lines and verifies Xero readback", async () => {
  const pilot = fakePayroll();
  const shifts = await (await pilot.post({ action: "shifts" })).json();
  assert.equal(shifts.rows[0].minutes, 390);
  assert.deepEqual(shifts.held, []);
  assert.deepEqual(shifts.timeline[0].segments.map(({ from, to }) => [from, to]), [[540, 930]]);
  const preview = await (await pilot.post({ action: "preview" })).json();
  assert.equal(preview.paidMinutes, 360);
  assert.equal(preview.unpaidMinutes, 30);
  assert.equal(preview.lines.length, 2);
  assert.equal((await pilot.post({ action: "send", fingerprint: preview.fingerprint })).status, 409);
  assert.equal((await pilot.post({ action: "send", fingerprint: "stale", confirmed: true })).status, 409);
  assert.ok(pilot.calls.every(([kind, path, init]) => (kind !== "xero" || !init) && path !== "rpc/reserve_reviewed_xero_payroll_export"));
  const args = { action: "send", fingerprint: preview.fingerprint, confirmed: true };
  assert.deepEqual(await (await pilot.post(args)).json(), { draftId, linesVerified: true });
  assert.equal((await pilot.post(args)).status, 409);
  const writes = pilot.calls.filter(([kind, , init]) => kind === "xero" && init?.method === "POST");
  assert.equal(writes.length, 1);
  const [, path, init] = writes[0];
  assert.equal(path, "/payroll.xro/2.0/Timesheets");
  assert.equal(init.method, "POST");
  const reservation = pilot.calls.find(([, path]) => path === "rpc/reserve_reviewed_xero_payroll_export");
  assert.equal(init.headers["Idempotency-Key"], JSON.parse(reservation[3].body).export_id);
  assert.equal(JSON.parse(reservation[3].body).review_snapshot.reviewedShifts[0].unpaid, 30);
  assert.deepEqual(JSON.parse(init.body), {
    employeeID: employee, payrollCalendarID: calendar, startDate: period.start, endDate: period.end,
    timesheetLines: [{ date: "2026-01-05", earningsRateID: rate, numberOfUnits: 5 },
      { date: "2026-01-05", earningsRateID: overtime, numberOfUnits: 1 }]
  });
});

test("timeline shows a verified overnight shift across midnight but cannot send it to Xero", async () => {
  const pilot = fakePayroll({ shiftFields: {
    actual_start_time: "2026-12-26T11:00:00Z", actual_end_time: "2026-12-26T19:00:00Z"
  } });
  const period = { start: "2026-12-22", end: "2026-12-28" };
  const shifts = await (await pilot.post({ action: "shifts", ...period })).json();
  const saturday = shifts.timeline.find(({ weekend }) => weekend === "Saturday");
  const sunday = shifts.timeline.find(({ weekend }) => weekend === "Sunday");
  assert.equal(saturday.publicHoliday, true);
  assert.equal(sunday.publicHoliday, false);
  assert.equal(shifts.timeline.at(-1).publicHoliday, true);
  assert.deepEqual(saturday.segments.map(({ from, to, held }) => [from, to, held]), [[1320, 1440, true]]);
  assert.deepEqual(sunday.segments.map(({ from, to, held }) => [from, to, held]), [[0, 360, true]]);
  assert.match(shifts.held[0].reason, /Overnight/);
  assert.equal((await pilot.post({ action: "send", ...period, confirmed: true })).status, 409);
  assert.ok(pilot.calls.every(([kind, path]) => kind !== "xero" && path !== "rpc/reserve_reviewed_xero_payroll_export"));
});

test("Sydney daylight saving keeps elapsed minutes distinct from the displayed 24-hour clock", () => {
  for (const [date, start, end, ranges, duration] of [
    ["2026-10-04", "2026-10-03T15:30Z", "2026-10-03T16:30Z", [[90, 120], [180, 210]], 60],
    ["2026-04-05", "2026-04-04T15:30Z", "2026-04-04T17:30Z", [[120, 210], [150, 180]], 120]
  ]) {
    const [day] = timeline.buildPayrollTimeline({ start: date, end: date },
      [{ id: "clock", start: Date.parse(start), end: Date.parse(end), held: false }]);
    assert.ok(day.clockChange);
    assert.deepEqual(day.segments.map(({ from, to }) => [from, to]), ranges);
    assert.equal(day.segments.reduce((sum, segment) => sum + segment.actualMinutes, 0), duration);
  }
});

test("multi-worker shifts and employees without a payroll calendar never send", async () => {
  for (const config of [{ multiple: true }, { noCalendar: true }]) {
    const pilot = fakePayroll(config);
    const preview = await (await pilot.post({ action: "preview" })).json();
    if (config.multiple) assert.match(preview.error, /unresolved/);
    const result = await pilot.post({ action: "send", fingerprint: preview.fingerprint, confirmed: true });
    assert.equal(config.multiple ? result.status : (await pilot.post({ action: "preview" })).status, config.multiple ? 409 : 422);
    if (config.noCalendar) assert.equal(result.status, 409);
    assert.ok(pilot.calls.every(([kind, path]) => kind !== "xero" && path !== "rpc/reserve_reviewed_xero_payroll_export"));
  }
});

test("pay categories, balanced allocations and explicit review cannot be bypassed", async () => {
  const pilot = fakePayroll();
  for (const patch of [
    { reviewed: false }, { mapping: { ordinary: rate } },
    { mapping: { ordinary: rate, overtime: rate } },
    { allocations: [{ ...review.allocations[0], unpaid: 0 }] },
    { allocations: [{ ...review.allocations[0], ordinary: 299.5 }] },
    { allocations: [{ ...review.allocations[0], id: id(32) }] }
  ]) assert.equal((await pilot.post({ action: "preview", ...patch })).status, 400);
  const preview = await (await pilot.post({ action: "preview" })).json();
  pilot.changeRate();
  assert.equal((await pilot.post({ action: "send", fingerprint: preview.fingerprint, confirmed: true })).status, 409);
  assert.ok(pilot.calls.every(([kind, path, init]) => (kind !== "xero" || !init) && path !== "rpc/reserve_reviewed_xero_payroll_export"));
});

test("unapproved and special work are held for the accountant; a readback mismatch cannot resend", async () => {
  for (const shiftFields of [{ shift_signoff_status: "finished" }, { support_type: "Sleepover" }, { travel_kilometres: 12 }, { actual_end_time: null }]) {
    const pilot = fakePayroll({ shiftFields });
    const shifts = await (await pilot.post({ action: "shifts" })).json();
    assert.equal(shifts.held.length, 1);
    assert.equal((await pilot.post({ action: "send", confirmed: true })).status, 409);
    assert.ok(pilot.calls.every(([kind, path]) => kind !== "xero" && path !== "rpc/reserve_reviewed_xero_payroll_export"));
  }
  const pilot = fakePayroll({ readbackMismatch: true });
  const { fingerprint } = await (await pilot.post({ action: "preview" })).json();
  const send = { action: "send", fingerprint, confirmed: true };
  assert.deepEqual(await (await pilot.post(send)).json(), { draftId, linesVerified: false });
  assert.equal((await pilot.post(send)).status, 409);
});

test("an unconfirmed send is left for reconciliation rather than automatically repeated", async () => {
  const pilot = fakePayroll({ ambiguous: true });
  const { fingerprint } = await (await pilot.post({ action: "preview" })).json();
  const args = { action: "send", fingerprint, confirmed: true };
  const response = await pilot.post(args);
  assert.equal(response.status, 502);
  assert.match((await response.json()).error, /reconciliation/);
  assert.equal((await pilot.post(args)).status, 409);
  assert.equal(pilot.calls.filter(([kind, , init]) => kind === "xero" && init?.method === "POST").length, 1);
  assert.ok(pilot.calls.every(([, , , init]) => init?.method !== "DELETE"));
});

test("preview blocks a period before an existing timesheet and fails closed if Xero history is unavailable", async () => {
  for (const [config, status, message] of [
    [{ history: ["2026-01-04T00:00:00", "2026-01-12T00:00:00"] }, 409, /ending 2026-01-12/],
    [{ unavailableHistory: true }, 502, /HTTP 403; Could not read timesheets/]
  ]) {
    const pilot = fakePayroll(config);
    const response = await pilot.post({ action: "preview" });
    assert.equal(response.status, status);
    assert.match((await response.json()).error, message);
    assert.ok(pilot.calls.every(([kind, path, init]) => (kind !== "xero" || !init) && path !== "rpc/reserve_reviewed_xero_payroll_export"));
  }
});

test("send rechecks history if a timesheet appeared after preview", async () => {
  const history = ["2026-01-04"];
  const pilot = fakePayroll({ history });
  const { fingerprint } = await (await pilot.post({ action: "preview" })).json();
  assert.ok(fingerprint);
  history.push("2026-01-11");
  const response = await pilot.post({ action: "send", fingerprint, confirmed: true });
  assert.equal(response.status, 409);
  assert.match((await response.json()).error, /ending 2026-01-11/);
  assert.ok(pilot.calls.every(([kind, path, init]) => (kind !== "xero" || !init) && path !== "rpc/reserve_reviewed_xero_payroll_export"));
});

test("a definitive Xero rejection keeps its field, reason and reference, but not raw payloads or credentials", async () => {
  const pilot = fakePayroll({ rejection: { problem: { invalidFields: [
    { name: "StartDate", reason: "Not a valid start date" },
    { name: "EarningsRateID", reason: "Check owner@example.invalid and Bearer synthetic-access-token" }
  ], invalidObjects: [{ privateDetails: "not for display" }] } } });
  const { fingerprint } = await (await pilot.post({ action: "preview" })).json();
  const response = await pilot.post({ action: "send", fingerprint, confirmed: true });
  assert.equal(response.status, 422);
  const { error } = await response.json();
  assert.match(error, /HTTP 400; StartDate: Not a valid start date/);
  assert.match(error, /reference 0059ee4c/);
  assert.doesNotMatch(error, /example\.invalid|synthetic-access-token|not for display/);
  assert.equal(pilot.calls.filter(([kind, path, , init]) => kind === "db" && path === "xero_payroll_exports" && init?.method === "DELETE").length, 1);
});

