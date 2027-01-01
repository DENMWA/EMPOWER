"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { CalendarPlus, ChevronDown, ChevronLeft, ChevronRight, ClipboardList, Download, Upload } from "lucide-react";
import { ApprovedTimesheets } from "@/components/roster/ApprovedTimesheets";
import { CreateRosterShiftModal } from "@/components/roster/CreateRosterShiftModal";
import { EmployeeColourLegend } from "@/components/roster/EmployeeColourLegend";
import { RosterDayView } from "@/components/roster/RosterDayView";
import { RosterFilters } from "@/components/roster/RosterFilters";
import { RosterPlanningOverview } from "@/components/roster/RosterPlanningOverview";
import { RosterIntelligencePanel } from "@/components/roster/RosterIntelligencePanel";
import { RosterShiftModal } from "@/components/roster/RosterShiftModal";
import { RosterStatusReports } from "@/components/roster/RosterStatusReports";
import { RosterWeekView } from "@/components/roster/RosterWeekView";
import { PageHeader, Section } from "@/components/ui";
import { rosterDayTints } from "@/lib/roster-palette";
import { getTenantClients } from "@/lib/client-records";
import {
  filterRosterShifts,
  getRosterPlanningRange,
  getRosterWeekDays,
  getRosterFortnightDays,
  getRosterRangeShifts,
  getRosterShiftConflicts,
  getRosterCoverageColour,
  getShiftDurationHours,
  getShiftStaffLabel,
  approveRosterShift,
  markRosterShiftCompleted,
  markRosterShiftCancelled,
  markRosterShiftNoteCompleted,
  markRosterShiftVacant,
  assignManualRosterCover,
  getShiftAssignedWorkers,
  saveRosterShifts,
  type RosterFilters as RosterFiltersType,
  type RosterPlanningView,
  type RosterShift
} from "@/lib/roster";
import { loadTenantRosterShifts, saveRosterSeries, saveTenantRosterShift, type RosterSeriesChange } from "@/lib/roster-cloud";
import { getRosteringMode, rosteringModeOptions, type RosteringMode } from "@/lib/rostering-mode";
import { getTenantStaffInvites, isStaffActiveForRostering } from "@/lib/staff-records";
import { defaultOrganisationProfile, getTenantOrganisationProfile, type OrganisationProfile } from "@/lib/organisation-profile";

