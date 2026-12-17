"use client";

import { RosterStatusBadge } from "@/components/roster/RosterStatusBadge";
import { getRosterCoverageColour, getRosterFortnightDays, getRosterWeekDays, getShiftAssignedWorkers, getShiftDurationHours, getShiftStaffLabel, type RosterShift } from "@/lib/roster";
import { cn } from "@/lib/utils";

type RosterRow = {
  id: string;
  name: string;
  shifts: RosterShift[];
};

// Keep day tints quieter than the blue, amber and red used by shift cards.
const dayTints = [
  { heading: "bg-teal-100/70", cell: "bg-teal-50/60" },
  { heading: "bg-sky-100/70", cell: "bg-sky-50/60" },
  { heading: "bg-violet-100/60", cell: "bg-violet-50/60" },
  { heading: "bg-orange-100/60", cell: "bg-orange-50/60" },
  { heading: "bg-emerald-100/60", cell: "bg-emerald-50/60" },
  { heading: "bg-rose-100/55", cell: "bg-rose-50/50" },
  { heading: "bg-indigo-100/60", cell: "bg-indigo-50/55" }
] as const;

export function RosterWeekView({
  selectedDate,
  span = "week",
  shifts,
  workers,
  onOpenShift,
  onCreateShift
}: {
  selectedDate: string;
  span?: "week" | "fortnight";
  shifts: RosterShift[];
  workers: Array<{ id: string; name: string }>;
  onOpenShift: (shift: RosterShift) => void;
  onCreateShift: (input: { shiftDate: string; workerId?: string }) => void;
}) {
  const days = span === "fortnight" ? getRosterFortnightDays(selectedDate) : getRosterWeekDays(selectedDate);
  const rows = getRosterRows(shifts, workers);
  const dayColumns = span === "fortnight" ? "grid-cols-[180px_repeat(14,minmax(120px,1fr))_80px_80px_90px]" : "grid-cols-[180px_repeat(7,minmax(120px,1fr))_80px_80px_90px]";
  const dayTotals = days.map((day) => ({
    dateKey: day.dateKey,
    hours: getShiftHours(shifts.filter((shift) => shift.shiftDate === day.dateKey))
  }));
  const periodHours = getShiftHours(shifts);
  const periodVacancies = shifts.filter(needsCoverage).length;

  return (
    <div className="overflow-x-auto rounded-md border border-slate-200 bg-white shadow-sm">
      <div className={cn(span === "fortnight" ? "min-w-[1960px]" : "min-w-[1120px]")}>
        <div className={cn("grid border-b border-slate-200 bg-slate-100 text-ink", dayColumns)}>
          <div className="sticky left-0 z-10 bg-teal-100 px-3 py-3 text-sm font-bold text-teal-950">Staff / coverage</div>
          {days.map((day, index) => (
            <div key={day.dateKey} className={cn("border-l border-slate-200/80 px-3 py-3 text-center", dayTints[index % dayTints.length].heading)}>
              <p className="text-sm font-bold">{day.label}</p>
              <p className="text-xs text-slate-600">{day.shortDate}</p>
            </div>
          ))}
          <div className="border-l border-sky-200 bg-sky-100 px-3 py-3 text-center text-sm font-bold text-sky-950">Shifts</div>
          <div className="border-l border-violet-200 bg-violet-100 px-3 py-3 text-center text-sm font-bold text-violet-950">Hours</div>
          <div className="border-l border-rose-200 bg-rose-100 px-3 py-3 text-center text-sm font-bold text-rose-950">Vacant</div>
        </div>

        {rows.length ? rows.map((row, rowIndex) => {
          const rowActiveShifts = row.shifts.filter((shift) => shift.status !== "Cancelled" && shift.status !== "No Show").length;
          const rowHours = getShiftHours(row.shifts);
          const rowVacantShifts = row.shifts.filter(needsCoverage).length;

          return (
            <div key={row.id} className={cn("grid border-b border-slate-100", dayColumns, rowIndex % 2 ? "bg-slate-50/60" : "bg-white")}>
              <div className={cn("sticky left-0 z-10 border-r border-slate-200 px-3 py-3", row.id === "unassigned" ? "bg-amber-50" : rowIndex % 2 ? "bg-teal-50" : "bg-[#f2faf8]")}>
                <p className="text-sm font-bold text-ink">{row.name}</p>
                <p className={cn("mt-1 text-xs font-medium", row.id === "unassigned" ? "text-amber-900" : "text-teal-800")}>{row.id === "unassigned" ? "Needs allocation" : "Rostered worker"}</p>
              </div>

              {days.map((day, index) => {
                const dayShifts = row.shifts.filter((shift) => shift.shiftDate === day.dateKey).sort((a, b) => a.startTime.localeCompare(b.startTime));
                return (
                  <div key={`${row.id}-${day.dateKey}`} className={cn("min-h-28 border-r border-slate-200/60 px-2 py-2", dayTints[index % dayTints.length].cell)}>
                    {dayShifts.length ? (
                      <div className="space-y-1.5">
                        {dayShifts.map((shift) => {
                          const colour = getRosterCoverageColour(shift);
                          return (
                            <button
                              key={`${row.id}-${shift.id}`}
                              type="button"
                              onClick={() => onOpenShift(shift)}
                              className={cn("w-full rounded-md border-l-4 px-2.5 py-2 text-left text-xs shadow-sm transition hover:shadow-md focus:outline focus:outline-2 focus:outline-teal-700", colour.border, colour.softBg)}
                              title={`${shift.startTime}-${shift.endTime} ${shift.participantName} - ${getShiftStaffLabel(shift)}`}
                            >
                              <span className={cn("flex items-center gap-1.5 font-bold", colour.text)}>
                                <span className={cn("h-2 w-2 shrink-0 rounded-full", colour.dot)} aria-hidden="true" />
                                {shift.startTime}-{shift.endTime}
                              </span>
                              <span className="mt-1 block truncate font-semibold text-slate-800">{shift.participantName}</span>
                              <span className="mt-0.5 block truncate text-slate-600">{shift.supportType}</span>
                              <span className="mt-0.5 block text-slate-600">{formatHours(getShiftDurationHours(shift.startTime, shift.endTime))}</span>
                              <span className="mt-1 inline-flex"><RosterStatusBadge status={shift.status} /></span>
                            </button>
                          );
                        })}
                      </div>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => onCreateShift({ shiftDate: day.dateKey, workerId: row.id === "unassigned" ? undefined : row.id })}
                      className="mt-1.5 w-full rounded-md border border-dashed border-slate-300 bg-white/80 px-2 py-2 text-left text-xs font-bold text-slate-500 transition hover:border-teal-400 hover:bg-teal-50 hover:text-teal-900 focus:outline focus:outline-2 focus:outline-teal-700"
                    >
                      + Add shift
                    </button>
                  </div>
                );
              })}

              <div className="grid place-items-center border-r border-sky-100 bg-sky-50 px-2 py-3 text-lg font-bold tabular-nums text-sky-900">{rowActiveShifts}</div>
              <div className="grid place-items-center border-r border-violet-100 bg-violet-50 px-2 py-3 text-lg font-bold tabular-nums text-violet-900">{formatHours(rowHours)}</div>
              <div className={cn("grid place-items-center px-2 py-3 text-lg font-bold tabular-nums", rowVacantShifts ? "bg-rose-100 text-rose-900" : "bg-rose-50 text-slate-600")}>{rowVacantShifts}</div>
            </div>
          );
        }) : null}

        {rows.length ? (
          <div className={cn("grid border-t border-slate-300 bg-slate-100", dayColumns)}>
            <div className="sticky left-0 z-10 border-r border-teal-200 bg-teal-100 px-3 py-3">
              <p className="text-sm font-bold text-ink">Total hours</p>
              <p className="mt-1 text-xs font-medium text-slate-600">{span === "fortnight" ? "Fortnight roster total" : "Weekly roster total"}</p>
            </div>
            {dayTotals.map((day, index) => (
              <div key={`total-${day.dateKey}`} className={cn("grid place-items-center border-r border-slate-200 px-2 py-3 text-sm font-bold text-slate-800", dayTints[index % dayTints.length].heading)}>
                {formatHours(day.hours)}
              </div>
            ))}
            <div className="grid place-items-center border-r border-sky-200 bg-sky-100 px-2 py-3 text-sm font-bold tabular-nums text-sky-950">{shifts.length}</div>
            <div className="grid place-items-center border-r border-violet-200 bg-violet-100 px-2 py-3 text-lg font-bold tabular-nums text-violet-950">{formatHours(periodHours)}</div>
            <div className={cn("grid place-items-center px-2 py-3 text-sm font-bold tabular-nums", periodVacancies ? "bg-rose-200 text-rose-950" : "bg-rose-100 text-slate-600")}>{periodVacancies}</div>
          </div>
        ) : (
          <div className="grid min-h-40 place-items-center text-center">
            <div>
              <h2 className="text-xl font-semibold text-ink">No roster shifts this week</h2>
              <p className="mt-2 text-sm text-slate-600">Add roster shifts to build the weekly calendar.</p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function getRosterRows(shifts: RosterShift[], workers: Array<{ id: string; name: string }>) {
  const rows = new Map<string, RosterRow>();

  rows.set("unassigned", { id: "unassigned", name: "Unassigned / vacant", shifts: [] });

  workers.forEach((worker) => {
    if (worker.id) rows.set(worker.id, { id: worker.id, name: worker.name, shifts: [] });
  });

  shifts.forEach((shift) => {
    const workers = getShiftAssignedWorkers(shift).filter((worker) => worker.id && worker.name && worker.name !== "Unassigned" && worker.name !== "Vacant");
    if (!workers.length) {
      const existing = rows.get("unassigned") || { id: "unassigned", name: "Unassigned / vacant", shifts: [] };
      existing.shifts.push(shift);
      rows.set(existing.id, existing);
      return;
    }

    workers.forEach((worker) => {
      const existing = rows.get(worker.id) || { id: worker.id, name: worker.name, shifts: [] };
      existing.shifts.push(shift);
      rows.set(worker.id, existing);
    });
  });

  return Array.from(rows.values()).sort((a, b) => {
    if (a.id === "unassigned") return -1;
    if (b.id === "unassigned") return 1;
    return a.name.localeCompare(b.name);
  });
}

function needsCoverage(shift: RosterShift) {
  const { label } = getRosterCoverageColour(shift);
  return label === "Vacant / cancelled" || label === "Unassigned";
}

function getShiftHours(shifts: RosterShift[]) {
  return Math.round(shifts
    .filter((shift) => shift.status !== "Cancelled" && shift.status !== "No Show")
    .reduce((total, shift) => total + getShiftDurationHours(shift.startTime, shift.endTime), 0) * 100) / 100;
}

function formatHours(hours: number) {
  return `${hours.toFixed(hours % 1 === 0 ? 0 : 1)}h`;
}
