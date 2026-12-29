"use client";

import { useState, type FormEvent } from "react";
import { Download } from "lucide-react";
import { Card } from "@/components/ui";
import { getStoredAccessToken } from "@/lib/supabase-rest";

export function RosterPayrollExport({ defaultPeriod }: { defaultPeriod: { start: string; end: string } }) {
  const [start, setStart] = useState(defaultPeriod.start);
  const [end, setEnd] = useState(defaultPeriod.end);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function download(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const token = getStoredAccessToken();
      if (!token) throw new Error("Sign in again before exporting payroll.");
      const response = await fetch(`/api/admin/roster/payroll-export?${new URLSearchParams({ start, end })}`, {
        headers: { Authorization: `Bearer ${token}` }, cache: "no-store"
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({})) as { error?: string };
        throw new Error(result.error || "The payroll export could not be downloaded.");
      }
      if (!response.headers.get("content-type")?.startsWith("text/csv")) throw new Error("The payroll export is unavailable. Sign in again.");
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = `empowernotes-payroll-${start}-to-${end}.csv`;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      const count = Number(response.headers.get("X-Payroll-Shift-Count"));
      const unquantified = Number(response.headers.get("X-Payroll-Unquantified-Count"));
      setMessage(`CSV downloaded: ${count} shift ${count === 1 ? "record" : "records"}.${unquantified ? ` ${unquantified} excluded from hour totals pending reconciliation.` : ""}`);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The payroll export could not be downloaded.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="space-y-3 border-teal-200">
      <h2 className="text-lg font-bold text-ink">Export for payroll</h2>
      <p className="text-sm text-slate-600">Approved clock hours and SCHADS review flags. Gross hours before unpaid breaks.</p>
      <form onSubmit={(event) => void download(event)} className="flex flex-wrap items-end gap-3">
        <label className="grid min-w-0 gap-1 text-sm font-semibold">Export period start
          <input type="date" required value={start} onChange={(event) => setStart(event.target.value)} className="min-h-11 rounded-md border border-slate-300 bg-white px-3" />
        </label>
        <label className="grid min-w-0 gap-1 text-sm font-semibold">Export period end
          <input type="date" required min={start || undefined} value={end} onChange={(event) => setEnd(event.target.value)} className="min-h-11 rounded-md border border-slate-300 bg-white px-3" />
        </label>
        <button type="submit" disabled={busy} className="inline-flex min-h-11 items-center gap-2 rounded-md bg-sea px-4 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-50">
          <Download size={17} aria-hidden="true" />{busy ? "Preparing CSV..." : "Download payroll CSV"}
        </button>
      </form>
      {error ? <p role="alert" className="text-sm text-red-800">{error}</p> : null}
      {message ? <p role="status" className="text-sm text-teal-800">{message}</p> : null}
    </Card>
  );
}