export function RosterPage({ initialView = "calendar" }: { initialView?: "calendar" | "timesheets" }) {
  const [workspaceView, setWorkspaceView] = useState(initialView);
  const [timesheetsOpened, setTimesheetsOpened] = useState(initialView === "timesheets");
  const [view, setView] = useState<RosterPlanningView>("week");
  const [selectedDate, setSelectedDate] = useState(new Date().toISOString().slice(0, 10));
  const [planningOffsetWeeks, setPlanningOffsetWeeks] = useState(0);
  const [filters, setFilters] = useState<RosterFiltersType>({ workerId: "all", serviceLocationId: "all", status: "all", noteState: "all" });
  const [shifts, setShifts] = useState<RosterShift[]>([]);
  const [activeShift, setActiveShift] = useState<RosterShift | null>(null);
  const [creating, setCreating] = useState(false);
  const [editingShift, setEditingShift] = useState<RosterShift | undefined>();
  const [shiftPrefill, setShiftPrefill] = useState<{ shiftDate?: string; workerIds?: string[] } | undefined>();
  const [staffOptions, setStaffOptions] = useState<Array<{ id: string; name: string }>>([]);
  const [clientOptions, setClientOptions] = useState<Array<{ id: string; name: string; profilePhotoPath?: string }>>([]);
  const [syncMessage, setSyncMessage] = useState("Loading roster from your workspace...");
  const [replacementShiftId, setReplacementShiftId] = useState("");
  const [rosterToolsReady, setRosterToolsReady] = useState(false);
  const [rosteringMode, setRosteringModeState] = useState<RosteringMode>("built-in");
  const [organisationProfile, setOrganisationProfile] = useState<OrganisationProfile>(defaultOrganisationProfile);
  const [uncoveredCount, setUncoveredCount] = useState(0);
  const updateCoverage = useCallback((uncovered: number) => setUncoveredCount(uncovered), []);

  useEffect(() => {
    Promise.all([loadTenantRosterShifts(), getTenantStaffInvites(), getTenantClients()]).then(([result, staff, clients]) => {
      setShifts(result.shifts);
      setStaffOptions(staff.filter(isStaffActiveForRostering).map(({ id, name }) => ({ id, name })));
      setClientOptions(clients.map(({ id, name, profilePhotoPath }) => ({ id, name, profilePhotoPath })));
      setSyncMessage(result.error || "Roster connected to workspace.");
    }).catch(() => {
      setShifts([]);
      setSyncMessage("The roster could not be loaded from the workspace.");
    });
  }, []);

  useEffect(() => {
    getTenantOrganisationProfile().then(setOrganisationProfile).catch(() => setOrganisationProfile(defaultOrganisationProfile));
  }, []);

  useEffect(() => {
    function syncRosteringMode() {
      setRosteringModeState(getRosteringMode());
    }

    syncRosteringMode();
    window.addEventListener("empowernotes:rostering-mode-updated", syncRosteringMode);
    return () => window.removeEventListener("empowernotes:rostering-mode-updated", syncRosteringMode);
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => setRosterToolsReady(true), 250);
    return () => window.clearTimeout(timer);
  }, []);

  const visibleShifts = useMemo(() => {
    const scoped = getRosterRangeShifts(shifts, selectedDate, view);
    return filterRosterShifts(scoped, filters);
  }, [filters, selectedDate, shifts, view]);
  const rosterSheetShifts = useMemo(() => getRosterRangeShifts(shifts, selectedDate, view), [selectedDate, shifts, view]);

  const rosterConflicts = shifts.flatMap((shift, index) => getRosterShiftConflicts(shift, shifts.slice(0, index)));
  const rosterWorkers = Array.from(new Map(shifts.flatMap((shift) => getShiftAssignedWorkers(shift)).map((worker) => [worker.id, worker])).values());
  const allRosterWorkers = Array.from(new Map([...staffOptions, ...rosterWorkers].filter((worker) => worker.id).map((worker) => [worker.id, worker])).values());
  const rosterLocations = Array.from(new Map(shifts.filter((shift) => shift.serviceLocationId).map((shift) => [shift.serviceLocationId!, { id: shift.serviceLocationId!, name: shift.serviceLocationName || shift.location }])).values());
  const selectedRange = getRosterPlanningRange(selectedDate, view);
  const selectedDateLabel = selectedRange.label;
  const rosterModeLabel = rosteringModeOptions.find((option) => option.value === rosteringMode)?.label || "Use EmpowerNotes roster";

  function jumpToCoveragePanel() {
    const panel = document.getElementById("roster-intelligence-panel");
    if (panel instanceof HTMLDetailsElement) panel.open = true;
    panel?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  async function copyLastWeek() {
    const thisWeekStart = getWeekStart(selectedDate);
    const lastWeekStart = new Date(thisWeekStart);
    lastWeekStart.setDate(lastWeekStart.getDate() - 7);
    const lastWeekEnd = new Date(lastWeekStart);
    lastWeekEnd.setDate(lastWeekEnd.getDate() + 6);
    const lastWeekStartKey = toDateKey(lastWeekStart);
    const lastWeekEndKey = toDateKey(lastWeekEnd);

    const sourceShifts = shifts.filter((shift) => shift.shiftDate >= lastWeekStartKey && shift.shiftDate <= lastWeekEndKey && shift.status !== "Cancelled" && shift.status !== "No Show");
    if (!sourceShifts.length) { setSyncMessage("No shifts found in the previous week to copy."); return; }

    const existingKeys = new Set(shifts.map((shift) => `${shift.participantId}|${shift.shiftDate}|${shift.startTime}`));
    const newShifts: RosterShift[] = [];
    let skipped = 0;
    for (const source of sourceShifts) {
      const sourceDate = new Date(`${source.shiftDate}T00:00:00`);
      sourceDate.setDate(sourceDate.getDate() + 7);
      const newDate = toDateKey(sourceDate);
      const key = `${source.participantId}|${newDate}|${source.startTime}`;
      if (existingKeys.has(key)) { skipped += 1; continue; }
      existingKeys.add(key);
      newShifts.push({
        ...source,
        id: crypto.randomUUID(),
        shiftDate: newDate,
        rosterSeriesId: undefined,
        status: "Scheduled",
        noteRequired: true,
        noteCompleted: false,
        actualStartTime: undefined,
        actualEndTime: undefined,
        shiftSignOffStatus: undefined,
        shiftSignOffNote: undefined,
        shiftSignedOffBy: undefined,
        shiftApprovedAt: undefined,
        shiftApprovedBy: undefined,
        progressNoteId: undefined
      });
    }

    if (!newShifts.length) { setSyncMessage(`No new shifts to copy — all ${skipped} already exist this week.`); return; }

    setSyncMessage(`Copying ${newShifts.length} shift${newShifts.length === 1 ? "" : "s"} from last week...`);
    const updatedShifts = [...shifts, ...newShifts];
    setShifts(updatedShifts);
    saveRosterShifts(updatedShifts);

    const results = await Promise.all(newShifts.map((shift) => saveTenantRosterShift(shift)));
    const failed = results.filter((result) => !result.savedToCloud).length;
    setSyncMessage(failed
      ? `Copied ${newShifts.length - failed} of ${newShifts.length} shifts. ${failed} failed to save${skipped ? ` (${skipped} skipped as already existing)` : ""} — check your connection and retry.`
      : `Copied ${newShifts.length} shift${newShifts.length === 1 ? "" : "s"} from last week${skipped ? `, skipped ${skipped} already present` : ""}.`);
  }

  function moveCalendar(direction: -1 | 1) {
    const date = new Date(`${selectedDate}T00:00:00`);
    if (view === "day") date.setDate(date.getDate() + direction);
    if (view === "week") date.setDate(date.getDate() + (7 * direction));
    if (view === "fortnight") date.setDate(date.getDate() + (14 * direction));
    if (view === "month") date.setMonth(date.getMonth() + direction);
    if (view === "quarter") date.setMonth(date.getMonth() + (3 * direction));
    if (view === "year") date.setFullYear(date.getFullYear() + direction);
    setSelectedDate(toDateKey(date));
  }

  function openWeek(date: string) {
    setSelectedDate(date);
    setView("week");
  }

  function openCreateShift(prefill?: { shiftDate?: string; workerIds?: string[] }) {
    setEditingShift(undefined);
    setShiftPrefill({ shiftDate: selectedDate, ...prefill });
    setCreating(true);
  }

  function jumpPlanningOffset(weeks: number) {
    const today = new Date();
    today.setDate(today.getDate() + weeks * 7);
    setPlanningOffsetWeeks(weeks);
    setSelectedDate(toDateKey(today));
  }

  function updateActive(updatedShifts: RosterShift[], shiftId: string) {
    setShifts(updatedShifts);
    saveRosterShifts(updatedShifts);
    if (activeShift) {
      setActiveShift(updatedShifts.find((shift) => shift.id === activeShift.id) ?? null);
    }
    const updatedShift = updatedShifts.find((shift) => shift.id === shiftId);
    if (updatedShift) {
      setSyncMessage("Saving roster change...");
      void saveTenantRosterShift(updatedShift).then((result) => {
        if (!result.savedToCloud) {
          setActiveShift(updatedShift);
          window.alert(`Roster save failed (via ${result.source}):\n\n${result.error || "Unknown error"}`);
        } else if (window.location.search.includes("debugRoster=1")) {
          window.alert(`Roster save OK (via ${result.source}):\n\n${JSON.stringify("debug" in result ? result.debug : {}, null, 2)}`);
        }
        setSyncMessage(result.savedToCloud
          ? result.error || "Roster change saved to workspace."
          : `${result.error || "Roster change could not be saved."} The shift remains visible here but workers will not see it until the workspace save succeeds.`);
      });
    }
  }

  async function saveShiftForm(shift: RosterShift, series?: RosterSeriesChange) {
    if (!series) return addShiftToCalendar(shift);
    const count = await saveRosterSeries(shift, series);
    const result = await loadTenantRosterShifts().catch(() => null);
    if (!result || result.error) {
      setSyncMessage(`${count} shifts saved. Refresh the roster to see them.`);
    } else {
      setShifts(result.shifts);
      setSyncMessage(`${count} roster ${count === 1 ? "shift" : "shifts"} saved.`);
    }
    keepRosterSheetOpenAfterSave(shift);
    return "";
  }

  function addShiftToCalendar(shift: RosterShift) {
    const conflicts = getRosterShiftConflicts(shift, shifts);
    if (conflicts.length) {
      const conflictSummary = conflicts.map(({ workerName, existingShift }) =>
        `${workerName} is already rostered with ${existingShift.participantName} from ${existingShift.startTime} to ${existingShift.endTime}`
      ).join("; ");
      return `Shift conflict: ${conflictSummary}. Change the worker or shift time before saving.`;
    }
    const updatedShifts = [...shifts, shift];
    setShifts(updatedShifts);
    saveRosterShifts(updatedShifts);
    keepRosterSheetOpenAfterSave(shift);
    setActiveShift(null);
    setSyncMessage("Saving new shift...");
    void saveTenantRosterShift(shift).then((result) => {
      if (!result.savedToCloud) {
        setActiveShift(null);
        window.alert(`Roster save failed (via ${result.source}):\n\n${result.error || "Unknown error"}`);
      } else if (window.location.search.includes("debugRoster=1")) {
        window.alert(`Roster save OK (via ${result.source}):\n\n${JSON.stringify("debug" in result ? result.debug : {}, null, 2)}`);
      }
      setSyncMessage(result.savedToCloud
        ? result.error || "New shift saved to workspace."
        : `${result.error || "New shift could not be saved."} The shift remains visible here but workers will not see it until the workspace save succeeds.`);
    });
    return "";
  }

  function keepRosterSheetOpenAfterSave(shift: RosterShift) {
    if (shift.shiftDate < selectedRange.startKey || shift.shiftDate > selectedRange.endKey) {
      setSelectedDate(shift.shiftDate);
    }
  }

  function assignRecommendedWorker(shiftId: string, worker: { id: string; name: string }, replacedId?: string) {
    const current = shifts.find((shift) => shift.id === shiftId);
    if (!current) return;
    const updated = assignManualRosterCover(current, worker, replacedId);
    if (updated === current) {
      setSyncMessage("This assignment could not be changed. Refresh the roster and check the selected worker or vacancy.");
      return;
    }
    if (getRosterShiftConflicts(updated, shifts).some(({ workerId }) => workerId === worker.id)) {
      setSyncMessage("This worker is already rostered during this shift.");
      return;
    }
    updateActive(shifts.map((shift) => shift.id === shiftId ? updated : shift), shiftId);
  }

  function startReplacementWorkflow(shiftId: string) {
    setReplacementShiftId(shiftId);
    setActiveShift(null);
    jumpToCoveragePanel();
  }

  function downloadRoster() {
    const rows = rosterSheetShifts
      .slice()
      .sort((first, second) => `${first.shiftDate} ${first.startTime}`.localeCompare(`${second.shiftDate} ${second.startTime}`))
      .map((shift) => ({ shift, colour: getRosterPdfColour(shift) }));
    const organisationName = organisationProfile.organisationName || "Organisation";
    const printed = printRosterPdf({
      filename: `${slugifyFilename(organisationName)}-roster-${view}-${selectedRange.startKey}-to-${selectedRange.endKey}.pdf`,
      organisationProfile,
      period: selectedDateLabel,
      mode: rosterModeLabel,
      days: view === "week" ? getRosterWeekDays(selectedDate) : view === "fortnight" ? getRosterFortnightDays(selectedDate) : [],
      rows
    });
    setSyncMessage(printed ? `${selectedDateLabel} roster PDF is ready to save.` : "Roster PDF could not open. Check browser pop-up or print settings.");
  }

  async function importRosterCsv(file: File | undefined) {
    if (!file) return;
    const text = await file.text();
    const imported = parseRosterCsv(text, clientOptions, staffOptions);
    if (!imported.shifts.length) {
      setSyncMessage(imported.warning || "No roster rows could be imported. Check the CSV headings and try again.");
      return;
    }
    const updated = mergeRosterShifts(shifts, imported.shifts);
    setShifts(updated);
    saveRosterShifts(updated);
    setSyncMessage(`${imported.shifts.length} roster shift${imported.shifts.length === 1 ? "" : "s"} imported. ${imported.warning}`);
    for (const shift of imported.shifts.filter((item) => item.participantId && item.participantId !== "imported-client")) {
      void saveTenantRosterShift(shift);
    }
  }

  return (
    <>
      <PageHeader
        eyebrow="Admin"
        title="Roster"
        actions={workspaceView === "calendar" ? rosteringMode === "imported" ? (
          <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-md bg-sea px-4 text-sm font-semibold text-white hover:bg-teal-800 focus-within:ring-2 focus-within:ring-teal-700 focus-within:ring-offset-2">
            <Upload size={17} aria-hidden="true" />
            Import roster CSV
            <input type="file" accept=".csv,text/csv" className="sr-only" onChange={(event) => { void importRosterCsv(event.target.files?.[0]); event.target.value = ""; }} />
          </label>
        ) : (
          <button type="button" onClick={() => openCreateShift()} className="inline-flex min-h-11 items-center gap-2 rounded-md bg-sea px-4 text-sm font-semibold text-white hover:bg-teal-800">
            <CalendarPlus size={18} aria-hidden="true" />
            {rosteringMode === "manual" ? "Add manual shift" : "Add shift"}
          </button>
        ) : null}
      />

      <Section className="min-w-0 space-y-4">
        <div role="group" aria-label="Roster view" className="inline-grid grid-cols-2 gap-1 rounded-md border border-slate-200 bg-slate-50 p-1">
          {(["calendar", "timesheets"] as const).map((item) => (
            <button
              key={item}
              type="button"
              aria-pressed={workspaceView === item}
              onClick={() => {
                setWorkspaceView(item);
                if (item === "timesheets") setTimesheetsOpened(true);
              }}
              className={`inline-flex min-h-10 items-center justify-center gap-2 rounded px-3 text-sm font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700 ${workspaceView === item ? "bg-white text-teal-900 shadow-sm ring-1 ring-teal-200" : "text-slate-700 hover:bg-white/70"}`}
            >
              {item === "timesheets" ? <ClipboardList size={16} aria-hidden="true" /> : null}
              {item === "calendar" ? "Calendar" : "Timesheets"}
            </button>
          ))}
        </div>

        {timesheetsOpened ? (
          <div hidden={workspaceView !== "timesheets"}>
            <ApprovedTimesheets />
          </div>
        ) : null}

        <div hidden={workspaceView !== "calendar"}>
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <button type="button" onClick={() => moveCalendar(-1)} className="grid size-10 place-items-center rounded-md border border-slate-300 bg-white text-slate-700 hover:border-teal-400" aria-label={`Previous ${view}`}>
                  <ChevronLeft size={18} aria-hidden="true" />
                </button>
                <button type="button" onClick={() => jumpPlanningOffset(0)} className="min-h-10 rounded-md border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-700 hover:border-teal-400">
                  Today
                </button>
                <button type="button" onClick={() => moveCalendar(1)} className="grid size-10 place-items-center rounded-md border border-slate-300 bg-white text-slate-700 hover:border-teal-400" aria-label={`Next ${view}`}>
                  <ChevronRight size={18} aria-hidden="true" />
                </button>
                <h2 className="text-base font-bold text-ink">{selectedDateLabel}</h2>
              </div>
              <select aria-label="Calendar view" value={view} onChange={(event) => setView(event.target.value as RosterPlanningView)} className="min-h-10 rounded-md border border-slate-300 bg-white px-3 text-sm font-semibold text-ink">
                <option value="day">Day</option>
                <option value="week">Week</option>
                <option value="fortnight">Fortnight</option>
                <option value="month">Month</option>
                <option value="quarter">Quarter</option>
                <option value="year">Year</option>
              </select>
            </div>

            {syncMessage && syncMessage !== "Roster connected to workspace." ? (
              <p role="status" className="text-sm text-slate-700">{syncMessage}</p>
            ) : null}

            {uncoveredCount > 0 && rosteringMode !== "manual" ? (
              <button type="button" onClick={jumpToCoveragePanel} className="min-h-10 rounded-md border border-red-200 bg-red-50 px-3 text-sm font-semibold text-red-800 hover:bg-red-100">
                Review {uncoveredCount} coverage {uncoveredCount === 1 ? "gap" : "gaps"}
              </button>
            ) : null}

            {view === "day" ? (
              <RosterDayView date={selectedDate} shifts={visibleShifts} onOpenShift={setActiveShift} />
            ) : view === "week" || view === "fortnight" ? (
              <RosterWeekView
                selectedDate={selectedDate}
                span={view}
                shifts={visibleShifts}
                workers={filters.workerId === "all" ? allRosterWorkers : allRosterWorkers.filter((worker) => worker.id === filters.workerId)}
                onOpenShift={setActiveShift}
                onCreateShift={({ shiftDate, workerId }) => openCreateShift({ shiftDate, workerIds: workerId ? [workerId] : [] })}
              />
            ) : (
              <RosterPlanningOverview selectedDate={selectedDate} view={view} shifts={visibleShifts} onSelectDate={openWeek} />
            )}

            <details className="group rounded-md border border-slate-200 bg-white">
              <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 px-4 py-2 text-sm font-semibold text-ink [&::-webkit-details-marker]:hidden">
                Filters and calendar tools
                <ChevronDown size={17} className="shrink-0 group-open:rotate-180" aria-hidden="true" />
              </summary>
              <div className="space-y-4 border-t border-slate-100 p-4">
                <RosterFilters filters={filters} onChange={setFilters} workers={allRosterWorkers} serviceLocations={rosterLocations} />
                <div className="flex flex-wrap items-end gap-3">
                  <label className="grid gap-1 text-sm font-medium text-slate-700">
                    Go to date
                    <input type="date" value={selectedDate} onChange={(event) => { if (event.target.value) setSelectedDate(event.target.value); }} className="min-h-10 rounded-md border border-slate-300 px-3" />
                  </label>
                  <button type="button" onClick={() => void copyLastWeek()} className="inline-flex min-h-10 items-center gap-2 rounded-md border border-slate-300 px-3 text-sm font-semibold text-ink hover:border-teal-400">
                    <CalendarPlus size={17} aria-hidden="true" />Copy last week
                  </button>
                  <button type="button" onClick={downloadRoster} className="inline-flex min-h-10 items-center gap-2 rounded-md border border-slate-300 px-3 text-sm font-semibold text-ink hover:border-teal-400">
                    <Download size={17} aria-hidden="true" />Download PDF roster
                  </button>
                </div>
                {view === "week" || view === "fortnight" ? (
                  <label className="grid max-w-sm gap-2 text-sm font-medium text-slate-700">
                    {planningOffsetWeeks === 0 ? "Plan ahead from this week" : `${planningOffsetWeeks} weeks ahead`}
                    <input type="range" min="0" max="52" step={view === "fortnight" ? "2" : "1"} value={planningOffsetWeeks}
                      onChange={(event) => jumpPlanningOffset(Number(event.target.value))} className="w-full accent-teal-700" />
                  </label>
                ) : null}
                <div className="flex flex-wrap gap-x-4 gap-y-2 text-xs font-medium">
                  <span className="text-sky-800">Blue: Assigned</span>
                  <span className="text-amber-800">Yellow: Unassigned</span>
                  <span className="text-red-800">Red: Vacant or cancelled</span>
                </div>
                <EmployeeColourLegend workers={allRosterWorkers} />
                <Link href="/admin/settings?section=rostering" className="inline-flex min-h-10 items-center text-sm font-semibold text-teal-800 underline underline-offset-2">
                  Roster source: {rosterModeLabel}
                </Link>
                {rosteringMode === "imported" ? <p className="text-sm text-slate-600">CSV columns: date, start, end, client, staff, support type, location, ratio and instructions.</p> : null}
              </div>
            </details>

            {rosteringMode !== "manual" && rosterToolsReady ? (
              <RosterIntelligencePanel shifts={shifts} selectedDate={selectedDate} replacementShiftId={replacementShiftId} onAssign={assignRecommendedWorker} onCoverageChange={updateCoverage} />
            ) : null}

            <details className="group rounded-md border border-slate-200 bg-white">
              <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 px-4 py-2 text-sm font-semibold text-ink [&::-webkit-details-marker]:hidden">
                Reports and conflicts
                {rosterConflicts.length ? <span className="ml-auto text-xs font-semibold text-red-800">{rosterConflicts.length} to review</span> : null}
                <ChevronDown size={17} className="shrink-0 group-open:rotate-180" aria-hidden="true" />
              </summary>
              <div className="space-y-4 border-t border-slate-100 p-4">
                {rosterConflicts.length ? (
                  <ul className="space-y-2 text-sm text-red-800">
                    {rosterConflicts.map(({ workerId, workerName, candidateShift, existingShift }, index) => (
                      <li key={`${workerId}-${existingShift.id}-${index}`}>{workerName}: {existingShift.participantName} {existingShift.startTime}-{existingShift.endTime} overlaps {candidateShift.participantName} {candidateShift.startTime}-{candidateShift.endTime} on {existingShift.shiftDate}.</li>
                    ))}
                  </ul>
                ) : null}
                <RosterStatusReports shifts={shifts} selectedDate={selectedDate} />
              </div>
            </details>
          </div>
        </div>
      </Section>

      <RosterShiftModal
        shift={activeShift}
        onClose={() => setActiveShift(null)}
        onComplete={(shiftId) => updateActive(markRosterShiftCompleted(shifts, shiftId), shiftId)}
        onNoteCompleted={(shiftId) => updateActive(markRosterShiftNoteCompleted(shifts, shiftId), shiftId)}
        onCancelShift={(shiftId) => updateActive(markRosterShiftCancelled(shifts, shiftId), shiftId)}
        onMarkVacant={(shiftId) => updateActive(markRosterShiftVacant(shifts, shiftId), shiftId)}
        onApproveSignOff={(shiftId) => updateActive(approveRosterShift(shifts, shiftId), shiftId)}
        onRequestReplacement={startReplacementWorkflow}
        onEditRecurring={(shift) => { setActiveShift(null); setShiftPrefill(undefined); setEditingShift(shift); setCreating(true); }}
      />
      <CreateRosterShiftModal
        open={creating}
        onClose={() => { setCreating(false); setEditingShift(undefined); }}
        onCreate={saveShiftForm}
        prefill={shiftPrefill}
        editingShift={editingShift}
        futureShifts={editingShift ? shifts.filter((shift) =>
          shift.rosterSeriesId === editingShift.rosterSeriesId && shift.status === "Scheduled" &&
          !shift.actualStartTime && !shift.actualEndTime && !shift.shiftApprovedAt &&
          (!shift.shiftSignOffStatus || shift.shiftSignOffStatus === "Not started") &&
          `${shift.shiftDate}T${shift.startTime}` >= `${editingShift.shiftDate}T${editingShift.startTime}`
        ).sort((a, b) => a.shiftDate.localeCompare(b.shiftDate) || a.startTime.localeCompare(b.startTime) || a.id.localeCompare(b.id)) : []}
      />
    </>
  );
}

