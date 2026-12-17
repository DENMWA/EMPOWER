import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { verifyServerAccess } from "@/lib/security/server-access";
import { db, isId, XeroError } from "@/lib/xero-payroll-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "private, no-store" };
const dateFormat = new Intl.DateTimeFormat("en-AU", {
  timeZone: "Australia/Sydney", year: "numeric", month: "2-digit", day: "2-digit"
});
const dayMs = 86400000;

type Shift = {
  id: string; source_roster_shift_id: string | null; start_time: string;
  actual_start_time: string | null; actual_end_time: string | null;
  shift_signed_off_by: string | null; shift_approved_at: string | null; status: string;
};
type Staff = { id: string; name: string | null };
type Assignment = { shift_id: string; staff_user_id: string | null; staff_invite_id: string | null };
type Entry = { id: string; staffId: string; staffName: string; date: string; started: string; ended: string; hours: number };
type Exception = { id: string; staffName: string; date: string; reason: string };

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: noStore });
}

function errorResponse(error: unknown) {
  return error instanceof XeroError ? json({ error: error.message }, error.status)
    : json({ error: "Timesheets could not be loaded or exported." }, 503);
}

async function accessFor(request: Request) {
  const access = await verifyServerAccess(request, "admin", "scheduling", "rostering.manage");
  if (!access.allowed) throw new XeroError(access.reason, access.status);
  if (!["owner", "admin", "sole_provider"].includes(access.role)) {
    throw new XeroError("Organisation-wide administrator access is required for payroll timesheets.", 403);
  }
  return access;
}

function dayKey(value: string) {
  const parts = dateFormat.formatToParts(new Date(value));
  return ["year", "month", "day"].map((part) => parts.find((entry) => entry.type === part)?.value).join("-");
}

function parseDay(value: unknown) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
  const date = Date.parse(value + "T00:00:00Z");
  return Number.isFinite(date) && new Date(date).toISOString().slice(0, 10) === value ? date : NaN;
}

async function review(org: string, start: string, end: string) {
  const from = parseDay(start);
  const to = parseDay(end);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from || to - from >= 31 * dayMs) {
    throw new XeroError("Choose a pay period of up to 31 days.");
  }
  const scope = { organisation_id: `eq.${org}` };
  // Query a wider UTC window, then use Sydney local dates to include the right shifts.
  const lower = new Date(from - dayMs).toISOString();
  const upper = new Date(to + dayMs).toISOString();
  const shifts: Shift[] = [];
  for (let offset = 0; offset < 5001; offset += 250) {
    const page = await db<Shift[]>("support_shifts", {
      ...scope,
      select: "id,source_roster_shift_id,start_time,actual_start_time,actual_end_time,shift_signed_off_by,shift_approved_at,status",
      shift_signoff_status: "eq.approved",
      status: "not.in.(cancelled,no_show)",
      or: `(and(actual_start_time.gte.${lower},actual_start_time.lt.${upper}),and(actual_start_time.is.null,start_time.gte.${lower},start_time.lt.${upper}),and(actual_end_time.gte.${lower},actual_end_time.lt.${upper}))`,
      order: "id.asc", limit: "250", offset: String(offset)
    });
    shifts.push(...page);
    if (page.length < 250) break;
  }
  if (shifts.length > 5000) throw new XeroError("There are too many shifts. Choose a shorter pay period.", 422);

  const scopedShifts = shifts.filter((shift) => {
    if (shift.source_roster_shift_id && shift.source_roster_shift_id !== shift.id) return false;
    const startDate = dayKey(shift.actual_start_time || shift.start_time);
    const endDate = shift.actual_end_time ? dayKey(new Date(Date.parse(shift.actual_end_time) - 1).toISOString()) : startDate;
    return (startDate >= start && startDate <= end) || (startDate < start && endDate >= start);
  });
  const assignmentSets = new Map<string, Assignment[]>();
  for (let i = 0; i < scopedShifts.length; i += 50) {
    const ids = scopedShifts.slice(i, i + 50).map((shift) => shift.id);
    const assignments = await db<Assignment[]>("shift_staff", {
      ...scope, select: "shift_id,staff_user_id,staff_invite_id", shift_id: `in.(${ids.join(",")})`, limit: "501"
    });
    if (assignments.length > 500) throw new XeroError("This period has too many shift assignments. Choose a shorter period.", 422);
    for (const assignment of assignments) {
      const group = assignmentSets.get(assignment.shift_id) ?? [];
      group.push(assignment);
      assignmentSets.set(assignment.shift_id, group);
    }
  }

  async function names(table: string, ids: string[]) {
    const result = new Map<string, string>();
    const unique = [...new Set(ids)];
    for (let i = 0; i < unique.length; i += 50) {
      const records = await db<Staff[]>(table, {
        ...scope, select: "id,name", id: `in.(${unique.slice(i, i + 50).join(",")})`
      });
      for (const record of records) if (record.name) result.set(record.id, record.name);
    }
    return result;
  }

  const assignments = Array.from(assignmentSets.values()).flat();
  const [userNames, inviteNames] = await Promise.all([
    names("users", assignments.map((row) => row.staff_user_id).filter(isId)),
    names("staff_invites", assignments.map((row) => row.staff_invite_id).filter(isId))
  ]);
  const entries: Entry[] = [];
  const exceptions: Exception[] = [];
  for (const shift of scopedShifts) {
    const workers = assignmentSets.get(shift.id) ?? [];
    const worker = workers[0];
    const staffId = worker?.staff_user_id ?? "";
    const staffName = (workers.length === 1 && ((worker.staff_invite_id && inviteNames.get(worker.staff_invite_id)) || userNames.get(staffId))) || "Staff allocation";
    const date = dayKey(shift.actual_start_time || shift.start_time);
    const started = Date.parse(shift.actual_start_time ?? "");
    const ended = Date.parse(shift.actual_end_time ?? "");
    let reason = "";
    if (workers.length !== 1 || !isId(staffId) || staffId !== shift.shift_signed_off_by) {
      reason = "Clock times cannot be attributed to one assigned worker.";
    } else if (!shift.shift_approved_at || !Number.isFinite(started) || !Number.isFinite(ended) || ended <= started) {
      reason = "Approval or clock times are incomplete.";
    } else if (date < start || dayKey(new Date(ended - 1).toISOString()) > end) {
      reason = "Worked time crosses the pay-period boundary.";
    }
    if (reason) {
      exceptions.push({ id: shift.id, staffName, date, reason });
      continue;
    }
    entries.push({ id: shift.id, staffId, staffName, date, started: new Date(started).toISOString(), ended: new Date(ended).toISOString(), hours: (ended - started) / 3600000 });
  }

  entries.sort((a, b) => a.staffId.localeCompare(b.staffId) || a.started.localeCompare(b.started) || a.id.localeCompare(b.id));
  const overlaps = new Set<string>();
  let latest: Entry | undefined;
  for (const row of entries) {
    if (!latest || latest.staffId !== row.staffId) { latest = row; continue; }
    if (row.started < latest.ended) { overlaps.add(latest.id); overlaps.add(row.id); }
    if (row.ended > latest.ended) latest = row;
  }
  for (const row of entries.filter((entry) => overlaps.has(entry.id))) {
    exceptions.push({ id: row.id, staffName: row.staffName, date: row.date, reason: "Clock times overlap another approved shift." });
  }
  const rows = entries.filter((entry) => !overlaps.has(entry.id));
  const fingerprint = createHash("sha256").update(JSON.stringify({ start, end, rows, exceptions })).digest("hex");
  return { rows, exceptions, fingerprint };
}

