const dayMs = 86_400_000;
const hourMs = 3_600_000;
export const payrollTimezone = "Australia/Sydney";
export const payrollPilotOrgId = "89548377-5894-4b5f-95d2-2b2236bc1613";
export const payrollPilotDatabase = "https://zszaxthnldhxcrutredp.supabase.co";

export function rosterPayrollExportEnabled(env: NodeJS.ProcessEnv = process.env) {
  return env.VERCEL_ENV === "preview" && env.VERCEL_GIT_COMMIT_REF === "staging/roster" &&
    env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/$/, "") === payrollPilotDatabase &&
    Boolean(env.SUPABASE_SERVICE_ROLE_KEY?.trim());
}

const dayFormat = new Intl.DateTimeFormat("en-AU", {
  timeZone: payrollTimezone, year: "numeric", month: "2-digit", day: "2-digit"
});
const timeFormat = new Intl.DateTimeFormat("en-AU", {
  timeZone: payrollTimezone, hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23"
});

export function payrollLocalDate(ms: number) {
  const parts = dayFormat.formatToParts(ms);
  return ["year", "month", "day"].map((part) => parts.find((entry) => entry.type === part)?.value).join("-");
}

function utcDay(ms: number) { return new Date(ms).toISOString().slice(0, 10); }

export function payrollDay(value: string) {
  const ms = /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(value + "T00:00:00Z") : NaN;
  return Number.isFinite(ms) && utcDay(ms) === value ? ms : NaN;
}

export function defaultPayrollPeriod(now = Date.now()) {
  const end = payrollLocalDate(now);
  return { start: utcDay(payrollDay(end) - 6 * dayMs), end };
}

export function parsePayrollPeriod(start: string, end: string) {
  const first = payrollDay(start), last = payrollDay(end);
  if (!Number.isFinite(first) || !Number.isFinite(last) || last < first || last - first >= 31 * dayMs) return null;
  return { start, end, queryFrom: new Date(first - 2 * dayMs).toISOString(), queryUntil: new Date(last + 2 * dayMs).toISOString() };
}

// Statewide NSW holidays only for the published pilot calendar. Local holidays and other years require review.
const nswHolidays = new Set([
  "2026-01-01", "2026-01-26", "2026-04-03", "2026-04-04", "2026-04-05", "2026-04-06",
  "2026-04-25", "2026-04-27", "2026-06-08", "2026-10-05", "2026-12-25", "2026-12-26", "2026-12-28",
  "2027-01-01", "2027-01-26", "2027-03-26", "2027-03-27", "2027-03-28", "2027-03-29",
  "2027-04-25", "2027-04-26", "2027-06-14", "2027-10-04", "2027-12-25", "2027-12-26", "2027-12-27", "2027-12-28"
]);

export function payrollCalendarDay(date: string) {
  const weekday = new Date(payrollDay(date)).getUTCDay();
  return {
    weekend: weekday === 6 ? "Saturday" as const : weekday === 0 ? "Sunday" as const : null,
    publicHoliday: /^202[67]-/.test(date) ? nswHolidays.has(date) : null
  };
}

export type PayrollShift = {
  id: string;
  source_roster_shift_id: string | null;
  start_time: string;
  actual_start_time: string | null;
  actual_end_time: string | null;
  shift_signed_off_by: string | null;
  shift_approved_at: string | null;
  shift_signoff_status: string | null;
  timezone: string | null;
  support_type: string | null;
};
export type PayrollAssignment = {
  staff_user_id: string | null;
  staff_invite_id: string | null;
  support_shifts: PayrollShift;
};
export type PayrollStaff = { name: string | null; employment_type?: string | null };

type PayrollRow = {
  workerId: string;
  worker: string;
  shiftId: string;
  date: string;
  start: number;
  end: number;
  clockComplete: boolean;
  hoursMs: number | null;
  flags: Set<string>;
};

function localStamp(ms: number) { return Number.isFinite(ms) ? `${payrollLocalDate(ms)} ${timeFormat.format(ms)}` : ""; }