function toDateKey(date: Date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function getWeekStart(dateKey: string) {
  const date = new Date(`${dateKey}T00:00:00`);
  const day = date.getDay();
  date.setDate(date.getDate() + (day === 0 ? -6 : 1 - day));
  return date;
}

function parseRosterCsv(text: string, clients: Array<{ id: string; name: string; profilePhotoPath?: string }>, staff: Array<{ id: string; name: string }>) {
  const [headerRow, ...dataRows] = parseCsvRows(text);
  if (!headerRow?.length) return { shifts: [] as RosterShift[], warning: "The CSV file is empty." };
  const headers = headerRow.map((value) => normaliseHeading(value));
  const clientByName = new Map(clients.map((client) => [normaliseLookup(client.name), client]));
  const staffByName = new Map(staff.map((worker) => [normaliseLookup(worker.name), worker]));
  const warnings: string[] = [];

  const shifts = dataRows.map((row, index): RosterShift | null => {
    const value = (...names: string[]) => {
      const headingIndex = names.map(normaliseHeading).map((name) => headers.indexOf(name)).find((position) => position >= 0);
      return headingIndex === undefined ? "" : row[headingIndex]?.trim() || "";
    };
    const shiftDate = normaliseDate(value("date", "shift date", "service date"));
    const startTime = normaliseTime(value("start", "start time", "from"));
    const endTime = normaliseTime(value("end", "finish", "finish time", "to"));
    const clientName = value("client", "participant", "person", "customer") || "Imported client";
    const workerName = value("staff", "worker", "employee", "assigned staff") || "Unassigned";
    const client = clientByName.get(normaliseLookup(clientName));
    const worker = staffByName.get(normaliseLookup(workerName));
    if (!shiftDate || !startTime || !endTime) {
      warnings.push(`Row ${index + 2} missing date or time`);
      return null;
    }
    if (!client) warnings.push(`Row ${index + 2} client not matched`);
    if (workerName !== "Unassigned" && !worker) warnings.push(`Row ${index + 2} staff not matched`);

    return {
      id: `imported-${shiftDate}-${startTime}-${normaliseLookup(clientName).replace(/[^a-z0-9]+/g, "-")}-${index}`,
      participantId: client?.id || "imported-client",
      participantName: client?.name || clientName,
      participantPhotoPath: client?.profilePhotoPath,
      workerId: worker?.id || "",
      workerName: worker?.name || workerName,
      assignedWorkers: worker ? [worker] : [],
      staffingRatio: value("ratio", "staffing ratio") || "1:1",
      supportType: value("support type", "service", "shift type") || "Imported support",
      shiftDate,
      startTime,
      endTime,
      location: value("location", "address", "house", "service location") || "Imported location",
      shiftInstructions: value("instructions", "notes", "shift instructions") || "Imported from external roster.",
      status: "Scheduled",
      noteRequired: true,
      noteCompleted: false
    };
  }).filter((shift): shift is RosterShift => Boolean(shift));

  return {
    shifts,
    warning: Array.from(new Set(warnings)).slice(0, 4).join("; ")
  };
}

function mergeRosterShifts(existing: RosterShift[], imported: RosterShift[]) {
  const next = new Map(existing.map((shift) => [shift.id, shift]));
  imported.forEach((shift) => next.set(shift.id, shift));
  return Array.from(next.values()).sort((first, second) => `${first.shiftDate} ${first.startTime}`.localeCompare(`${second.shiftDate} ${second.startTime}`));
}

function parseCsvRows(text: string) {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    const next = text[index + 1];
    if (char === "\"" && quoted && next === "\"") {
      cell += "\"";
      index += 1;
    } else if (char === "\"") {
      quoted = !quoted;
    } else if (char === "," && !quoted) {
      row.push(cell);
      cell = "";
    } else if ((char === "\n" || char === "\r") && !quoted) {
      if (char === "\r" && next === "\n") index += 1;
      row.push(cell);
      if (row.some((value) => value.trim())) rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += char;
    }
  }

  row.push(cell);
  if (row.some((value) => value.trim())) rows.push(row);
  return rows;
}

