import { createHash, randomBytes, randomUUID } from "node:crypto";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { verifyServerAccess } from "@/lib/security/server-access";
import {
  accessToken, connection, cookieOptions, db, exchange, flowCookie, isId, open,
  payroll, pilotOrganisationId, pilotRedirectUri, requireAustralianDemo, returnCookie, seal, xero, XeroError
} from "@/lib/xero-payroll-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const readOnly = { "Cache-Control": "private, no-store" };
const dayMs = 86400000;
const sydney = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Australia/Sydney", year: "numeric", month: "2-digit", day: "2-digit"
});

type Shift = {
  id: string; source_roster_shift_id: string | null; start_time: string; actual_start_time: string | null; actual_end_time: string | null;
  shift_signed_off_by: string | null; shift_approved_at: string; status: string;
};
type Assignment = { shift_id: string; staff_user_id: string | null; staff_invite_id: string | null };
type Employee = { EmployeeID: string; FirstName: string; LastName: string; Status: string; PayrollCalendarID?: string };
type Rate = { EarningsRateID: string; Name: string; CurrentRecord?: boolean; RateType?: string; TypeOfUnits?: string };
type Export = { id: string; draft_id: string | null; employee_id: string; period_start: string; period_end: string };
type Choice = { start: string; end: string; worker: string; employee: string; rate: string };
type Timesheet = { timesheetID?: string; status?: string; employeeID?: string; payrollCalendarID?: string };

function dateKey(ms: number) {
  const parts = sydney.formatToParts(ms);
  return ["year", "month", "day"].map((part) => parts.find((entry) => entry.type === part)?.value).join("-");
}

function day(value: unknown) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
  const ms = Date.parse(value + "T00:00:00Z");
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value ? ms : NaN;
}

function fail(error: unknown) {
  return NextResponse.json({ error: error instanceof XeroError ? error.message : "The Xero request could not be completed." },
    { status: error instanceof XeroError ? error.status : 502, headers: readOnly });
}

function ok(data: unknown) {
  return NextResponse.json(data, { headers: readOnly });
}

async function authorised(request: Request) {
  const access = await verifyServerAccess(request, "admin", "settings");
  if (!access.allowed) throw new XeroError(access.reason, access.status);
  if (!["owner", "admin", "sole_provider"].includes(access.role)) {
    throw new XeroError("Organisation-wide administrator access is required for Xero payroll.", 403);
  }
  if (access.organisationId !== pilotOrganisationId) {
    throw new XeroError("Xero Payroll is unavailable in this workspace.", 403);
  }
  return access;
}

async function connect(org: string, user: string, redirectUri: string) {
  const jar = cookies();
  let flow: { code: string; user: string; org: string; expires: number };
  try { flow = open(jar.get(returnCookie)?.value || "", "return"); }
  catch { throw new XeroError("The Xero connection expired. Start again."); }
  if (flow.user !== user || flow.org !== org || flow.expires < Date.now()) {
    throw new XeroError("Return to the EmpowerNotes workspace that started this connection.", 403);
  }
  jar.delete(returnCookie);
  const tokens = await exchange({ grant_type: "authorization_code", code: flow.code, redirect_uri: redirectUri });
  const claims = JSON.parse(Buffer.from(tokens.access.split(".")[1] || "", "base64url").toString()) as { authentication_event_id?: unknown };
  if (!isId(claims.authentication_event_id)) throw new XeroError("Xero did not identify the organisation approval.", 502);
  const response = await xero("/connections?authEventId=" + claims.authentication_event_id, tokens.access);
  if (!response.ok) throw new XeroError("Xero organisations could not be loaded.", 502);
  const choices = await response.json() as Array<{ id: string; tenantId: string; tenantName: string; tenantType: string }>;
  const selected = choices[0];
  if (choices.length !== 1 || selected.tenantType !== "ORGANISATION" || !isId(selected.id) || !isId(selected.tenantId)) {
    throw new XeroError("Reconnect and authorise exactly one Xero organisation.");
  }
  await requireAustralianDemo(tokens.access, selected.tenantId);
  const prior = await connection(org);
  if (prior && prior.tenant_id !== selected.tenantId) throw new XeroError("Disconnect the current Xero organisation before connecting another.", 409);
  await payroll("Employees?page=1", tokens.access, selected.tenantId);
  const values = {
    organisation_id: org, tenant_id: selected.tenantId, connection_id: selected.id,
    tenant_name: selected.tenantName, credentials: seal(tokens, `tokens:${org}:${selected.tenantId}`),
    connected_by: user, refresh_lock_until: null
  };
  if (prior) {
    const [updated] = await db<unknown[]>("xero_payroll_connections", {
      organisation_id: `eq.${org}`, credentials: `eq.${prior.credentials}`
    }, { method: "PATCH", body: JSON.stringify(values) });
    if (!updated) throw new XeroError("The connection changed. Reconnect again.", 409);
  } else {
    await db("xero_payroll_connections", {}, { method: "POST", body: JSON.stringify(values) });
  }
}

