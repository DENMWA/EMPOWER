"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Link2, Send, Unlink } from "lucide-react";
import { Card } from "@/components/ui";
import { getStoredAccessToken } from "@/lib/supabase-rest";

type Status = { configured: boolean; organisation?: string | null };
type Option = { id: string; name: string };
type Options = {
  workers: Option[]; employees: Option[]; rates: Option[];
  exports: Array<{ id: string; employee_id: string; draft_id: string | null; period_start: string; period_end: string }>;
};
type Preview = { fingerprint: string; rows: Array<{ id: string; date: string; hours: number }>; blocked: number };
const empty = { worker: "", employee: "", rate: "", start: "", end: "" };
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
    setPreview(undefined);
    setConfirmed(false);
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
      setPreview(undefined);
      setConfirmed(false);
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
      await request({ action: "send", ...choice, fingerprint, confirmed });
      setMessage("Draft timesheet sent. Review it in Xero Payroll.");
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
              setPreview(undefined);
              setConfirmed(false);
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
              <Link href="/admin/scheduling?view=timesheets" className={button}>Open timesheets</Link>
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
          setPreview(undefined);
          setConfirmed(false);
          void run(async () => setPreview(await request<Preview>({ action: "preview", ...choice })));
        }}>
          <fieldset className="grid gap-3 sm:grid-cols-2" disabled={busy}>
            {([
              ["worker", "EmpowerNotes staff member", options.workers],
              ["employee", "Xero employee", options.employees],
              ["rate", "Xero earnings rate for these hours", options.rates]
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
          {preview ? (
            <div className="space-y-2 border-t border-slate-200 pt-3">
              <p className="text-sm font-semibold">{preview.rows.length} approved shifts · {preview.rows.reduce((sum, row) => sum + row.hours, 0).toFixed(2)} hours</p>
              {preview.rows.length ? <ul className="max-h-48 overflow-auto text-sm">{preview.rows.map((row) => (
                <li key={row.id} className="flex justify-between border-b border-slate-100 py-1"><span>{row.date}</span><span>{row.hours.toFixed(2)} h</span></li>
              ))}</ul> : null}
              {preview.blocked ? <p className="text-sm text-amber-800">{preview.blocked} shifts need manual payroll review. Check shared shifts, overnight hours, overlaps and incomplete clock records.</p> : null}
              {preview.rows.length && !preview.blocked ? (
                <label className="flex items-start gap-2 text-sm">
                  <input type="checkbox" className="mt-1" checked={confirmed} disabled={busy} onChange={(event) => setConfirmed(event.target.checked)} />
                  These clocked hours are payable at the selected rate. Any unpaid breaks and pay exceptions have been reviewed.
                </label>
              ) : null}
              <button type="button" className={button} disabled={busy || !confirmed || preview.blocked > 0 || !preview.rows.length} onClick={send}><Send size={16} aria-hidden="true" />Send draft to Xero</button>
            </div>
          ) : null}
          {(
            <section className="space-y-1 border-t border-slate-200 pt-3">
              <h3 className="text-sm font-semibold">Recent exports</h3>
              {!options.exports.length ? <p className="text-sm text-slate-600">No exports yet.</p> : null}
              {options.exports.map((item) => (
                <p className="text-sm text-slate-600" key={item.id}>
                  {options.employees.find((employee) => employee.id === item.employee_id)?.name || "Xero employee"} · {item.period_start} to {item.period_end} · {item.draft_id ? "Draft sent" : "Check Xero before retrying"}
                </p>
              ))}
            </section>
          )}
        </form>
      ) : null}
      {busy ? <p role="status" className="mt-3 text-sm text-slate-600">Working…</p> : null}
      {message ? <p role="status" className="mt-3 text-sm text-teal-800">{message}</p> : null}
      {error ? <p role="alert" className="mt-3 text-sm text-red-700">{error}</p> : null}
    </Card>
  );
}