function normaliseHeading(value: string) {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function normaliseLookup(value: string) {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

function normaliseDate(value: string) {
  const trimmed = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const match = trimmed.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})$/);
  if (!match) return "";
  const [, day, month, rawYear] = match;
  const year = rawYear.length === 2 ? `20${rawYear}` : rawYear;
  return `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
}

function normaliseTime(value: string) {
  const trimmed = value.trim().toLowerCase();
  const match = trimmed.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/);
  if (!match) return "";
  let hour = Number(match[1]);
  const minute = match[2] || "00";
  const period = match[3];
  if (period === "pm" && hour < 12) hour += 12;
  if (period === "am" && hour === 12) hour = 0;
  if (hour > 23 || Number(minute) > 59) return "";
  return `${String(hour).padStart(2, "0")}:${minute}`;
}

function getRosterPdfColour(shift: RosterShift) {
  const coverage = getRosterCoverageColour(shift);
  if (coverage.label === "Vacant / cancelled") {
    return { label: coverage.label, border: "#dc2626", background: "#fef2f2", pill: "#dc2626", text: "#7f1d1d" };
  }
  if (coverage.label === "Unassigned") {
    return { label: coverage.label, border: "#f59e0b", background: "#fffbeb", pill: "#f59e0b", text: "#78350f" };
  }
  return { label: coverage.label, border: "#0284c7", background: "#eff6ff", pill: "#0284c7", text: "#0c4a6e" };
}

function printRosterPdf({ filename, organisationProfile, period, mode, days, rows }: {
  filename: string;
  organisationProfile: OrganisationProfile;
  period: string;
  mode: string;
  days: ReturnType<typeof getRosterWeekDays>;
  rows: Array<{ shift: RosterShift; colour: ReturnType<typeof getRosterPdfColour> }>;
}) {
  const generatedAt = new Date().toLocaleString("en-AU", { dateStyle: "medium", timeStyle: "short" });
  const organisationName = organisationProfile.organisationName || "Organisation";
  const showBranding = organisationProfile.includeInDownloads;
  const logo = showBranding && organisationProfile.logoDataUrl
    ? `<img src="${escapeRosterHtml(organisationProfile.logoDataUrl)}" alt="${escapeRosterHtml(organisationName)} logo" class="logo" />`
    : "";
  const organisationDetails = [
    organisationProfile.abn ? `ABN: ${organisationProfile.abn}` : "",
    organisationProfile.providerNumber ? `NDIS provider number: ${organisationProfile.providerNumber}` : "",
    organisationProfile.phone ? `Phone: ${organisationProfile.phone}` : "",
    organisationProfile.email ? `Email: ${organisationProfile.email}` : "",
    organisationProfile.website ? `Website: ${organisationProfile.website}` : "",
    organisationProfile.address ? `Address: ${organisationProfile.address}` : ""
  ].filter(Boolean);
  const totalHours = getRosterPdfHours(rows.map((row) => row.shift));
  const calendar = printRosterCalendar(days, rows.map((row) => row.shift));
  const rowHtml = rows.length ? rows.map(({ shift, colour }) => `
    <tr style="border-left: 6px solid ${colour.border}; background: ${colour.background}; color: ${colour.text};">
      <td><strong>${escapeRosterHtml(formatRosterDate(shift.shiftDate))}</strong><span>${escapeRosterHtml(`${shift.startTime} - ${shift.endTime}`)}</span></td>
      <td><strong>${escapeRosterHtml(shift.participantName)}</strong><span>${escapeRosterHtml(shift.location)}</span></td>
      <td><strong>${escapeRosterHtml(getShiftStaffLabel(shift))}</strong><span>${escapeRosterHtml(shift.staffingRatio || "1:1")}</span></td>
      <td><strong>${escapeRosterHtml(formatRosterPdfHours(getShiftDurationHours(shift.startTime, shift.endTime)))}</strong><span>${escapeRosterHtml(shift.supportType)}</span></td>
      <td><strong>${escapeRosterHtml(shift.shiftInstructions || "No additional instructions recorded.")}</strong></td>
      <td><span class="status" style="background: ${colour.pill};">${escapeRosterHtml(colour.label)}</span><span>${escapeRosterHtml(shift.noteRequired ? (shift.noteCompleted ? "Note completed" : "Note required") : "Note not required")}</span></td>
    </tr>
  `).join("") : `<tr><td colspan="6" class="empty">No roster shifts are recorded for this period.</td></tr>`;
  const documentHtml = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${escapeRosterHtml(filenameWithoutExtension(filename))}</title>
  <style>
    @page { size: A4 landscape; margin: 12mm; }
    * { box-sizing: border-box; }
    body { margin: 0; background: #f8fafc; color: #102a33; font-family: Arial, Helvetica, sans-serif; }
    main { min-height: 100vh; padding: 24px; background: #ffffff; }
    header { display: flex; justify-content: space-between; gap: 24px; border-bottom: 4px solid #1f8a86; padding-bottom: 16px; }
    h1 { margin: 0; color: #073b44; font-size: 28px; letter-spacing: 0; }
    .brand-details { color: #334155; font-size: 12px; line-height: 1.55; }
    .logo { max-width: 180px; max-height: 72px; object-fit: contain; }
    .subtitle { margin: 8px 0 0; color: #475569; font-size: 13px; line-height: 1.5; }
    .meta { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; margin: 18px 0; }
    .meta div { border: 1px solid #cbd5e1; border-radius: 8px; padding: 10px; background: #f8fafc; }
    .meta span, td span { display: block; color: #475569; font-size: 11px; line-height: 1.45; margin-top: 4px; }
    .meta strong { display: block; font-size: 13px; color: #102a33; }
    .legend { display: flex; gap: 10px; flex-wrap: wrap; margin-bottom: 14px; }
    .legend span { display: inline-flex; align-items: center; gap: 7px; border-radius: 999px; padding: 7px 10px; font-size: 12px; font-weight: 700; }
    .dot { width: 10px; height: 10px; border-radius: 999px; display: inline-block; }
    table { width: 100%; border-collapse: separate; border-spacing: 0 8px; }
    th { color: #475569; font-size: 11px; text-transform: uppercase; text-align: left; padding: 0 10px 4px; letter-spacing: .04em; }
    td { padding: 12px 10px; vertical-align: top; border-top: 1px solid #dbeafe; border-bottom: 1px solid #dbeafe; font-size: 12px; line-height: 1.4; }
    td:first-child { border-radius: 8px 0 0 8px; border-left: 1px solid #dbeafe; }
    td:last-child { border-radius: 0 8px 8px 0; border-right: 1px solid #dbeafe; }
    td strong { display: block; color: inherit; font-size: 13px; }
    tfoot td { background: #f1f5f9; border-color: #94a3b8; color: #073b44; font-size: 13px; }
    .status { display: inline-flex; border-radius: 999px; color: white; font-size: 11px; font-weight: 800; padding: 6px 8px; margin-bottom: 4px; }
    .empty { text-align: center; color: #475569; border: 1px dashed #cbd5e1; border-radius: 8px; background: #f8fafc; padding: 26px; }
    footer { margin-top: 16px; color: #64748b; font-size: 10px; border-top: 1px solid #e2e8f0; padding-top: 10px; }
    * { print-color-adjust: exact; -webkit-print-color-adjust: exact; }
    .calendar { margin: 14px 0 24px; }
    .calendar h2, .detail-title { color: #073b44; font-size: 15px; margin: 14px 0 6px; }
    .calendar table { table-layout: fixed; border-collapse: collapse; }
    .calendar th, .calendar td { padding: 5px; border: 1px solid #cbd5e1; overflow-wrap: anywhere; font-size: 10px; }
    .calendar th { text-transform: none; color: #17212b; letter-spacing: 0; }
    .calendar tr { break-inside: avoid; }
    .calendar thead { display: table-header-group; }
    .calendar .staff-col { width: 14%; }
    .calendar .metric-col { width: 6%; }
    .calendar .shift-count { background: #e0f2fe; text-align: center; }
    .calendar .hours { background: #ede9fe; text-align: center; }
    .calendar .vacancy { background: #ffe4e6; text-align: center; }
    .calendar .needs-coverage { background: #fecdd3; color: #881337; }
    .calendar .coverage { background: #ccfbf1; text-align: left; }
    .calendar .allocation { background: #fef3c7; }
    .calendar .shift { border-left: 3px solid; padding: 3px 4px; margin-bottom: 3px; }
    .calendar .shift:last-child { margin-bottom: 0; }
    .calendar .shift span { font-size: 9px; margin-top: 0; }
    .calendar .shift strong { font-size: 10px; }
    @media print { body { background: #ffffff; } main { padding: 0; } }
  </style>
</head>
<body>
  <main>
    <header>
      <div>
        <h1>${escapeRosterHtml(organisationName)}</h1>
        <p class="subtitle"><strong>Roster</strong> · ${escapeRosterHtml(period)}</p>
        ${showBranding && organisationDetails.length ? `<div class="brand-details">${organisationDetails.map(escapeRosterHtml).join(" · ")}</div>` : ""}
      </div>
      <div>${logo}<p class="subtitle"><strong>Generated</strong><br />${escapeRosterHtml(generatedAt)}</p></div>
    </header>
    <section class="meta">
      <div><span>Organisation</span><strong>${escapeRosterHtml(organisationName)}</strong></div>
      <div><span>Period</span><strong>${escapeRosterHtml(period)}</strong></div>
      <div><span>Roster source</span><strong>${escapeRosterHtml(mode)}</strong></div>
      <div><span>Total shifts / hours</span><strong>${rows.length} shifts · ${escapeRosterHtml(formatRosterPdfHours(totalHours))}</strong></div>
    </section>
    <section class="legend" aria-label="Roster colour legend">
      <span style="background:#eff6ff;color:#0c4a6e;"><i class="dot" style="background:#0284c7;"></i>Assigned shift</span>
      <span style="background:#fffbeb;color:#78350f;"><i class="dot" style="background:#f59e0b;"></i>Unassigned shift</span>
      <span style="background:#fef2f2;color:#7f1d1d;"><i class="dot" style="background:#dc2626;"></i>Vacant or cancelled</span>
    </section>
    ${calendar}
    <h2 class="detail-title">Shift details</h2>
    <table>
      <thead><tr><th>Date / time</th><th>Client / location</th><th>Staff / ratio</th><th>Hours / support</th><th>Instructions</th><th>Status</th></tr></thead>
      <tbody>${rowHtml}</tbody>
      <tfoot><tr><td colspan="3"><strong>Roster period total</strong></td><td><strong>${escapeRosterHtml(formatRosterPdfHours(totalHours))}</strong></td><td colspan="2"><span>Total excludes cancelled and no-show shifts.</span></td></tr></tfoot>
    </table>
    <footer>Generated by EmpowerNotes. Confirm all roster details against the provider record before payroll, billing, audit or external sharing.</footer>
  </main>
</body>
</html>`;
  return printRosterHtml(filename, documentHtml);
}