export async function GET(request: Request) {
  try {
    const redirectUri = pilotRedirectUri();
    if (!redirectUri) return ok({ configured: false });
    const { organisationId: org } = await authorised(request);
    if (new URL(request.url).origin !== new URL(redirectUri).origin) {
      throw new XeroError("Open the protected roster branch URL to connect Xero.", 409);
    }
    const current = await connection(org);
    return ok({ configured: true, organisation: current?.tenant_name || null });
  } catch (error) { return fail(error); }
}

export async function POST(request: Request) {
  try {
    const redirectUri = pilotRedirectUri();
    if (!redirectUri) throw new XeroError("Xero Payroll pilot unavailable.", 404);
    const { organisationId: org, userId: user } = await authorised(request);
    if (new URL(request.url).origin !== new URL(redirectUri).origin) {
      throw new XeroError("Open the protected roster branch URL to connect Xero.", 409);
    }
    const body = await request.json().catch(() => null);
    if (body?.action === "begin") {
      const state = randomBytes(32).toString("base64url");
      cookies().set(flowCookie, seal({ state, org, user, expires: Date.now() + 600000 }, "flow"), cookieOptions);
      const url = new URL("https://login.xero.com/identity/connect/authorize");
      url.search = new URLSearchParams({
        response_type: "code", client_id: process.env.XERO_CLIENT_ID!, redirect_uri: redirectUri, state,
        scope: "offline_access accounting.settings.read payroll.employees.read payroll.settings.read payroll.timesheets"
      }).toString();
      return ok({ url: url.href });
    }
    if (body?.action === "connect") {
      await connect(org, user, redirectUri);
      return ok({ connected: true });
    }
    const current = await connection(org);
    if (!current) throw new XeroError("Connect Xero first.", 409);
    const token = await accessToken(current);
    await requireAustralianDemo(token, current.tenant_id);
    if (body?.action === "disconnect") {
      const response = await xero("/connections/" + current.connection_id, token, undefined, { method: "DELETE" });
      if (!response.ok && response.status !== 404) throw new XeroError("Xero could not disconnect this organisation.", 502);
      await db("xero_payroll_connections", { organisation_id: `eq.${org}`, connection_id: `eq.${current.connection_id}` }, { method: "DELETE" });
      return ok({ connected: false });
    }
    if (body?.action === "options") return ok(await options(org, token, current.tenant_id));
    if (body?.action === "preview" || body?.action === "send") {
      const draft = await buildDraft(org, body);
      const fingerprint = createHash("sha256").update(JSON.stringify(draft)).digest("hex");
      if (body.action === "preview") return ok({
        fingerprint, rows: draft.rows.map(({ id, date, hours }) => ({ id, date, hours })), blocked: draft.blocked
      });
      if (body.fingerprint !== fingerprint || draft.blocked || !draft.rows.length || body.confirmed !== true) {
        throw new XeroError("Approved hours changed or need review. Refresh the preview before sending.", 409);
      }
      const { employees, rates } = await options(org, token, current.tenant_id);
      if (!employees.some((item) => item.id === draft.choice.employee) || !rates.some((item) => item.id === draft.choice.rate)) {
        throw new XeroError("Choose an active Xero employee and a valid earnings rate.");
      }
      const employee = await payroll<{ Employees?: Employee[] }>("Employees/" + draft.choice.employee, token, current.tenant_id);
      const match = employee.Employees?.find((item) => item.EmployeeID === draft.choice.employee && item.Status === "ACTIVE");
      const calendar = match?.PayrollCalendarID;
      if (!isId(calendar) || calendar === "00000000-0000-0000-0000-000000000000") {
        throw new XeroError("This Xero employee needs a payroll calendar before a draft can be sent.", 422);
      }
      return ok(await sendDraft(org, user, current.tenant_id, token, calendar, draft));
    }
    throw new XeroError("Choose a Xero payroll action.");
  } catch (error) { return fail(error); }
}

