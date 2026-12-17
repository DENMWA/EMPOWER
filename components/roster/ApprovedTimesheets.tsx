"use client";

import { useEffect, useState } from "react";
import { ClipboardCheck, Download } from "lucide-react";
import { XeroPayrollPanel } from "@/components/admin/XeroPayrollPanel";
import { Card } from "@/components/ui";
import { getStoredAccessToken } from "@/lib/supabase-rest";

type Period = { start: string; end: string };
type Preview = {
  fingerprint: string;
  rows: Array<{ id: string; staffName: string; date: string; started: string; ended: string; hours: number }>;
  exceptions: Array<{ id: string; staffName: string; date: string; reason: string }>;
};
type History = {
  id: string; period_start: string; period_end: string; row_count: number;
  exported_by_name: string; created_at: string;
};

const button = "inline-flex min-h-10 items-center gap-2 rounded-md border border-slate-300 bg-white px-3 text-sm font-semibold text-ink hover:border-teal-500 disabled:opacity-50";
const localTime = new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Sydney", hour: "numeric", minute: "2-digit", day: "numeric", month: "short" });
const historyTime = new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Sydney", dateStyle: "medium", timeStyle: "short" });

async function signedRequest(path: string, body?: Record<string, unknown>) {
  const response = await fetch(path, {
    method: body ? "POST" : "GET", cache: "no-store",
    headers: { Authorization: `Bearer ${getStoredAccessToken()}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined
  });
  if (!response.ok) {
    const result = await response.json().catch(() => null);
    throw new Error(result?.error || "The payroll request failed.");
  }
  return response;
}

const endpoint = "/api/roster/timesheets";

async function loadHistory() {
  const response = await signedRequest(endpoint);
  return (await response.json() as { history: History[] }).history;
}

export function ApprovedTimesheets() {
  const [period, setPeriod] = useState<Period>({ start: "", end: "" });
  const [preview, setPreview] = useState<Preview>();
  const [history, setHistory] = useState<History[]>();
  const [xeroConnected, setXeroConnected] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [historyError, setHistoryError] = useState("");

  useEffect(() => {
    void loadHistory().then(setHistory).catch(() => setHistoryError("CSV export history is unavailable."));
    void signedRequest("/api/xero/payroll").then(async (response) => {
      const data = await response.json() as { organisation?: string | null };
      setXeroConnected(Boolean(data.organisation));
    }).catch(() => setXeroConnected(false));
  }, []);

  function changePeriod(key: keyof Period, value: string) {
    setPeriod((current) => ({ ...current, [key]: value }));
    setPreview(undefined);
    setConfirmed(false);
    setMessage("");
  }

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    setMessage("");
    try { await action(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "The payroll request failed."); }
    finally { setBusy(false); }
  }

  function download() {
    if (!preview || !confirmed || preview.exceptions.length || !preview.rows.length) return;
    return run(async () => {
      const response = await signedRequest(endpoint, { action: "csv", ...period, fingerprint: preview.fingerprint, confirmed });
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = `timesheets-${period.start}-to-${period.end}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setMessage("CSV export prepared.");
      setHistoryError("");
      try { setHistory(await loadHistory()); }
      catch { setHistoryError("The CSV was prepared. Refresh to reload export history."); }
    });
  }

  return (
    <div className="space-y-4">
      <Card>
        <h2 className="text-lg font-bold text-ink">Approved hours</h2>
        <form className="mt-4 space-y-4" onSubmit={(event) => {
          event.preventDefault();
          setPreview(undefined);
          setConfirmed(false);
          void run(async () => {
            const response = await signedRequest(endpoint, { action: "review", ...period });
            setPreview(await response.json() as Preview);
          });
        }}>
          <fieldset disabled={busy} className="flex flex-wrap items-end gap-3">
            {([["start", "Pay period start"], ["end", "Pay period end"]] as const).map(([key, label]) => (
              <label key={key} className="grid gap-1 text-sm font-semibold text-ink">
                {label}
                <input required type="date" className="min-h-10 rounded-md border border-slate-300 px-2"
                  min={key === "end" ? period.start || undefined : undefined}
                  value={period[key]} onChange={(event) => changePeriod(key, event.target.value)} />
              </label>
            ))}
            <button className={button} type="submit"><ClipboardCheck size={16} aria-hidden="true" />Review approved hours</button>
          </fieldset>
        </form>
        {preview ? (
          <div className="mt-4 space-y-3 border-t border-slate-200 pt-4">
            <p className="text-sm font-semibold text-ink">{preview.rows.length} approved shifts · {preview.rows.reduce((total, row) => total + row.hours, 0).toFixed(2)} clock hours</p>
            {preview.rows.length ? (
              <div className="max-h-72 overflow-auto">
                <table className="w-full min-w-[30rem] text-left text-sm">
                  <thead className="sticky top-0 bg-slate-50 text-slate-700"><tr><th className="p-2">Staff</th><th className="p-2">Start (Sydney)</th><th className="p-2">Finish (Sydney)</th><th className="p-2">Hours</th></tr></thead>
                  <tbody>{preview.rows.map((row) => (
                    <tr key={row.id} className="border-t border-slate-100">
                      <td className="p-2">{row.staffName}</td>
                      <td className="p-2">{localTime.format(new Date(row.started))}</td>
                      <td className="p-2">{localTime.format(new Date(row.ended))}</td>
                      <td className="p-2 tabular-nums">{row.hours.toFixed(2)}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            ) : null}
            {preview.exceptions.length ? (
              <section className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
                <h3 className="font-semibold">{preview.exceptions.length} shifts need review before export</h3>
                <ul className="mt-2 max-h-48 space-y-1 overflow-auto">
                  {preview.exceptions.map((item) => <li key={item.id}>{item.date} · {item.staffName} · {item.reason}</li>)}
                </ul>
              </section>
            ) : null}
            {preview.rows.length && !preview.exceptions.length ? (
              <label className="flex items-start gap-2 text-sm text-slate-800">
                <input type="checkbox" className="mt-1" disabled={busy} checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
                I reviewed these clock hours, including unpaid breaks and pay exceptions.
              </label>
            ) : null}
            <button className={button} type="button" disabled={busy || !confirmed || !preview.rows.length || !!preview.exceptions.length} onClick={() => void download()}>
              <Download size={16} aria-hidden="true" />Download CSV
            </button>
          </div>
        ) : null}
        {busy ? <p role="status" className="mt-3 text-sm text-slate-600">Working…</p> : null}
        {message ? <p role="status" className="mt-3 text-sm text-teal-800">{message}</p> : null}
        {error ? <p role="alert" className="mt-3 text-sm text-red-800">{error}</p> : null}
      </Card>
      {xeroConnected ? <XeroPayrollPanel screen="timesheets" /> : null}
      <Card>
        <h2 className="text-lg font-bold text-ink">CSV export history</h2>
        {historyError ? <p role="status" className="mt-2 text-sm text-amber-800">{historyError}</p> : null}
        {!historyError && !history?.length ? <p className="mt-2 text-sm text-slate-600">{history ? "No CSV exports yet." : "Loading export history…"}</p> : null}
        {history?.length ? (
          <ul className="mt-3 divide-y divide-slate-100 text-sm">
            {history.map((item) => (
              <li key={item.id} className="flex flex-wrap justify-between gap-x-4 gap-y-1 py-2">
                <span className="font-medium text-ink">{item.period_start} to {item.period_end} · {item.row_count} shifts</span>
                <span className="text-slate-600">{item.exported_by_name} · {historyTime.format(new Date(item.created_at))}</span>
              </li>
            ))}
          </ul>
        ) : null}
      </Card>
    </div>
  );
}
