import { parsePayrollPeriod, payrollCalendarDay, payrollDay, payrollLocalDate, payrollTimezone } from "@/lib/roster-payroll-export";

const minuteMs = 60_000;
const hourMs = 60 * minuteMs;
const dayMs = 24 * hourMs;
const formatter = new Intl.DateTimeFormat("en-AU", { timeZone: payrollTimezone, timeZoneName: "longOffset" });
export type TimelineClock = { id: string; start: number; end: number; held: boolean };

function offset(ms: number) {
  const zone = formatter.formatToParts(ms).find((part) => part.type === "timeZoneName")?.value;
  const parts = zone?.match(/^GMT([+-])(\d{2}):(\d{2})$/);
  return parts ? (Number(parts[2]) * 60 + Number(parts[3])) * minuteMs * (parts[1] === "-" ? -1 : 1) : 0;
}

function firstMatch(lo: number, hi: number, matches: (value: number) => boolean) {
  while (hi > lo + 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (matches(mid)) hi = mid;
    else lo = mid;
  }
  return hi;
}

export function buildPayrollTimeline(period: { start: string; end: string }, clocks: TimelineClock[]) {
  if (!parsePayrollPeriod(period.start, period.end)) return [];
  const days = [];
  let start: number | undefined;
  for (let day = payrollDay(period.start); day <= payrollDay(period.end); day += dayMs) {
    const date = new Date(day).toISOString().slice(0, 10);
    start ??= firstMatch(day - dayMs, day + dayMs, (ms) => payrollLocalDate(ms) >= date);
    const end = firstMatch(start, start + 26 * hourMs, (ms) => payrollLocalDate(ms) > date);
    const dstBoundary = end - start === dayMs ? null : firstMatch(start, end - 1, (ms) => offset(ms) !== offset(start!));
    const pieces = dstBoundary === null ? [[start, end]] : [[start, dstBoundary], [dstBoundary, end]];
    const segments = clocks.flatMap((clock) => {
      if (!Number.isFinite(clock.start) || !Number.isFinite(clock.end) || clock.end <= clock.start) return [];
      return pieces.flatMap(([from, to]) => {
        const begin = Math.max(from, clock.start), finish = Math.min(to, clock.end);
        if (finish <= begin) return [];
        const localOffset = offset(begin);
        const localMinute = (ms: number) => Math.max(0, Math.min(1440, (ms + localOffset - day) / minuteMs));
        return [{
          id: clock.id + ":" + begin, from: localMinute(begin), to: localMinute(finish),
          actualMinutes: Math.round((finish - begin) / minuteMs), held: clock.held
        }];
      });
    }).sort((a, b) => a.from - b.from || a.to - b.to || a.id.localeCompare(b.id));
    days.push({ date, ...payrollCalendarDay(date), clockChange: dstBoundary !== null, segments });
    start = end;
  }
  return days;
}

export type PayrollTimelineDay = ReturnType<typeof buildPayrollTimeline>[number];

export function timelineTime(minutes: number) {
  const whole = Math.floor(minutes);
  return String(Math.floor(whole / 60)).padStart(2, "0") + ":" + String(whole % 60).padStart(2, "0");
}
