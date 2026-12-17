import { rosterRepeatDates } from "@/lib/roster-recurrence";
import { NextResponse } from "next/server";
import { verifyServerAccess } from "@/lib/security/server-access";
import type { RosterShift, RosterStatus } from "@/lib/roster";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const allowedStatuses: Record<RosterStatus, string> = {
  Scheduled: "scheduled",
  "In Progress": "in_progress",
  Completed: "completed",
  "Note Required": "note_required",
  "Note Completed": "note_completed",
  Cancelled: "cancelled",
  "No Show": "no_show"
};
const unavailableStaffStatuses = new Set(["on leave", "resigned", "terminated", "suspended"]);
const signOffStatuses = {
  "Not started": "not_started",
  Started: "started",
  Finished: "finished",
  Approved: "approved"
} as const;

export async function GET(request: Request) {
  const access = await verifyServerAccess(request, "admin", "scheduling", "rostering.manage");
  if (!access.allowed) return NextResponse.json({ error: access.reason }, { status: access.status });

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return NextResponse.json({ error: "Roster loading is not configured." }, { status: 503 });

  const headers = serviceHeaders(key);
  const [shifts, assignments, clients, staff, users, seriesRows] = await Promise.all([
    rows<ShiftRow>(url, headers, `support_shifts?select=id,participant_id,title,support_type,location,service_location_id,start_time,end_time,status,shift_instructions,staffing_ratio,note_required,note_completed,source_roster_shift_id,actual_start_time,actual_end_time,shift_signoff_status,shift_signoff_note,shift_signed_off_by,shift_approved_at,shift_approved_by&organisation_id=eq.${access.organisationId}&order=start_time.asc`),
    rows<AssignmentRow>(url, headers, `shift_staff?select=shift_id,staff_user_id,staff_invite_id&organisation_id=eq.${access.organisationId}`),
    rows<ClientRow>(url, headers, `participants_or_clients?select=id,name,preferred_name,profile_photo_path&organisation_id=eq.${access.organisationId}`),
    rows<StaffInviteRow>(url, headers, `staff_invites?select=id,name,email,invite_status&organisation_id=eq.${access.organisationId}`),
    rows<UserRow>(url, headers, `users?select=id,email,name&organisation_id=eq.${access.organisationId}`),
    rows<{ id: string; roster_series_id: string }>(url, headers, `support_shifts?select=id,roster_series_id&organisation_id=eq.${access.organisationId}&roster_series_id=not.is.null`)
  ]);
  const seriesByShift = new Map(seriesRows.map((row) => [row.id, row.roster_series_id]));

  const clientsById = new Map(clients.map((client) => [client.id, client]));
  const staffById = new Map(staff.map((worker) => [worker.id, worker]));
  const staffByEmail = new Map(staff.map((worker) => [worker.email.trim().toLowerCase(), worker]));
  const usersById = new Map(users.map((user) => [user.id, user]));
  const usersByEmail = new Map(users.map((user) => [user.email.trim().toLowerCase(), user]));
  const assignmentsByShift = new Map<string, Array<{ id: string; name: string }>>();

  for (const assignment of assignments) {
    const staffInvite = assignment.staff_invite_id ? staffById.get(assignment.staff_invite_id) : undefined;
    const linkedUser = assignment.staff_user_id ? usersById.get(assignment.staff_user_id) : undefined;
    const staffFromUserEmail = linkedUser ? staffByEmail.get(linkedUser.email.trim().toLowerCase()) : undefined;
    const userFromStaffEmail = staffInvite ? usersByEmail.get(staffInvite.email.trim().toLowerCase()) : undefined;
    const id = staffInvite?.id || staffFromUserEmail?.id || linkedUser?.id || userFromStaffEmail?.id || "";
    if (!id) continue;
    const name = staffInvite?.name || staffFromUserEmail?.name || linkedUser?.name || linkedUser?.email || "Assigned staff";
    const workers = assignmentsByShift.get(assignment.shift_id) || [];
    if (!workers.some((worker) => worker.id === id)) workers.push({ id, name });
    assignmentsByShift.set(assignment.shift_id, workers);
  }

  return NextResponse.json({
    shifts: shifts
      .filter((row) => !row.source_roster_shift_id || row.source_roster_shift_id === row.id)
      .map((row) => {
        const workers = assignmentsByShift.get(row.id) || [];
        const firstWorker = workers[0] || { id: "", name: "Unassigned" };
        const client = clientsById.get(row.participant_id);
        return {
          id: row.id,
          rosterSeriesId: seriesByShift.get(row.id),
          participantId: row.participant_id,
          participantName: client?.preferred_name || client?.name || "Client",
          participantPhotoPath: client?.profile_photo_path || undefined,
          workerId: firstWorker.id,
          workerName: firstWorker.name,
          assignedWorkers: workers,
          staffingRatio: row.staffing_ratio || "1:1",
          supportType: row.support_type || row.title || "Support shift",
          shiftDate: sydneyPart(row.start_time, "date"),
          startTime: sydneyPart(row.start_time, "time"),
          endTime: sydneyPart(row.end_time, "time"),
          location: row.location || "",
          serviceLocationId: row.service_location_id || undefined,
          serviceLocationName: row.service_location_id ? row.location || "Service location" : undefined,
          shiftInstructions: row.shift_instructions || "",
          status: normaliseStatus(row.status),
          noteRequired: row.note_required,
          noteCompleted: row.note_completed,
          actualStartTime: row.actual_start_time ? sydneyPart(row.actual_start_time, "time") : undefined,
          actualEndTime: row.actual_end_time ? sydneyPart(row.actual_end_time, "time") : undefined,
          shiftSignOffStatus: normaliseSignOffStatus(row.shift_signoff_status),
          shiftSignOffNote: row.shift_signoff_note || undefined,
          shiftSignedOffBy: row.shift_signed_off_by || undefined,
          shiftApprovedAt: row.shift_approved_at || undefined,
          shiftApprovedBy: row.shift_approved_by || undefined
        };
      })
  }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(request: Request) {
  const access = await verifyServerAccess(request, "admin", "scheduling", "rostering.manage");
  if (!access.allowed) return NextResponse.json({ error: access.reason }, { status: access.status });

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return NextResponse.json({ error: "Roster saving is not configured." }, { status: 503 });

  const body = await request.json().catch(() => null) as (RosterShift & {
    series?: { operation: "create" | "edit"; id: string; frequency?: string; end?: string; future?: boolean; expectedIds?: string[] };
  }) | null;
  const shift = body;
  const validationError = validateShift(shift);
  if (validationError || !shift) return NextResponse.json({ error: validationError || "Shift details are required." }, { status: 400 });

  const headers = serviceHeaders(key);
  const [client] = await rows<{ id: string; name: string }>(url, headers, `participants_or_clients?select=id,name&id=eq.${encodeURIComponent(shift.participantId)}&organisation_id=eq.${access.organisationId}&limit=1`);
  if (!client) return NextResponse.json({ error: "The selected client was not found in this organisation." }, { status: 404 });

  if (shift.serviceLocationId) {
    const [location] = await rows<{ id: string }>(url, headers, `service_locations?select=id&id=eq.${encodeURIComponent(shift.serviceLocationId)}&organisation_id=eq.${access.organisationId}&status=eq.active&limit=1`);
    if (!location) return NextResponse.json({ error: "The selected house or service location is not active." }, { status: 404 });
  }

  const assignedWorkers = (shift.assignedWorkers?.length ? shift.assignedWorkers : [{ id: shift.workerId, name: shift.workerName }]).filter((worker) => worker.id);
  const resolvedAssignments = await resolveAssignedStaff(url, headers, access.organisationId, assignedWorkers);
  if (resolvedAssignments.error) return NextResponse.json({ error: resolvedAssignments.error }, { status: 404 });

  if (shift.series) {
    const { series } = shift;
    if (!isUuid(series.id) || !isUuid(shift.id) ||
      !["owner", "admin", "sole_provider"].includes(access.role) ||
      !["create", "edit"].includes(series.operation)) {
      return NextResponse.json({ error: "Organisation admin access and a valid recurring shift are required." }, { status: 403 });
    }
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(shift.startTime) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(shift.endTime)) {
      return NextResponse.json({ error: "Choose a valid start and finish time." }, { status: 400 });
    }
    const creating = series.operation === "create";
    let dates: string[] = [];
    try {
      if (creating) dates = rosterRepeatDates(shift.shiftDate, series.end || "", series.frequency || "");
    } catch (error) {
      return NextResponse.json({ error: error instanceof Error ? error.message : "Check the repeat dates." }, { status: 400 });
    }
    const expected = series.expectedIds || [];
    if (!creating && (!Array.isArray(expected) || !expected.length || expected.length > 104 || !expected.every(isUuid))) {
      return NextResponse.json({ error: "Refresh the affected shifts before saving." }, { status: 400 });
    }
    const response = await fetch(`${url}/rest/v1/rpc/save_roster_series_batch`, {
      method: "POST", headers, cache: "no-store",
      body: JSON.stringify({
        org: access.organisationId, actor: access.userId, series: series.id,
        target: creating ? null : shift.id, edit_future: series.future === true,
        dates: dates.map((date) => toSydneyIso(date, shift.startTime)),
        ends: dates.map((date) => toSydneyIso(date, shift.endTime)),
        details: {
          participant_id: shift.participantId, title: `${client.name} - ${shift.supportType}`,
          support_type: shift.supportType, location: shift.location, service_location_id: shift.serviceLocationId || null,
          start_time: shift.startTime, end_time: shift.endTime, instructions: shift.shiftInstructions,
          ratio: shift.staffingRatio || "1:1"
        },
        assignments: resolvedAssignments.assignments.map((assignment) => ({
          staff_user_id: assignment.staffUserId, staff_invite_id: assignment.staffInviteId
        })),
        expected_ids: expected
      })
    });
    if (!response.ok) {
      const problem = await response.json().catch(() => null) as { code?: string; message?: string } | null;
      return NextResponse.json({ error: problem?.code === "P0001" ? problem.message : "Recurring roster changes could not be saved. Check the roster migration and staff assignments." }, { status: 409 });
    }
    return NextResponse.json({ ok: true, count: await response.json() });
  }

  const saved = await upsertShift(url, headers, access, shift);
  if (!saved.ok) return databaseError(saved, "The roster shift could not be saved.");

  // Diff-based assignment sync: insert additions first, and only remove
  // assignments that are actually being replaced, and only AFTER the insert
  // succeeds. Previously this deleted every existing shift_staff row up
  // front and then inserted the new set — if the insert failed for any
  // reason (e.g. an invited worker not yet linked to a users row), the
  // shift was left with zero assignments, which showed up as the shift
  // silently reverting to "Unassigned".
  const assignmentWarnings: string[] = [];
  const assignmentKey = (userId: string | null, inviteId: string | null) => `${userId || ""}:${inviteId || ""}`;

  const existingAssignmentsResponse = await fetch(
    `${url}/rest/v1/shift_staff?select=id,staff_user_id,staff_invite_id&organisation_id=eq.${access.organisationId}&shift_id=eq.${encodeURIComponent(shift.id)}`,
    { headers, cache: "no-store" }
  );
  if (!existingAssignmentsResponse.ok) return databaseError(existingAssignmentsResponse, "Existing roster assignments could not be refreshed.");
  const existingAssignments = await existingAssignmentsResponse.json() as Array<{ id: string; staff_user_id: string | null; staff_invite_id: string | null }>;
  const existingKeys = new Set(existingAssignments.map((row) => assignmentKey(row.staff_user_id, row.staff_invite_id)));
  const targetKeys = new Set(resolvedAssignments.assignments.map((worker) => assignmentKey(worker.staffUserId, worker.staffInviteId)));

  const toInsert = resolvedAssignments.assignments.filter((worker) => !existingKeys.has(assignmentKey(worker.staffUserId, worker.staffInviteId)));
  const toRemove = existingAssignments.filter((row) => !targetKeys.has(assignmentKey(row.staff_user_id, row.staff_invite_id)));

  if (toInsert.length) {
    const assignments = toInsert.map((worker) => ({
      organisation_id: access.organisationId,
      shift_id: shift.id,
      staff_user_id: worker.staffUserId,
      staff_invite_id: worker.staffInviteId,
      role: "assigned worker",
      status: shift.status === "Completed" ? "completed" : "assigned"
    }));
    const written = await fetch(`${url}/rest/v1/shift_staff`, {
      method: "POST",
      headers: { ...headers, Prefer: "return=representation" },
      body: JSON.stringify(assignments),
      cache: "no-store"
    });
    if (!written.ok) {
      const linkedAssignments = assignments.filter((assignment) => assignment.staff_user_id);
      if (linkedAssignments.length && linkedAssignments.length < assignments.length) {
        const retry = await fetch(`${url}/rest/v1/shift_staff`, {
          method: "POST",
          headers: { ...headers, Prefer: "return=representation" },
          body: JSON.stringify(linkedAssignments),
          cache: "no-store"
        });
        if (!retry.ok) return databaseError(retry, "Roster staff assignments could not be saved.");
        else assignmentWarnings.push("Some invited staff are not linked to signed-in accounts yet.");
      } else {
        // Nothing has been removed yet at this point, so the shift keeps
        // whatever assignment it already had instead of reverting to
        // Unassigned.
        const hasUnlinkedStaff = assignments.some((assignment) => !assignment.staff_user_id);
        return databaseError(written, hasUnlinkedStaff
          ? "Roster staff assignments could not be saved. Make sure the staff member has accepted their invite and signed in, then run the roster identity SQL repair if this continues."
          : "Roster staff assignments could not be saved.");
      }
    }
  }

  if (toRemove.length) {
    const removeIds = toRemove.map((row) => row.id);
    const deleted = await fetch(`${url}/rest/v1/shift_staff?organisation_id=eq.${access.organisationId}&id=in.(${csvIn(removeIds)})`, {
      method: "DELETE",
      headers,
      cache: "no-store"
    });
    if (!deleted.ok) {
      assignmentWarnings.push(await databaseWarning(deleted, "Some previous roster assignments could not be removed."));
    }
  }

  return NextResponse.json({
    ok: true,
    id: shift.id,
    warning: assignmentWarnings.filter(Boolean).join(" "),
    debug: {
      receivedWorkerCount: assignedWorkers.length,
      resolvedWorkerCount: resolvedAssignments.assignments.length,
      toInsertCount: toInsert.length,
      toRemoveCount: toRemove.length,
      existingCount: existingAssignments.length
    }
  });
}

type StaffInviteRow = { id: string; name: string; email: string; invite_status: string };
type UserRow = { id: string; email: string; name?: string | null };
type ClientRow = { id: string; name: string; preferred_name: string | null; profile_photo_path: string | null };
type AssignmentRow = { shift_id: string; staff_user_id: string | null; staff_invite_id: string | null };
type ShiftRow = {
  id: string;
  participant_id: string;
  title: string | null;
  support_type: string | null;
  location: string | null;
  service_location_id: string | null;
  start_time: string;
  end_time: string;
  status: string;
  shift_instructions: string | null;
  staffing_ratio: string | null;
  note_required: boolean;
  note_completed: boolean;
  source_roster_shift_id: string | null;
  actual_start_time: string | null;
  actual_end_time: string | null;
  shift_signoff_status: string | null;
  shift_signoff_note: string | null;
  shift_signed_off_by: string | null;
  shift_approved_at: string | null;
  shift_approved_by: string | null;
};
type Access = Awaited<ReturnType<typeof verifyServerAccess>>;
type AssignedWorker = NonNullable<RosterShift["assignedWorkers"]>[number];
type ResolvedStaffAssignment = { staffInviteId: string | null; staffUserId: string | null };

async function resolveAssignedStaff(url: string, headers: Record<string, string>, organisationId: string, assignedWorkers: AssignedWorker[]) {
  if (!assignedWorkers.length) return { assignments: [] as ResolvedStaffAssignment[], error: "" };

  const workerIds = [...new Set(assignedWorkers.map((worker) => worker.id).filter(Boolean))];
  const staffByIdRows = await rows<StaffInviteRow>(url, headers, `staff_invites?select=id,name,email,invite_status&id=in.(${csvIn(workerIds)})&organisation_id=eq.${organisationId}`);
  const usersByIdRows = await rows<UserRow>(url, headers, `users?select=id,email,name&organisation_id=eq.${organisationId}&id=in.(${csvIn(workerIds)})`);
  const userEmails = usersByIdRows.map((user) => user.email.trim().toLowerCase()).filter(Boolean);
  const staffByUserEmailRows = userEmails.length
    ? await rows<StaffInviteRow>(url, headers, `staff_invites?select=id,name,email,invite_status&organisation_id=eq.${organisationId}&email=in.(${csvIn(userEmails)})`)
    : [];
  const inviteEmails = staffByIdRows.map((worker) => worker.email.trim().toLowerCase()).filter(Boolean);
  const usersByInviteEmailRows = inviteEmails.length
    ? await rows<UserRow>(url, headers, `users?select=id,email,name&organisation_id=eq.${organisationId}&email=in.(${csvIn(inviteEmails)})`)
    : [];

  const staffById = new Map([...staffByIdRows, ...staffByUserEmailRows].map((worker) => [worker.id, worker]));
  const staffByEmail = new Map([...staffByIdRows, ...staffByUserEmailRows].map((worker) => [worker.email.trim().toLowerCase(), worker]));
  const usersById = new Map(usersByIdRows.map((user) => [user.id, user]));
  const usersByEmail = new Map([...usersByIdRows, ...usersByInviteEmailRows].map((user) => [user.email.trim().toLowerCase(), user]));

  const assignments = assignedWorkers.map((worker) => {
    const userById = usersById.get(worker.id);
    const staff = staffById.get(worker.id) || (userById ? staffByEmail.get(userById.email.trim().toLowerCase()) : undefined);
    const user = userById || (staff ? usersByEmail.get(staff.email.trim().toLowerCase()) : undefined);
    return { worker, staff, user };
  });

  const unavailable = assignments.find(({ staff, user }) => {
    if (!staff && !user) return true;
    return staff ? unavailableStaffStatuses.has(staff.invite_status.toLowerCase()) : false;
  });
  if (unavailable) return { assignments: [] as ResolvedStaffAssignment[], error: "One assigned staff member is unavailable in this organisation." };

  return {
    assignments: assignments
      .map(({ staff, user }) => ({ staffInviteId: staff?.id || null, staffUserId: user?.id || null }))
      .filter((assignment) => assignment.staffInviteId || assignment.staffUserId),
    error: ""
  };
}

function isUuid(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
}

function validateShift(shift: RosterShift | null) {
  if (!shift?.id || !shift.participantId) return "Choose a client before saving this roster shift.";
  if (!shift.shiftDate || !shift.startTime || !shift.endTime) return "Enter the shift date, start time and end time.";
  if (shift.endTime <= shift.startTime) return "Shift end time must be later than start time.";
  if (!shift.location?.trim()) return "Enter the service location.";
  if (!allowedStatuses[shift.status]) return "Choose a valid shift status.";
  return "";
}

async function upsertShift(url: string, headers: Record<string, string>, access: Access, shift: RosterShift) {
  return fetch(`${url}/rest/v1/support_shifts?on_conflict=id`, {
    method: "POST",
    headers: { ...headers, Prefer: "resolution=merge-duplicates,return=representation" },
    body: JSON.stringify({
      id: shift.id,
      organisation_id: access.organisationId,
      participant_id: shift.participantId,
      title: `${shift.participantName} - ${shift.supportType}`,
      support_type: shift.supportType,
      location: shift.location,
      service_location_id: shift.serviceLocationId || null,
      start_time: toSydneyIso(shift.shiftDate, shift.startTime),
      end_time: toSydneyIso(shift.shiftDate, shift.endTime),
      timezone: "Australia/Sydney",
      status: allowedStatuses[shift.status],
      shift_instructions: shift.shiftInstructions,
      staffing_ratio: shift.staffingRatio || "1:1",
      note_required: shift.noteRequired,
      note_completed: shift.noteCompleted,
      actual_start_time: shift.actualStartTime ? toSydneyIso(shift.shiftDate, shift.actualStartTime) : null,
      actual_end_time: shift.actualEndTime ? toSydneyIso(shift.shiftDate, shift.actualEndTime) : null,
      shift_signoff_status: shift.shiftSignOffStatus ? signOffStatuses[shift.shiftSignOffStatus] : null,
      shift_signoff_note: shift.shiftSignOffNote || null,
      shift_signed_off_by: shift.shiftSignedOffBy || null,
      shift_approved_at: shift.shiftApprovedAt || null,
      shift_approved_by: shift.shiftSignOffStatus === "Approved" ? access.userId : shift.shiftApprovedBy || null,
      created_by: access.userId,
      updated_by: access.userId,
      updated_at: new Date().toISOString()
    }),
    cache: "no-store"
  });
}

function serviceHeaders(key: string) {
  return { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" };
}

async function rows<T>(url: string, headers: Record<string, string>, path: string): Promise<T[]> {
  const response = await fetch(`${url}/rest/v1/${path}`, { headers, cache: "no-store" });
  return response.ok ? await response.json() as T[] : [];
}

function csvIn(values: string[]) {
  return values.map((value) => encodeURIComponent(value)).join(",");
}

async function databaseError(response: Response, fallback: string) {
  const detail = await response.text();
  console.error(fallback, response.status, detail);
  let hint = "";
  try {
    const parsed = JSON.parse(detail) as { message?: string; details?: string; hint?: string; code?: string };
    hint = [parsed.message, parsed.details, parsed.hint, parsed.code].filter(Boolean).join(" | ");
  } catch {
    hint = detail.slice(0, 300);
  }
  return NextResponse.json({ error: hint ? `${fallback} (${hint})` : fallback }, { status: 502 });
}

async function databaseWarning(response: Response, fallback: string) {
  const detail = await response.text();
  console.warn(fallback, response.status, detail);
  return fallback;
}

function toSydneyIso(dateKey: string, time: string) {
  const desired = dateToDayNumber(dateKey) * 1440 + timeToMinutes(time);
  let candidate = new Date(`${dateKey}T${time}:00.000Z`);
  for (let index = 0; index < 3; index += 1) {
    const parts = sydneyParts(candidate);
    const actual = dateToDayNumber(parts.dateKey) * 1440 + timeToMinutes(parts.time);
    candidate = new Date(candidate.getTime() - (actual - desired) * 60_000);
  }
  return candidate.toISOString();
}

function sydneyParts(date: Date) {
  const parts = new Intl.DateTimeFormat("en-AU", {
    timeZone: "Australia/Sydney",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  }).formatToParts(date);
  const value = (type: string) => parts.find((part) => part.type === type)?.value || "";
  return { dateKey: `${value("year")}-${value("month")}-${value("day")}`, time: `${value("hour")}:${value("minute")}` };
}

function dateToDayNumber(dateKey: string) {
  const [year, month, day] = dateKey.split("-").map(Number);
  return Math.floor(Date.UTC(year, month - 1, day) / 86_400_000);
}

function timeToMinutes(time: string) {
  const [hour, minute] = time.split(":").map(Number);
  return hour * 60 + minute;
}

function sydneyPart(value: string, part: "date" | "time") {
  return new Intl.DateTimeFormat(part === "date" ? "en-CA" : "en-AU", part === "date"
    ? { timeZone: "Australia/Sydney", year: "numeric", month: "2-digit", day: "2-digit" }
    : { timeZone: "Australia/Sydney", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(value));
}

function normaliseStatus(value: string): RosterStatus {
  const label = value.split("_").map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(" ");
  return Object.keys(allowedStatuses).includes(label) ? label as RosterStatus : "Scheduled";
}

function normaliseSignOffStatus(value: string | null) {
  if (value === "started") return "Started" as const;
  if (value === "finished") return "Finished" as const;
  if (value === "approved") return "Approved" as const;
  return undefined;
}
