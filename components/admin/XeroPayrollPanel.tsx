"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Link2, Send, Unlink } from "lucide-react";
import { Card } from "@/components/ui";
import { PayrollTimeline } from "@/components/admin/PayrollTimeline";
import type { PayrollTimelineDay } from "@/lib/roster-payroll-timeline";
import { getStoredAccessToken } from "@/lib/supabase-rest";
import type { PayBucket } from "@/lib/xero-reviewed-payroll";

type Status = { configured: boolean; organisation?: string | null };
type Option = { id: string; name: string };
type Options = {
  workers: Option[]; employees: Option[]; rates: Array<Option & { category: "ordinary" | "overtime" }>;
  exports: Array<{ id: string; employee_id: string; draft_id: string | null; period_start: string; period_end: string }>;
};
type Shifts = { rows: Array<{ id: string; date: string; minutes: number; started: number; ended: number }>;
  held: Array<{ id: string; date: string; reason: string }>; timeline: PayrollTimelineDay[] };
type Preview = { fingerprint: string; lines: Array<{ date: string; earningsRateID: string; payItem: string; minutes: number }>;
  paidMinutes: number; unpaidMinutes: number };
const empty = { worker: "", employee: "", start: "", end: "" };
const emptyMapping = { ordinary: "", penalty: "", overtime: "" };
const buckets = [["ordinary", "Ordinary hours"], ["penalty", "Penalty hours"], ["overtime", "Overtime"]] as const;
const minuteFields = [...buckets, ["unpaid", "Unpaid break"]] as const;
type Minutes = Partial<Record<typeof minuteFields[number][0], string>>;
const time = new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Sydney", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const button = "inline-flex items-center gap-2 rounded-md border border-slate-300 px-3 py-2 text-sm font-semibold disabled:opacity-50";