function cell(value: string) {
  const singleLine = value.replace(/[\t\r\n]+/g, " ");
  const safe = /^[\s\u0000]*[=+\-@\uFF1D\uFF0B\uFF0D\uFF20]/u.test(singleLine)
    ? "'" + singleLine : singleLine;
  return '"' + safe.replace(/"/g, '""') + '"';
}

export function buildPayrollCsv(period: { start: string; end: string }, assignments: PayrollAssignment[],
  users: ReadonlyMap<string, PayrollStaff>, invites: ReadonlyMap<string, PayrollStaff>) {
  const workers = new Map<string, PayrollRow[]>();
  const seen = new Set<string>();
  const ordered = [...assignments].sort((a, b) => Number(Boolean(b.staff_invite_id)) - Number(Boolean(a.staff_invite_id)));
  for (const assignment of ordered) {
    const shift = assignment.support_shifts;
    if (shift.source_roster_shift_id && shift.source_roster_shift_id !== shift.id) continue;
    const user = assignment.staff_user_id;
    const invite = assignment.staff_invite_id;
    const workerId = user || invite;
    if (!workerId) continue;
    const key = `${workerId}:${shift.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const staff = (invite ? invites.get(invite) : undefined) || (user ? users.get(user) : undefined);
    const start = Date.parse(shift.actual_start_time || ""), end = Date.parse(shift.actual_end_time || "");
    const clockComplete = Number.isFinite(start) && Number.isFinite(end) && end > start;
    const dayStart = Number.isFinite(start) ? start : Date.parse(shift.start_time);
    if (!Number.isFinite(dayStart)) continue;
    const date = payrollLocalDate(dayStart);
    const approved = shift.shift_signoff_status === "approved" && Number.isFinite(Date.parse(shift.shift_approved_at || ""));
    const verifiedWorker = Boolean(user && shift.shift_signed_off_by === user);
    const timezoneKnown = shift.timezone === payrollTimezone;
    const flags = new Set<string>(["Confirm award coverage, classification and agreed hours"]);
    if (!approved) flags.add("Manager approval pending");
    if (!clockComplete) flags.add("Clock times missing or invalid");
    if (!verifiedWorker) flags.add("Worker clock not individually verified");
    if (!timezoneKnown) flags.add("Work timezone unverified; Sydney display only");
    if (!staff?.name) flags.add("Staff record missing");
    if (!staff?.employment_type || !["permanent", "part_time", "casual"].includes(staff.employment_type)) flags.add("Employment type unverified");
    const lastDate = clockComplete ? payrollLocalDate(end - 1) : date;
    if (clockComplete) {
      const duration = end - start;
      if (lastDate !== date) flags.add("Overnight shift: review time bands or sleepover");
      if (duration > 5 * hourMs) flags.add("Confirm meal break; unpaid break data unavailable");
      if (duration > 10 * hourMs) flags.add("Long shift: review possible overtime");
      if (duration < 3 * hourMs) flags.add("Short shift: check whether a minimum payment applies");
      if (lastDate > period.end || date < period.start) flags.add("Crosses pay-period boundary; allocate hours manually");
    }
    if (/\bsleep[ -]?over\b/i.test(shift.support_type || "")) flags.add("Sleepover: review allowance and active work");
    if (timezoneKnown) {
      const days = [];
      for (let day = payrollDay(date); day <= payrollDay(lastDate) && days.length <= 31; day += dayMs) days.push(utcDay(day));
      const calendar = days.map(payrollCalendarDay);
      if (calendar.some((value) => value.weekend)) flags.add("Weekend: review penalty rates");
      if (calendar.some((value) => value.publicHoliday === true)) flags.add("NSW public holiday calendar match: confirm work location and penalties");
      if (calendar.some((value) => value.publicHoliday === null)) flags.add("Public holiday calendar unavailable for this date");
    }
    const list = workers.get(workerId) || [];
    list.push({
      workerId, worker: staff?.name || "Unknown worker", shiftId: shift.id, date, start, end, clockComplete,
      hoursMs: approved && verifiedWorker && clockComplete && timezoneKnown && date >= period.start && lastDate <= period.end
        ? end - start : null,
      flags
    });
    workers.set(workerId, list);
  }

  const csv = [[
    "Record type", "Pay period start", "Pay period end", "Worker", "Worker reference", "Roster shift reference",
    "Work date (Australia/Sydney)", "Verified clock start (Australia/Sydney)", "Verified clock end (Australia/Sydney)",
    "Approved gross clock hours", "SCHADS and data checks"
  ]];
  let shiftCount = 0, reviewCount = 0;
  const hours = (ms: number) => (ms / hourMs).toFixed(4);
  const sorted = Array.from(workers.entries()).sort(([a, ar], [b, br]) => ar[0].worker.localeCompare(br[0].worker) || a.localeCompare(b));
  for (const [workerId, rows] of sorted) {
    rows.sort((a, b) => a.date.localeCompare(b.date) || (a.start || 0) - (b.start || 0) || a.shiftId.localeCompare(b.shiftId));
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      for (let j = i + 1; j < rows.length; j++) {
        const other = rows[j];
        if (other.date === row.date) {
          row.flags.add("Multiple work periods: review broken shift or travel");
          other.flags.add("Multiple work periods: review broken shift or travel");
        }
        if (!row.clockComplete || !other.clockComplete) continue;
        if (other.start < row.end && row.start < other.end) {
          row.flags.add("Overlapping clocks: reconcile before payroll");
          other.flags.add("Overlapping clocks: reconcile before payroll");
          row.hoursMs = other.hoursMs = null;
        } else if (other.date !== row.date && other.start >= row.end && other.start - row.end < 10 * hourMs) {
          row.flags.add("Short rest between work periods: review");
          other.flags.add("Short rest between work periods: review");
        }
      }
    }
    const inPeriod = rows.filter((row) => row.date <= period.end &&
      (row.clockComplete ? payrollLocalDate(row.end - 1) : row.date) >= period.start);
    if (!inPeriod.length) continue;
    const quantified = inPeriod.filter((row) => row.hoursMs !== null);
    const unquantified = inPeriod.length - quantified.length;
    const total = quantified.reduce((sum, row) => sum + (row.hoursMs ?? 0), 0);
    csv.push(["Period total", period.start, period.end, inPeriod[0].worker, workerId, "", "", "", "",
      quantified.length ? hours(total) : "", [
        `${quantified.length} shift(s) in total; ${unquantified} require reconciliation before adding hours`,
        "Gross clock hours before unpaid breaks; not payable hours",
        "Confirm classifications, applicable award/agreement, overtime across the full work cycle and local public holidays"
      ].join("; ")]);
    const daily = new Map<string, number>();
    for (const row of quantified) {
      if (payrollLocalDate(row.end - 1) === row.date) daily.set(row.date, (daily.get(row.date) ?? 0) + (row.hoursMs ?? 0));
    }
    for (const [date, totalMs] of daily) {
      csv.push(["Day subtotal", period.start, period.end, inPeriod[0].worker, workerId, "", date, "", "", hours(totalMs),
        "Same-day shifts only; do not add subtotals to shift rows"]);
    }
    for (const row of inPeriod) {
      shiftCount++;
      if (row.hoursMs === null) reviewCount++;
      const canShowClock = !row.flags.has("Worker clock not individually verified");
      csv.push([row.hoursMs === null ? "Review" : "Approved shift", period.start, period.end, row.worker, workerId, row.shiftId,
        row.date, canShowClock ? localStamp(row.start) : "", canShowClock ? localStamp(row.end) : "",
        row.hoursMs === null ? "" : hours(row.hoursMs), Array.from(row.flags).join("; ")]);
    }
  }
  return { csv: "\uFEFF" + csv.map((row) => row.map(cell).join(",")).join("\r\n") + "\r\n", shiftCount, reviewCount };
}
