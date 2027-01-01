import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import ts from "typescript";

const source = (file) => readFile(path.join(process.cwd(), file), "utf8");

test("roster recommendations remain deterministic, explainable and manager controlled", async () => {
  const [engine, panel] = await Promise.all([source("lib/roster-intelligence.ts"), source("components/roster/RosterIntelligencePanel.tsx")]);
  assert.match(engine, /recommendStaffForShift/);
  assert.match(engine, /Overlaps another rostered shift/);
  assert.match(engine, /Availability must be confirmed/);
  assert.doesNotMatch(engine, /OPENAI|fetch\(|generateText|chat\/completions/i);
  assert.match(panel, /Recommendations are advisory/);
  assert.match(panel, /AvailabilityDocumentWorkflow/);
});

test("employee availability PDFs are tenant protected, AI reviewed and manager published", async () => {
  const [pdfRoute, parser, workflow, pdf] = await Promise.all([
    source("app/api/roster/availability-form/route.ts"),
    source("app/api/roster/availability-parse/route.ts"),
    source("components/roster/AvailabilityDocumentWorkflow.tsx"),
    source("lib/availability-form-pdf.ts")
  ]);
  assert.match(pdfRoute, /verifyServerAccess\(request, "admin", "scheduling", "rostering.manage"\)/);
  assert.match(pdfRoute, /organisation_id=eq\.\$\{access\.organisationId\}/);
  assert.match(pdfRoute, /templateType/);
  assert.match(pdfRoute, /blankTemplate/);
  assert.match(pdf, /Employee availability form/);
  assert.match(pdf, /application\/pdf|%PDF-1\.4/);
  assert.match(parser, /permission: "rostering.manage"/);
  assert.match(parser, /Do not infer missing times or availability/);
  assert.match(workflow, /AI extraction has been reviewed/);
  assert.match(workflow, /Publish availability/);
  assert.match(workflow, /Blank template/);
  assert.match(workflow, /Staff template/);
  assert.match(workflow, /refreshSupabaseSession\(\{ force: true \}\)/);
  assert.match(workflow, /Please sign in again, then upload the availability form/);
  assert.match(workflow, /readUploadError/);
  assert.match(workflow, /saveStaffAvailability/);
});

test("roster service locations are optional, tenant scoped and filterable", async () => {
  const [modal, cloud, route, filters, sql, repairSql, roster, rest, card, week, planning, page] = await Promise.all([
    source("components/roster/CreateRosterShiftModal.tsx"),
    source("lib/roster-cloud.ts"),
    source("app/api/roster/shifts/route.ts"),
    source("components/roster/RosterFilters.tsx"),
    source("supabase/optional-roster-service-locations.sql"),
    source("supabase/roster-assignment-identity-repair.sql"),
    source("lib/roster.ts"),
    source("lib/supabase-rest.ts"),
    source("components/roster/RosterShiftCard.tsx"),
    source("components/roster/RosterWeekView.tsx"),
    source("components/roster/RosterPlanningOverview.tsx"),
    source("components/roster/RosterPage.tsx")
  ]);
  assert.match(modal, /Client home/);
  assert.match(modal, /Community/);
  assert.match(modal, /Appointment location/);
  assert.match(modal, /Respite setting/);
  assert.match(modal, /Other location/);
  assert.match(modal, /Shift particulars and instructions/);
  assert.match(modal, /Add to roster/);
  assert.match(modal, /getTenantHouses/);
  assert.match(cloud, /loadRosterShiftsViaApi/);
  assert.match(cloud, /fetch\("\/api\/roster\/shifts"/);
  assert.match(cloud, /save_roster_shift_with_service_location/);
  assert.match(cloud, /savedToCloud: !result\.error/);
  assert.match(route, /export async function GET/);
  assert.match(route, /verifyServerAccess\(request, "admin", "scheduling", "rostering.manage"\)/);
  assert.match(route, /shift_staff\?select=shift_id,staff_user_id,staff_invite_id/);
  assert.match(route, /staffByEmail\.get/);
  assert.match(route, /usersByEmail\.get/);
  assert.match(route, /Existing roster assignments could not be refreshed/);
  assert.match(route, /Roster staff assignments could not be saved/);
  assert.match(repairSql, /alter column staff_user_id drop not null/);
  assert.match(repairSql, /staff_invite_id uuid references public\.staff_invites/);
  assert.match(repairSql, /link_shift_assignment_to_auth_user/);
  assert.match(filters, /Client home \/ community/);
  assert.match(sql, /service_location_id text/);
  assert.match(sql, /roster_service_location_id text default null/);
  assert.match(sql, /organisation_id = actor_organisation_id/);
  assert.match(sql, /references public\.service_locations\(organisation_id, id\)/);
  assert.match(roster, /rosterUpdatedEvent/);
  assert.match(roster, /window\.dispatchEvent\(new Event\(rosterUpdatedEvent\)\)/);
  assert.match(rest, /response\.status === 204/);
  assert.match(rest, /responseText \? JSON\.parse\(responseText\)/);
  assert.match(roster, /getRosterCoverageColour/);
  assert.match(roster, /markRosterShiftVacant/);
  assert.match(roster, /markRosterShiftCancelled/);
  assert.match(cloud, /filter\(\(worker\) => worker\.id\)/);
  assert.match(card, /Assigned shift|colour\.label|getRosterCoverageColour/);
  assert.match(week, /getRosterCoverageColour/);
  assert.match(week, /getShiftDurationHours/);
  assert.match(week, /Staff \/ coverage/);
  assert.match(week, /Hours/);
  assert.match(week, /Total hours/);
  assert.match(week, /Weekly roster total/);
  assert.match(week, /getRosterFortnightDays/);
  assert.match(week, /repeat\(14,minmax\(120px,1fr\)\)/);
  assert.match(week, /rows\.set\("unassigned"/);
  assert.match(week, /Unassigned \/ vacant/);
  assert.match(week, /\+ Add shift/);
  assert.match(week, /onCreateShift/);
  assert.match(planning, /RosterPlanningOverview/);
  assert.match(planning, /month"\s*\|\s*"quarter"\s*\|\s*"year"/);
  assert.match(planning, /getPlanningBuckets/);
  assert.match(page, /replacementShiftId/);
  assert.match(page, /shiftPrefill/);
  assert.match(page, /planningOffsetWeeks/);
  assert.match(page, /Plan ahead from this week/);
  assert.match(page, /Go to date/);
  assert.match(page, /max="52"/);
  assert.match(page, /fortnight/);
  assert.match(page, /quarter/);
  assert.match(page, /year/);
  assert.match(page, /getTenantStaffInvites/);
  assert.match(page, /Blue: Assigned/);
  assert.match(page, /keepRosterSheetOpenAfterSave/);
  assert.match(page, /The shift remains visible here but workers will not see it until the workspace save succeeds/);
  assert.doesNotMatch(page, /setShifts\(shifts\)/);
  assert.match(page, /rosterSheetShifts/);
  assert.match(page, /getRosterRangeShifts\(shifts, selectedDate, view\)/);
  assert.match(page, /downloadRoster/);
  assert.match(page, /Download PDF roster/);
  assert.match(page, /slugifyFilename\(organisationName\).*roster-\$\{view\}.*\.pdf/);
  assert.match(page, /printRosterPdf/);
  assert.match(page, /Total shifts \/ hours/);
  assert.match(page, /Roster period total/);
  assert.match(page, /Assigned shift/);
  assert.match(page, /Unassigned shift/);
  assert.match(page, /Vacant or cancelled/);
  assert.doesNotMatch(page, /setView\("day"\)/);
});

test("vacant roster shifts are supported by the database save function", async () => {
  const sql = await source("supabase/roster-vacant-shifts.sql");
  assert.match(sql, /save_roster_shift_with_staff/);
  assert.match(sql, /Roster assignments must be an array/);
  assert.doesNotMatch(sql, /Assign at least one staff member/);
  assert.match(sql, /jsonb_array_elements\(coalesce\(roster_assignments, '\[\]'::jsonb\)\)/);
});

test("manual cover does not expose any legacy offer action", async () => {
  const [send, respond, panel] = await Promise.all([
    source("app/api/roster/replacement-offers/route.ts"),
    source("app/api/roster/replacement-offers/respond/route.ts"),
    source("components/roster/RosterIntelligencePanel.tsx")
  ]);
  assert.doesNotMatch(panel, /replacement-offers|Send Y\/N offer/);
  const load = (code) => import("data:text/javascript," + encodeURIComponent(ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
  }).outputText));
  const [issue, reply] = await Promise.all([load(send), load(respond)]);
  assert.equal(issue.POST().status, 410);
  assert.equal(reply.GET().status, 410);
  assert.equal(reply.POST().status, 410);
});

test("manual cover replaces one worker, fills only a vacant slot and preserves signed work", async () => {
  const roster = await source("lib/roster.ts");
  const cover = roster.slice(roster.indexOf("export function getShiftSignOffStatus"), roster.indexOf("export function getShiftStaffLabel"));
  const { assignManualRosterCover } = await import("data:text/javascript," + encodeURIComponent(ts.transpileModule(cover, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
  }).outputText));
  const first = { id: "first", name: "First" }, second = { id: "second", name: "Second" }, coverWorker = { id: "cover", name: "Cover" };
  const shift = { id: "shift", participantId: "participant", workerId: first.id, workerName: first.name, status: "Scheduled", staffingRatio: "2:1", assignedWorkers: [first, second] };
  const changed = assignManualRosterCover(shift, coverWorker, first.id);
  assert.deepEqual(changed, { ...shift, workerId: coverWorker.id, workerName: coverWorker.name, assignedWorkers: [coverWorker, second] });
  assert.equal(assignManualRosterCover(shift, coverWorker), shift);
  assert.equal(assignManualRosterCover(shift, second, first.id), shift);
  assert.equal(assignManualRosterCover(shift, coverWorker, "missing"), shift);
  assert.deepEqual(assignManualRosterCover({ ...shift, assignedWorkers: [first] }, coverWorker).assignedWorkers, [first, coverWorker]);
  const started = { ...shift, actualStartTime: "09:00" };
  assert.equal(assignManualRosterCover(started, coverWorker, first.id), started);
  const route = await source("app/api/roster/shifts/route.ts");
  const upsert = route.slice(route.indexOf("async function upsertShift"), route.indexOf("function serviceHeaders"));
  assert.doesNotMatch(upsert, /actual_start_time:|actual_end_time:|shift_signed_off_by:/);
  const page = await source("components/roster/RosterPage.tsx");
  assert.match(page, /getRosterShiftConflicts\(updated, shifts\)\.some\(\(\{ workerId \}\) => workerId === worker\.id\)/);
});

test("manual roster release preview cannot connect to Xero even with credentials", async () => {
  const code = await source("lib/xero-payroll-server.ts");
  const { configured } = await import("data:text/javascript," + encodeURIComponent(ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
  }).outputText));
  const env = { XERO_CLIENT_ID: "test-id", XERO_CLIENT_SECRET: "test-secret", XERO_PAYROLL_ENABLED: "true",
    VERCEL_GIT_COMMIT_REF: "release/roster-core" };
  const old = Object.fromEntries(Object.keys(env).map((name) => [name, process.env[name]]));
  try {
    Object.assign(process.env, env);
    assert.equal(configured(), false);
    process.env.VERCEL_GIT_COMMIT_REF = "main";
    delete process.env.XERO_PAYROLL_ENABLED;
    assert.equal(configured(), false);
  } finally {
    for (const [name, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test("availability writes derive tenant authority in the database", async () => {
  const [cloud, sql] = await Promise.all([source("lib/roster-intelligence-cloud.ts"), source("supabase/roster-intelligence.sql")]);
  assert.match(cloud, /supabaseRpc<string>\("save_staff_availability"/);
  assert.match(sql, /tenant_id uuid := public\.current_user_organisation_id\(\)/);
  assert.match(sql, /public\.current_user_is_manager\(\)/);
  assert.doesNotMatch(cloud, /organisation_id/);
});

test("weekly availability map is calendar-synchronised, accessible and responsive", async () => {
  const [map, panel, page] = await Promise.all([
    source("components/roster/StaffAvailabilityMap.tsx"),
    source("components/roster/RosterIntelligencePanel.tsx"),
    source("components/roster/RosterPage.tsx")
  ]);
  assert.match(map, /Weekly coverage map/);
  assert.match(map, /Preferred/);
  assert.match(map, /Available/);
  assert.match(map, /Rostered/);
  assert.match(map, /Unavailable/);
  assert.match(map, /Not submitted/);
  assert.match(map, /aria-pressed=\{active\}/);
  assert.match(map, /overflow-x-auto/);
  assert.match(map, /mode === "staff"/);
  assert.match(map, /mode === "coverage"/);
  assert.match(map, /mode === "gaps"/);
  assert.match(panel, /selectedDate=\{selectedDate\}/);
  assert.match(page, /RosterIntelligencePanel shifts=\{shifts\} selectedDate=\{selectedDate\}/);
});

test("invited workers receive a private week, fortnight and month roster", async () => {
  const [page, api, shell, redirect, policy] = await Promise.all([
    source("components/roster/MyRosterPage.tsx"),
    source("app/api/roster/me/route.ts"),
    source("components/AppShell.tsx"),
    source("app/roster/page.tsx"),
    source("supabase/worker-personal-roster.sql")
  ]);
  assert.match(page, /My Roster/);
  assert.match(page, /"week"/);
  assert.match(page, /"fortnight"/);
  assert.match(page, /"month"/);
  assert.match(page, /Scheduled hours/);
  assert.match(page, /Calendar/);
  assert.match(page, /List/);
  assert.match(shell, /href: "\/my-roster", label: "My Roster"/);
  assert.match(redirect, /redirect\("\/my-roster"\)/);
  assert.match(api, /resolveUserAccessContext\(request\)/);
  assert.match(api, /context\.userId/);
  assert.match(api, /context\.email/);
  assert.match(api, /organisation_invites\?select=staff_invite_id/);
  assert.match(api, /auth_user_id=eq\.\$\{context\.userId\}/);
  assert.match(api, /status=eq\.accepted/);
  assert.match(api, /assignedInvites/);
  assert.match(api, /assignedUsers/);
  assert.match(api, /workerShiftIds/);
  assert.match(api, /staff_user_id && userIds\.has/);
  assert.match(api, /staff_invite_id && inviteIds\.has/);
  assert.doesNotMatch(api, /params\.get\("staff|params\.get\("worker/i);
  assert.match(policy, /staff_user_id = \(select auth\.uid\(\)\)/);
  assert.match(policy, /link_shift_assignment_to_auth_user/);
  assert.match(policy, /invitation\.auth_user_id/);
  assert.doesNotMatch(policy, /auth\.jwt\(\) ->> 'email'/);
  assert.match(policy, /managers view organisation shifts workers view assigned shifts/);
  assert.doesNotMatch(policy, /assigned_to_participant/);
});

test("assigned workers can sign on and off rostered shifts for manager approval", async () => {
  const [roster, myRoster, signOffRoute, adminModal, adminPage, cloud, meRoute, sql] = await Promise.all([
    source("lib/roster.ts"),
    source("components/roster/MyRosterPage.tsx"),
    source("app/api/roster/signoff/route.ts"),
    source("components/roster/RosterShiftModal.tsx"),
    source("components/roster/RosterPage.tsx"),
    source("lib/roster-cloud.ts"),
    source("app/api/roster/me/route.ts"),
    source("supabase/roster-shift-signoff.sql")
  ]);
  assert.match(roster, /ShiftSignOffStatus/);
  assert.match(roster, /startRosterShift/);
  assert.match(roster, /finishRosterShift/);
  assert.match(roster, /approveRosterShift/);
  assert.match(myRoster, /Start shift/);
  assert.match(myRoster, /Finish shift/);
  assert.match(myRoster, /Brief handover or sign-off note/);
  assert.match(signOffRoute, /resolveUserAccessContext\(request\)/);
  assert.match(signOffRoute, /This shift is not assigned to your roster/);
  assert.match(signOffRoute, /shift_staff\?select=shift_id,staff_user_id,staff_invite_id/);
  assert.match(signOffRoute, /shift_staff\?organisation_id=eq/);
  assert.match(signOffRoute, /identity\.userIds\.has/);
  assert.match(signOffRoute, /identity\.inviteIds\.has/);
  assert.match(signOffRoute, /status: body\.action === "start" \? "in_progress" : "completed"/);
  assert.match(signOffRoute, /actual_start_time/);
  assert.match(signOffRoute, /actual_end_time/);
  assert.match(adminModal, /Shift sign-off/);
  assert.match(adminModal, /Approve actual hours/);
  assert.match(adminPage, /approveRosterShift/);
  assert.match(cloud, /shift_signoff_status/);
  assert.match(meRoute, /shift_signoff_note/);
  assert.match(sql, /shift_signoff_status/);
  assert.match(sql, /support_shifts_signoff_status_check/);
});

test("roster shift saving links assignments to staff invite and signed-in user identities", async () => {
  const route = await source("app/api/roster/shifts/route.ts");
  assert.match(route, /resolveAssignedStaff/);
  assert.match(route, /staff_invites\?select=id,name,email,invite_status&id=in/);
  assert.match(route, /users\?select=id,email,name&organisation_id=eq/);
  assert.match(route, /staffByEmail\.get/);
  assert.match(route, /usersByEmail\.get/);
  assert.match(route, /staff_user_id: worker\.staffUserId/);
  assert.match(route, /staff_invite_id: worker\.staffInviteId/);
  assert.doesNotMatch(route, /staff_invite_id: worker\.id/);
});

test("providers can choose built-in, imported or manual rostering workflows", async () => {
  const [mode, settings, page, settingsPage] = await Promise.all([
    source("lib/rostering-mode.ts"),
    source("components/admin/RosteringModeSettings.tsx"),
    source("components/roster/RosterPage.tsx"),
    source("app/admin/settings/page.tsx")
  ]);
  assert.match(mode, /"built-in" \| "imported" \| "manual"/);
  assert.match(mode, /empowernotes:rostering-mode-updated/);
  assert.match(mode, /Use EmpowerNotes roster/);
  assert.match(mode, /Import from another roster/);
  assert.match(mode, /Manual shift details/);
  assert.match(settings, /rosteringModeOptions\.map/);
  assert.match(settingsPage, /<RosteringModeSettings \/>/);
  assert.match(page, /getRosteringMode/);
  assert.match(page, /Import roster CSV/);
  assert.match(page, /parseRosterCsv/);
  assert.match(page, /rosteringMode === "manual"/);
  assert.match(page, /Add manual shift/);
});