async function request<T>(body?: Record<string, unknown>): Promise<T> {
  const response = await fetch("/api/xero/payroll", {
    method: body ? "POST" : "GET", cache: "no-store",
    headers: { Authorization: `Bearer ${getStoredAccessToken()}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Xero Payroll could not be loaded.");
  return result as T;
}

export function XeroPayrollPanel({ screen = "connection" }: { screen?: "connection" | "timesheets" }) {
  const showTimesheets = screen === "timesheets";
  const [status, setStatus] = useState<Status>();
  const [options, setOptions] = useState<Options>();
  const [choice, setChoice] = useState(empty);
  const [shifts, setShifts] = useState<Shifts>();
  const [mapping, setMapping] = useState(emptyMapping);
  const [minutes, setMinutes] = useState<Record<string, Minutes>>({});
  const [reviewed, setReviewed] = useState(false);
  const [preview, setPreview] = useState<Preview>();
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [disconnecting, setDisconnecting] = useState(false);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    setMessage("");
    try { await action(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "The Xero request failed."); }
    finally { setBusy(false); }
  }

  useEffect(() => {
    const url = new URL(window.location.href);
    const returned = showTimesheets ? null : url.searchParams.get("xero");
    if (returned) {
      url.searchParams.delete("xero");
      window.history.replaceState(window.history.state, "", url);
    }
    void run(async () => {
      try {
        if (returned === "returned") await request({ action: "connect" });
        if (returned === "cancelled") setMessage("Xero connection was cancelled or expired.");
      } finally {
        const current = await request<Status>();
        setStatus(current);
        if (showTimesheets && current.organisation) setOptions(await request<Options>({ action: "options" }));
      }
    });
  }, [showTimesheets]);

  function select(key: keyof typeof empty, value: string) {
    setChoice((current) => ({ ...current, [key]: value }));
    clearReview();
  }

  function clearPreview() {
    setPreview(undefined);
    setConfirmed(false);
  }

  function clearReview() {
    setShifts(undefined);
    setMapping(emptyMapping);
    setMinutes({});
    setReviewed(false);
    clearPreview();
  }

  function editReview() {
    setReviewed(false);
    clearPreview();
  }

  function reviewedPeriod() {
    return {
      ...choice, mapping, reviewed,
      allocations: shifts?.rows.map(({ id }) => ({
        id, ...Object.fromEntries(minuteFields.map(([field]) => [field, Number(minutes[id]?.[field] || "0")]))
      }))
    };
  }

  function connect() {
    return run(async () => {
      const result = await request<{ url: string }>({ action: "begin" });
      window.location.assign(result.url);
    });
  }

  function disconnect() {
    return run(async () => {
      await request({ action: "disconnect" });
      setOptions(undefined);
      setChoice(empty);
      clearReview();
      setDisconnecting(false);
      setStatus({ configured: true, organisation: null });
    });
  }

  function send() {
    if (!preview) return;
    return run(async () => {
      const fingerprint = preview.fingerprint;
      setPreview(undefined);
      setConfirmed(false);
      const result = await request<{ draftId: string; linesVerified: boolean }>({ action: "send", ...reviewedPeriod(), fingerprint, confirmed });
      clearReview();
      setMessage(result.linesVerified ? "Draft sent. Xero confirmed the earnings lines."
        : "Draft saved, but the earnings lines could not be confirmed. Check the draft in Xero before doing anything else.");
      try { setOptions(await request<Options>({ action: "options" })); }
      catch { setError("The draft was sent. Refresh to reload the export history."); }
    });
  }

  return (
    <Card className="md:col-span-2">
      <h2 className="text-lg font-bold text-ink">{showTimesheets ? "Xero Payroll export" : "Xero Payroll"}</h2>
      {status?.organisation ? (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <p className="font-semibold text-ink">{status.organisation}</p>
          {showTimesheets ? (
            <button type="button" className={button} disabled={busy} onClick={() => run(async () => {
              clearReview();
              setOptions(await request<Options>({ action: "options" }));
            })}>Refresh payroll data</button>
          ) : (
            <>
              <button type="button" className={button} disabled={busy} onClick={connect}><Link2 size={16} aria-hidden="true" />Reconnect</button>
              {disconnecting ? (
                <>
                  <button type="button" className={button} disabled={busy} onClick={disconnect}>Confirm disconnect</button>
                  <button type="button" className={button} disabled={busy} onClick={() => setDisconnecting(false)}>Cancel</button>
                </>
              ) : <button type="button" className={button} disabled={busy} onClick={() => setDisconnecting(true)}><Unlink size={16} aria-hidden="true" />Disconnect</button>}
              <Link href="/admin/scheduling/timesheets" className={button}>Open timesheets</Link>
            </>
          )}
        </div>
      ) : status?.configured ? (
        showTimesheets ? (
          <Link href="/admin/settings?section=integrations" className={button + " mt-3"}><Link2 size={16} aria-hidden="true" />Set up Xero in Settings</Link>
        ) : (
          <button type="button" className={button + " mt-3"} disabled={busy} onClick={connect}><Link2 size={16} aria-hidden="true" />Connect Xero</button>
        )
      ) : status ? <p className="mt-2 text-sm text-slate-600">Xero connection is unavailable.</p> : null}

      {showTimesheets && options ? (
        <form className="mt-4 space-y-4" onSubmit={(event) => {
          event.preventDefault();
          clearReview();
          void run(async () => setShifts(await request<Shifts>({ action: "shifts", ...choice })));
        }}>
          <fieldset className="grid gap-3 sm:grid-cols-2" disabled={busy}>
            {([
              ["worker", "EmpowerNotes staff member", options.workers],
              ["employee", "Xero employee", options.employees]
            ] as const).map(([key, label, items]) => (
              <label className="min-w-0 text-sm font-semibold" key={key}>{label}
                <select required className="mt-1 block w-full rounded-md border border-slate-300 p-2" value={choice[key]} onChange={(event) => select(key, event.target.value)}>
                  <option value="">Select</option>
                  {items.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                </select>
              </label>
            ))}
            {([["start", "Pay period start"], ["end", "Pay period end"]] as const).map(([key, label]) => (
              <label className="text-sm font-semibold" key={key}>{label}
                <input required type="date" min={key === "end" ? choice.start || undefined : undefined}
                  className="mt-1 block w-full rounded-md border border-slate-300 p-2"
                  value={choice[key]} onChange={(event) => select(key, event.target.value)} />
              </label>
            ))}
          </fieldset>
          <button type="submit" className={button} disabled={busy}>Review approved hours</button>
        </form>
      ) : null}
      {showTimesheets && options && shifts ? (
        <div className="mt-4 space-y-4 border-t border-slate-200 pt-4">
          {shifts.timeline?.length ? <PayrollTimeline days={shifts.timeline} /> : null}
          {shifts.held.length ? (
            <section className="space-y-2">
              <h3 className="text-sm font-semibold text-amber-900">Held for the accountant</h3>
              <ul className="space-y-1 text-sm text-amber-900">{shifts.held.map(({ id, date, reason }) => <li key={id}>{date || "Undated"}: {reason}</li>)}</ul>
              <p className="text-sm text-slate-600">No draft will be sent for this period. Use Export for payroll.</p>
            </section>
          ) : !shifts.rows.length ? <p className="text-sm text-slate-600">No approved hours in this period.</p> : (
            <form className="space-y-4" onSubmit={(event) => {
              event.preventDefault();
              clearPreview();
              void run(async () => setPreview(await request<Preview>({ action: "preview", ...reviewedPeriod() })));
            }}>
              <fieldset className="grid gap-3 sm:grid-cols-3" disabled={busy}>
                <legend className="mb-2 text-sm font-semibold">Reviewed SCHADS pay items</legend>
                {buckets.map(([bucket, label]) => (
                  <label key={bucket} className="min-w-0 text-sm font-semibold">{label} pay item
                    <select className="mt-1 block w-full rounded-md border border-slate-300 p-2" value={mapping[bucket]} onChange={(event) => {
                      setMapping((current) => ({ ...current, [bucket as PayBucket]: event.target.value }));
                      editReview();
                    }}>
                      <option value="">Not used</option>
                      {options.rates.filter((item) => item.category === (bucket === "overtime" ? "overtime" : "ordinary"))
                        .map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                    </select>
                  </label>
                ))}
              </fieldset>
              <div className="space-y-2">
                {shifts.rows.map((row) => (
                  <fieldset key={row.id} disabled={busy} className="grid grid-cols-2 gap-2 border-t border-slate-200 pt-2 sm:grid-cols-4">
                    <legend className="text-sm font-semibold">{row.date} · {time.format(row.started)} to {time.format(row.ended)} Sydney · {row.minutes} clock min</legend>
                    {minuteFields.map(([field, label]) => (
                      <label key={field} className="min-w-0 text-sm">{label} (min)
                        <input type="number" min={0} max={row.minutes} step={1} placeholder="0" value={minutes[row.id]?.[field] || ""}
                          className="mt-1 block w-full rounded-md border border-slate-300 p-2"
                          onChange={(event) => {
                            setMinutes((current) => ({ ...current, [row.id]: { ...current[row.id], [field]: event.target.value } }));
                            editReview();
                          }} />
                      </label>
                    ))}
                  </fieldset>
                ))}
              </div>
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-1" checked={reviewed} disabled={busy} onChange={(event) => {
                  setReviewed(event.target.checked);
                  clearPreview();
                }} />
                I checked the worker, award or agreement, pay items, breaks and applicable entitlements. No exceptions remain for the accountant.
              </label>
              <button type="submit" className={button} disabled={busy || !reviewed}>Preview earnings lines</button>
            </form>
          )}
          {preview ? (
            <div className="space-y-2 border-t border-slate-200 pt-3">
              <p className="text-sm font-semibold">{preview.lines.length} earnings lines · {preview.paidMinutes} paid min · {preview.unpaidMinutes} unpaid min</p>
              <ul className="max-h-48 overflow-auto text-sm">{preview.lines.map((line) => (
                <li key={line.date + line.earningsRateID} className="flex flex-wrap justify-between gap-2 border-b border-slate-100 py-1">
                  <span>{line.date} · {line.payItem}</span><span>{line.minutes} min</span>
                </li>
              ))}</ul>
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-1" checked={confirmed} disabled={busy} onChange={(event) => setConfirmed(event.target.checked)} />
                Send these lines as a draft to Demo Company (AU).
              </label>
              <button type="button" className={button} disabled={busy || !confirmed || !preview.lines.length} onClick={send}><Send size={16} aria-hidden="true" />Send draft to Xero</button>
            </div>
          ) : null}
        </div>
      ) : null}
      {showTimesheets && options ? (
            <section className="space-y-1 border-t border-slate-200 pt-3">
              <h3 className="text-sm font-semibold">Recent exports</h3>
              {!options.exports.length ? <p className="text-sm text-slate-600">No exports yet.</p> : null}
              {options.exports.map((item) => (
                <p className="text-sm text-slate-600" key={item.id}>
                  {options.employees.find((employee) => employee.id === item.employee_id)?.name || "Xero employee"} · {item.period_start} to {item.period_end} · {item.draft_id ? "Draft sent" : "Check Xero before retrying"}
                </p>
              ))}
            </section>
      ) : null}
      {busy ? <p role="status" className="mt-3 text-sm text-slate-600">Working…</p> : null}
      {message ? <p role="status" className="mt-3 text-sm text-teal-800">{message}</p> : null}
      {error ? <p role="alert" className="mt-3 text-sm text-red-700">{error}</p> : null}
    </Card>
  );
}