function printRosterCalendar(days: ReturnType<typeof getRosterWeekDays>, shifts: RosterShift[]) {
  if (!days.length || !shifts.length) return "";
  const summaries: string[] = [];
  for (let offset = 0; offset < days.length; offset += 7) {
    const week = days.slice(offset, offset + 7);
    const dates = new Set(week.map((day) => day.dateKey));
    const weekShifts = shifts.filter((shift) => dates.has(shift.shiftDate));
    const people = new Map<string, { name: string; shifts: RosterShift[] }>();
    for (const shift of weekShifts) {
      const workers = getShiftAssignedWorkers(shift).filter((worker) => worker.id && worker.name && worker.name !== "Unassigned" && worker.name !== "Vacant");
      for (const worker of workers.length ? workers : [{ id: "", name: "Unassigned / vacant" }]) {
        const row = people.get(worker.id) ?? { name: worker.name, shifts: [] };
        row.shifts.push(shift);
        people.set(worker.id, row);
      }
    }
    const vacantCount = (items: RosterShift[]) => items.filter((shift) => ["Unassigned", "Vacant / cancelled"].includes(getRosterCoverageColour(shift).label)).length;
    const totals = (items: RosterShift[]) => {
      const vacant = vacantCount(items);
      const active = items.filter((shift) => shift.status !== "Cancelled" && shift.status !== "No Show").length;
      return `<td class="shift-count">${active}</td><td class="hours">${escapeRosterHtml(formatRosterPdfHours(getRosterPdfHours(items)))}</td><td class="vacancy${vacant ? " needs-coverage" : ""}">${vacant}</td>`;
    };
    const sorted = [...people].sort(([a, first], [b, second]) => !a ? -1 : !b ? 1 : first.name.localeCompare(second.name));
    const body = sorted.map(([id, row]) => `<tr><th scope="row" class="coverage${id ? "" : " allocation"}">${escapeRosterHtml(row.name)}</th>${week.map((day, index) => `<td style="background:${rosterDayTints[index].printCell}">${row.shifts.filter((shift) => shift.shiftDate === day.dateKey).map((shift) => {
      const colour = getRosterPdfColour(shift);
      return `<div class="shift" style="border-color:${colour.border};background:${colour.background};color:${colour.text}">
        <strong>${escapeRosterHtml(shift.startTime + "–" + shift.endTime)}</strong>
        <span>${escapeRosterHtml(shift.participantName)}</span>
        <span>${escapeRosterHtml(colour.label)}</span>
      </div>`;
    }).join("") || "–"}</td>`).join("")}${totals(row.shifts)}</tr>`).join("");
    summaries.push(`<section class="calendar">
      <h2>Week of ${escapeRosterHtml(formatRosterDate(week[0].dateKey))}</h2>
      <table>
        <colgroup><col class="staff-col" />${week.map(() => "<col />").join("")}<col class="metric-col" span="3" /></colgroup>
        <thead><tr><th scope="col" class="coverage">Staff / coverage</th>${week.map((day, index) => `<th scope="col" style="background:${rosterDayTints[index].printHeading}">${escapeRosterHtml(day.label)}<br />${escapeRosterHtml(day.shortDate)}</th>`).join("")}<th scope="col" class="shift-count">Shifts</th><th scope="col" class="hours">Hours</th><th scope="col" class="vacancy">Vacant</th></tr></thead>
        <tbody>${body || '<tr><td colspan="11">No shifts this week.</td></tr>'}
        <tr><th scope="row" class="coverage">Week total</th>${week.map((day, index) => `<td style="background:${rosterDayTints[index].printHeading}">${escapeRosterHtml(formatRosterPdfHours(getRosterPdfHours(weekShifts.filter((shift) => shift.shiftDate === day.dateKey))))}</td>`).join("")}${totals(weekShifts)}</tr></tbody>
      </table>
    </section>`);
  }
  return summaries.join("");
}