function csvField(value: string) {
  // Neutralise formulas in employee names before quoting CSV fields.
  const safe = /^[\s\uFEFF]*[=+\-@]|^[\t\r\n]/.test(value) ? "'" + value : value;
  return '"' + safe.replace(/"/g, '""') + '"';
}

export async function GET(request: Request) {
  try {
    const access = await accessFor(request);
    const history = await db<unknown[]>("roster_timesheet_csv_exports", {
      organisation_id: `eq.${access.organisationId}`, select: "id,period_start,period_end,row_count,exported_by_name,created_at",
      order: "created_at.desc,id.desc", limit: "30"
    });
    return json({ history });
  } catch (error) { return errorResponse(error); }
}

export async function POST(request: Request) {
  try {
    const access = await accessFor(request);
    const body = await request.json().catch(() => null);
    if (!body || !["review", "csv"].includes(body.action) || typeof body.start !== "string" || typeof body.end !== "string") {
      throw new XeroError("Choose a pay period and an export action.");
    }
    const result = await review(access.organisationId, body.start, body.end);
    if (body.action === "review") return json(result);
    if (result.exceptions.length || !result.rows.length || body.fingerprint !== result.fingerprint || body.confirmed !== true) {
      throw new XeroError("Review the latest approved hours and resolve any exceptions before exporting.", 409);
    }
    const csv = [
      ["Staff ID", "Staff name", "Shift ID", "Shift date (Sydney)", "Actual start (UTC)", "Actual finish (UTC)", "Approved clock hours"],
      ...result.rows.map((row) => [row.staffId, row.staffName, row.id, row.date, row.started, row.ended, row.hours.toFixed(4)])
    ].map((row) => row.map(csvField).join(",")).join("\r\n") + "\r\n";

    await db("roster_timesheet_csv_exports", {}, {
      method: "POST", body: JSON.stringify({
        organisation_id: access.organisationId, period_start: body.start, period_end: body.end,
        row_count: result.rows.length, exported_by: access.userId, exported_by_name: access.name || "Administrator"
      })
    });
    return new Response(csv, { headers: {
      ...noStore, "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="timesheets-${body.start}-to-${body.end}.csv"`
    } });
  } catch (error) { return errorResponse(error); }
}
