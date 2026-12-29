import { Clock3 } from "lucide-react";
import { timelineTime, type PayrollTimelineDay } from "@/lib/roster-payroll-timeline";

const bands = [
  { label: "Night", from: 0, to: 360, colour: "bg-slate-200" },
  { label: "Morning", from: 360, to: 720, colour: "bg-sky-100" },
  { label: "Afternoon", from: 720, to: 1080, colour: "bg-amber-100" },
  { label: "Night", from: 1080, to: 1440, colour: "bg-slate-200" }
];
const axes = ["00:00", "06:00", "12:00", "18:00", "24:00"];
const dateFormat = new Intl.DateTimeFormat("en-AU", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });

export function PayrollTimeline({ days }: { days: PayrollTimelineDay[] }) {
  return (
    <section aria-labelledby="payroll-timeline-title" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="payroll-timeline-title" className="flex items-center gap-2 text-sm font-semibold text-ink">
          <Clock3 size={16} aria-hidden="true" />24-hour timeline
        </h3>
        <p className="text-xs text-slate-600">Sydney time · Clock bands, not pay rates</p>
      </div>
      <div className="grid grid-cols-4 overflow-hidden rounded-md text-center text-xs text-slate-800">
        {bands.map(({ label, from, colour }) => <span key={from} className={colour + " px-0.5 py-1"}>{label}</span>)}
      </div>
      <div aria-hidden="true" className="flex justify-between text-xs tabular-nums text-slate-600">
        {axes.map((label) => <span key={label}>{label}</span>)}
      </div>
      <ul className="max-h-[30rem] divide-y divide-slate-200 overflow-y-auto">
        {days.map((day) => (
          <li key={day.date} className="space-y-1.5 py-2">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
              <time dateTime={day.date} className="font-semibold text-ink">{dateFormat.format(new Date(day.date + "T00:00:00Z"))}</time>
              {day.weekend ? <span className="rounded-sm bg-sky-100 px-1.5 text-sky-900">{day.weekend}</span> : null}
              {day.publicHoliday ? <span className="rounded-sm bg-amber-100 px-1.5 text-amber-950">NSW public holiday</span> : null}
              {day.publicHoliday === null ? <span className="text-slate-600">Holiday calendar unavailable</span> : null}
              {day.clockChange ? <span className="text-slate-600">Daylight saving change</span> : null}
            </div>
            <div className="relative grid h-3 grid-cols-4 overflow-hidden rounded-sm" aria-hidden="true">
              {bands.map(({ from, colour }) => <span key={from} className={colour + " border-r border-white last:border-0"} />)}
              {day.segments.map((segment) => <span key={segment.id}
                className={"absolute inset-y-0 min-w-px rounded-sm " + (segment.held ? "border border-dashed border-amber-950 bg-amber-500" : "bg-teal-700")}
                style={{ left: segment.from / 14.4 + "%", width: (segment.to - segment.from) / 14.4 + "%" }} />)}
            </div>
            {day.segments.length ? (
              <ul className="flex flex-wrap gap-x-3 gap-y-1 text-xs tabular-nums text-slate-700">
                {day.segments.map((segment) => <li key={segment.id}>
                  {timelineTime(segment.from)} to {timelineTime(segment.to)}{day.clockChange ? ` (${segment.actualMinutes} min elapsed)` : ""}
                  {segment.held ? " · Held" : ""}
                </li>)}
              </ul>
            ) : <p className="text-xs text-slate-500">No verified clock times</p>}
          </li>
        ))}
      </ul>
      <p className="text-xs text-slate-600">NSW statewide holidays only. Confirm the work location and any local holidays before approving pay.</p>
    </section>
  );
}