function printRosterHtml(filename: string, content: string) {
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.style.position = "fixed";
  frame.style.width = "1px";
  frame.style.height = "1px";
  frame.style.right = "0";
  frame.style.bottom = "0";
  frame.style.border = "0";
  frame.style.opacity = "0";
  document.body.appendChild(frame);

  const printWindow = frame.contentWindow;
  const printDocument = frame.contentDocument;
  if (!printWindow || !printDocument) {
    frame.remove();
    return false;
  }

  printDocument.open();
  printDocument.write(content.replace(/<title>.*?<\/title>/, `<title>${escapeRosterHtml(filenameWithoutExtension(filename))}</title>`));
  printDocument.close();
  const cleanup = () => window.setTimeout(() => frame.remove(), 500);
  printWindow.addEventListener("afterprint", cleanup, { once: true });
  window.setTimeout(() => {
    printWindow.focus();
    printWindow.print();
    window.setTimeout(cleanup, 60_000);
  }, 500);
  return true;
}

function formatRosterDate(value: string) {
  const date = new Date(`${value}T00:00:00`);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short", year: "numeric" });
}

function getRosterPdfHours(shifts: RosterShift[]) {
  return Math.round(shifts
    .filter((shift) => shift.status !== "Cancelled" && shift.status !== "No Show")
    .reduce((total, shift) => total + getShiftDurationHours(shift.startTime, shift.endTime), 0) * 100) / 100;
}

function formatRosterPdfHours(hours: number) {
  return `${hours.toFixed(hours % 1 === 0 ? 0 : 1)} hours`;
}

function filenameWithoutExtension(filename: string) {
  return filename.replace(/\.[a-z0-9]+$/i, "");
}

function slugifyFilename(value: string) {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "organisation";
}

function escapeRosterHtml(value: string | number) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