async function options(org: string, token: string, tenant: string) {
  const [staff, users, items, exports] = await Promise.all([
    db<Array<{ id: string; name: string }>>("staff_invites", { select: "id,name", organisation_id: `eq.${org}` }),
    db<Array<{ id: string; name: string }>>("users", { select: "id,name", organisation_id: `eq.${org}` }),
    payroll<{ PayItems?: { EarningsRates?: Rate[] } }>("PayItems", token, tenant),
    db<Export[]>("xero_payroll_exports", { select: "id,draft_id,employee_id,period_start,period_end", organisation_id: `eq.${org}`, tenant_id: `eq.${tenant}`, order: "created_at.desc", limit: "20" })
  ]);
  const employees: Employee[] = [];
  for (let page = 1; page <= 20; page++) {
    const result = await payroll<{ Employees?: Employee[] }>("Employees?page=" + page, token, tenant);
    const rows = result.Employees || [];
    employees.push(...rows);
    if (rows.length < 100) break;
    if (page === 20) throw new XeroError("The Xero employee list exceeds the supported limit.", 422);
  }
  return {
    workers: [...staff.map((item) => ({ id: item.id, name: item.name + " (staff)" })),
      ...users.filter((item) => !staff.some((invite) => item.id === invite.id)).map((item) => ({ id: item.id, name: item.name + " (user)" }))],
    employees: employees.filter((item) => item.Status === "ACTIVE").map((item) => ({
      id: item.EmployeeID, name: [item.FirstName, item.LastName].filter(Boolean).join(" ")
    })),
    rates: (items.PayItems?.EarningsRates || []).filter((rate) => rate.CurrentRecord !== false && rate.RateType === "RATEPERUNIT" && /^hours?$/i.test(rate.TypeOfUnits || "")).map((rate) => ({ id: rate.EarningsRateID, name: rate.Name })),
    exports
  };
}

async function buildDraft(org: string, body: Partial<Choice>) {
  const { start, end, worker, employee, rate } = body;
  const first = day(start);
  const last = day(end);
  if (!start || !end || !isId(worker) || !isId(employee) || !isId(rate) ||
      !Number.isFinite(first) || !Number.isFinite(last) || last < first || last - first >= 31 * dayMs) {
    throw new XeroError("Choose staff, an employee, an earnings rate and a pay period of up to 31 days.");
  }
  const scope = { organisation_id: `eq.${org}` };
  const matches = await db<Assignment[]>("shift_staff", {
    ...scope, select: "shift_id,staff_user_id,staff_invite_id,support_shifts!inner(id)",
    or: `(staff_user_id.eq.${worker},staff_invite_id.eq.${worker})`,
    "support_shifts.shift_signoff_status": "eq.approved",
    "support_shifts.or": `(and(actual_start_time.gte.${new Date(first - dayMs).toISOString()},actual_start_time.lt.${new Date(last + dayMs).toISOString()}),and(actual_start_time.is.null,start_time.gte.${new Date(first - dayMs).toISOString()},start_time.lt.${new Date(last + dayMs).toISOString()}))`,
    limit: "501"
  });
  if (matches.length > 500) throw new XeroError("This pay period has too many shifts for one export.", 422);
  const ids = Array.from(new Set(matches.map((item) => item.shift_id))).sort();
  const rows: Array<{ id: string; date: string; hours: number; units: number; started: number; ended: number }> = [];
  let blocked = 0;
  for (let offset = 0; offset < ids.length; offset += 50) {
    const inSet = `in.(${ids.slice(offset, offset + 50).join(",")})`;
    const [shifts, assignments] = await Promise.all([
      db<Shift[]>("support_shifts", {
        ...scope, id: inSet, shift_signoff_status: "eq.approved",
        select: "id,source_roster_shift_id,start_time,actual_start_time,actual_end_time,shift_signed_off_by,shift_approved_at,status"
      }),
      db<Assignment[]>("shift_staff", {
        ...scope, shift_id: inSet, select: "shift_id,staff_user_id,staff_invite_id"
      })
    ]);
    for (const shift of shifts) {
      if (shift.source_roster_shift_id && shift.source_roster_shift_id !== shift.id) continue;
      const started = Date.parse(shift.actual_start_time || "");
      const ended = Date.parse(shift.actual_end_time || "");
      const rostered = Date.parse(shift.start_time);
      const relevant = Number.isFinite(started) ? started : rostered;
      if (!Number.isFinite(relevant)) { blocked++; continue; }
      const date = dateKey(relevant);
      if (date < start || date > end) continue;
      if (!Number.isFinite(started)) { blocked++; continue; }
      const workers = assignments.filter((assignment) => assignment.shift_id === shift.id);
      const sole = workers[0];
      if (!Number.isFinite(ended) || ended <= started || dateKey(ended - 1) !== date ||
          !shift.shift_approved_at || shift.status !== "completed" ||
          workers.length !== 1 || !sole.staff_user_id || sole.staff_user_id !== shift.shift_signed_off_by ||
          (worker !== sole.staff_user_id && worker !== sole.staff_invite_id)) {
        blocked++;
        continue;
      }
      const units = ended - started;
      rows.push({ id: shift.id, date, hours: units / 3600000, units, started, ended });
    }
  }
  rows.sort((a, b) => a.started - b.started || a.id.localeCompare(b.id));
  let lastEnd = 0;
  for (const row of rows) {
    if (row.started < lastEnd) blocked++;
    lastEnd = Math.max(lastEnd, row.ended);
  }
  return { choice: { start, end, worker, employee, rate }, rows, blocked };
}

async function sendDraft(org: string, user: string, tenant: string, token: string, calendar: string, draft: Awaited<ReturnType<typeof buildDraft>>) {
  const { start, end, employee, rate } = draft.choice;
  const id = randomUUID();
  const reserved = await db<boolean>("rpc/reserve_xero_payroll_export", {}, {
    method: "POST", body: JSON.stringify({
      export_id: id, org_id: org, xero_tenant: tenant, employee,
      starts: start, ends: end, shift_ids: draft.rows.map((row) => row.id), actor_id: user
    })
  });
  if (!reserved) throw new XeroError("This pay period or one of its shifts has already been sent or needs reconciliation.", 409);

  const units = new Map<string, number>();
  for (const row of draft.rows) units.set(row.date, (units.get(row.date) || 0) + row.units);
  const match = { id: `eq.${id}`, organisation_id: `eq.${org}` };
  try {
    const response = await xero("/payroll.xro/2.0/Timesheets", token, tenant, {
      method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": id },
      body: JSON.stringify({
        employeeID: employee, payrollCalendarID: calendar, startDate: start, endDate: end,
        timesheetLines: Array.from(units, ([date, ms]) => ({
          date, earningsRateID: rate, numberOfUnits: Number((ms / 3600000).toFixed(4))
        }))
      })
    });
    if ([400, 401, 403, 422, 429].includes(response.status)) {
      await db("xero_payroll_exports", match, { method: "DELETE" });
      throw new XeroError("Xero rejected the draft. Check the employee pay period, earnings rate and existing timesheets in Xero.", 422);
    }
    const result = response.ok ? await response.json() as { timesheet?: Timesheet } : null;
    const saved = result?.timesheet;
    if (!saved || !isId(saved.timesheetID) || saved.status !== "Draft" ||
        saved.employeeID?.toLowerCase() !== employee.toLowerCase() ||
        saved.payrollCalendarID?.toLowerCase() !== calendar.toLowerCase()) throw new Error();
    const [updated] = await db<Export[]>("xero_payroll_exports", match, {
      method: "PATCH", body: JSON.stringify({ draft_id: saved.timesheetID })
    });
    if (!updated) throw new Error();
    return { draftId: saved.timesheetID };
  } catch (error) {
    if (error instanceof XeroError && error.status === 422) throw error;
    throw new XeroError("The send could not be confirmed. Check Xero before retrying. This export has been marked for reconciliation.", 502);
  }
}
