"use client";

import { useCallback, useEffect, useState } from "react";
import { ArrowRight, Download, FileSpreadsheet, Plus, RefreshCw, Upload } from "lucide-react";
import { Card, PageHeader, Section, StatusBadge } from "@/components/ui";
import { getAuthenticatedApiHeaders } from "@/lib/supabase-auth";
import { aud, expenseAmounts, financeDate, monthRange, payerReference, type DateRange, type ManualRecord } from "@/lib/finance/model";
import type { FinanceReport, FinanceRow } from "@/lib/finance/report";
import { FinanceEntryForm } from "./FinanceEntryForm";

type Dashboard = FinanceReport & { range: DateRange; today: string; trends: FinanceReport["months"]; lastAttempt: string | null };
const money = (amount: number | null) => amount === null ? "Unavailable" : aud.format(amount / 100);
const plainButton = "inline-flex min-h-10 items-center justify-center gap-2 rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-ink hover:bg-teal-50 disabled:opacity-50";
const primaryButton = "inline-flex min-h-10 items-center justify-center gap-2 rounded-md bg-sea px-3 py-2 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-50";

export function FinanceWorkspace() {
  const [period, setPeriod] = useState("current");
  const [custom, setCustom] = useState(() => monthRange(financeDate(new Date())));
  const [range, setRange] = useState<DateRange | null>(null);
  const [data, setData] = useState<Dashboard | null>(null);
  const [view, setView] = useState<"operating" | "cash">("operating");
  const [filter, setFilter] = useState("revenue");
  const [page, setPage] = useState(0);
  const [editor, setEditor] = useState<Partial<ManualRecord> | null>(null);
  const [importing, setImporting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState<"pdf" | "csv" | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ period, ...(range ? { start: range.start, end: range.end } : {}) });
    setData(null);
    setError("");
    fetch(`/api/platform/finance?${params}`, { headers: getAuthenticatedApiHeaders(), cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || "Finance is unavailable.");
        if (!controller.signal.aborted) setData(body);
      }).catch((cause) => { if (!controller.signal.aborted) setError(cause.message); });
    return () => controller.abort();
  }, [period, range, refresh]);

  const write = useCallback(async (payload: object) => {
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/platform/finance", {
        method: "POST", headers: getAuthenticatedApiHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify(payload), cache: "no-store"
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Finance could not be updated.");
      setMessage(result.changed === undefined ? (result.partial ? "Stripe synced with gaps." : "Stripe synced.") : `${result.changed} records changed.`);
      setEditor(null);
      setImporting(false);
      return true;
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : "Finance could not be updated.");
      return false;
    } finally {
      setBusy(false);
      setRefresh((value) => value + 1);
    }
  }, []);

  function drill(group: string) {
    setFilter(group);
    setPage(0);
    window.requestAnimationFrame(() => document.getElementById("finance-records")?.scrollIntoView());
  }
  function editRecord(record: Partial<ManualRecord>) {
    setImporting(false);
    setEditor(record);
    window.requestAnimationFrame(() => document.getElementById("finance-editor")?.scrollIntoView());
  }

  async function downloadReport(format: "pdf" | "csv") {
    if (!data || exporting) return;
    const { start, end } = data.range;
    setExporting(format);
    setMessage("");
    try {
      const params = new URLSearchParams({ start, end, format });
      const response = await fetch(`/api/platform/finance?${params}`, { headers: getAuthenticatedApiHeaders(), cache: "no-store" });
      const contentType = format === "pdf" ? "application/pdf" : "text/csv";
      if (!response.ok || !response.headers.get("Content-Type")?.startsWith(contentType)) throw new Error("Finance report could not be downloaded. Sign in again if your session has expired.");
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = `empowernotes-finance-${start}-to-${end}.${format}`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : "Finance report could not be downloaded.");
    } finally {
      setExporting(null);
    }
  }

  return (
    <>
      <PageHeader title="Finance" actions={
        <>
          <button type="button" className={primaryButton} disabled={!data || busy || Boolean(exporting)} aria-busy={exporting === "pdf"} onClick={() => void downloadReport("pdf")}><Download size={16} aria-hidden="true" /> Download PDF</button>
          <button type="button" className={plainButton} disabled={!data || busy || Boolean(exporting)} aria-busy={exporting === "csv"} onClick={() => void downloadReport("csv")}><FileSpreadsheet size={16} aria-hidden="true" /> Export CSV</button>
          <button type="button" className={plainButton} disabled={busy} onClick={() => void write({ action: "sync" })}><RefreshCw size={16} aria-hidden="true" /> Sync Stripe</button>
          <button type="button" className={plainButton} onClick={() => { setEditor(null); setImporting(true); }}><Upload size={16} aria-hidden="true" /> Import</button>
          <button type="button" className={primaryButton} onClick={() => { setImporting(false); setEditor({}); }}><Plus size={17} aria-hidden="true" /> Add record</button>
        </>
      } />
      <Section className="space-y-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex flex-wrap items-end gap-2" aria-label="Date range">
            {[["current", "This month"], ["last", "Last month"], ["custom", "Custom"]].map(([value, label]) => (
              <button key={value} type="button" className={period === value ? primaryButton : plainButton} aria-pressed={period === value}
                onClick={() => { setPeriod(value); setRange(value === "custom" ? custom : null); setPage(0); }}>{label}</button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2" aria-label="Finance view">
            {(["operating", "cash"] as const).map((mode) => <button type="button" key={mode} className={view === mode ? primaryButton : plainButton}
              aria-pressed={view === mode} onClick={() => { setView(mode); setFilter(mode === "cash" ? "cash" : "revenue"); setPage(0); }}>{mode === "cash" ? "Cash" : "Operating"}</button>)}
          </div>
        </div>
        {period === "custom" ? <form className="flex flex-wrap items-end gap-3" onSubmit={(event) => {
          event.preventDefault();
          const submitted = new FormData(event.currentTarget);
          const selected = { start: String(submitted.get("start") || ""), end: String(submitted.get("end") || "") };
          setCustom(selected);
          setRange(selected);
          setPage(0);
        }}>
          <label className="grid gap-1 text-sm font-semibold">From<input name="start" type="date" required className={plainButton} defaultValue={custom.start} /></label>
          <label className="grid gap-1 text-sm font-semibold">To<input name="end" type="date" required className={plainButton} defaultValue={custom.end} /></label>
          <button className={plainButton}>Apply dates</button>
        </form> : null}
        <p className="text-sm text-slate-600">{data ? `${data.range.start} to ${data.range.end} · ` : ""}Australia/Sydney · AUD</p>
        {message ? <p className="rounded-md bg-teal-50 px-4 py-3 text-sm text-teal-900" role="status">{message}</p> : null}
        {editor || importing ? <FinanceEntryForm key={importing ? "import" : JSON.stringify(editor)} initial={editor} importing={importing} busy={busy} today={data?.today ?? financeDate(new Date())}
          onClose={() => { setEditor(null); setImporting(false); }} onSave={(records) => write({ action: "save", records })} /> : null}
        {error ? <p role="alert" className="rounded-md bg-amber-50 px-4 py-3 text-sm text-amber-900">{error}</p> : null}
        {!data && !error ? <p role="status" className="text-sm text-slate-600">Loading finance…</p> : null}
        {data ? <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {([
              ["External revenue (ex GST)", data.totals.revenue, data.revenueComplete, "revenue"],
              ["Operating costs", data.totals.cost, data.operatingComplete, "cost"],
              ["Operating result before income tax", data.totals.result, data.operatingComplete, "operating"],
              ["Net cash movement", data.totals.cash, data.cashComplete, "cash"]
            ] as const).map(([label, value, complete, group]) => (
              <button key={label} type="button" onClick={() => drill(group)} className="rounded-md border border-slate-200 bg-white p-4 text-left hover:border-teal-400">
                <span className="flex min-h-10 items-start justify-between gap-2 text-sm font-semibold text-slate-700">{label}<ArrowRight size={15} className="shrink-0 text-teal-700" aria-hidden="true" /></span>
                <span className="block text-2xl font-bold tabular-nums text-ink">{complete || value !== 0 ? money(value) : "Pending"}</span>
                <span className="text-xs text-slate-600">{complete ? "Coverage confirmed" : "Incomplete · recorded amounts only"}</span>
              </button>
            ))}
          </div>
          {view === "operating" ? <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
            <Card className="min-w-0"><h2 className="text-lg font-semibold">Monthly income and costs</h2><MonthlyChart data={data} /></Card>
            <Card className="min-w-0"><h2 className="text-lg font-semibold">Costs by service</h2>
              <ul className="mt-3 divide-y divide-slate-100">{Object.entries(data.costs).sort((a, b) => b[1] - a[1]).map(([service, amount]) => <li key={service}>
                <button type="button" className="flex min-h-10 w-full items-center justify-between gap-2 text-left text-sm hover:text-teal-800" onClick={() => drill(service)}><span>{service}</span><strong>{money(amount)}</strong></button>
              </li>)}</ul>
              {!Object.keys(data.costs).length ? <p className="mt-2 text-sm text-slate-600">No costs recorded.</p> : null}
            </Card>
          </div> : null}
          <Card>
            <h2 className="text-lg font-semibold">{view === "cash" ? "Bank cash movement" : "Operating breakdown"}</h2>
            <dl className="mt-3 grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
              {(view === "cash" ? [
                ["Confirmed Stripe deposits", data.totals.deposits], ["Other bank receipts", data.totals.bankReceipts], ["Supplier payments", data.totals.supplierPaid]
              ] : [
                ["Invoiced ex GST", data.totals.invoiced], ["Credits and adjustments", data.totals.credits],
                ["Known sales GST", data.totals.gst], ["Known cost GST", data.totals.costGst],
                ["External cash collected", data.totals.collected], ["External refunds and chargebacks", data.totals.refunds],
                ["Recorded Stripe fees", data.totals.fees], ["External paying providers", data.totals.providers]
              ]).map(([label, value]) => <div key={label}><dt className="text-sm text-slate-600">{label}</dt>
                <dd className="font-semibold tabular-nums">{label === "External paying providers" ? value || (data.stripeCoverage ? value : "Pending") : value || (view === "cash" ? data.cashComplete : data.operatingComplete) ? money(Number(value)) : "Pending"}</dd>
              </div>)}
            </dl>
            {view === "operating" && Object.keys(data.income).length ? <p className="mt-4 flex flex-wrap gap-x-5 gap-y-2 text-sm">
              {Object.entries(data.income).map(([category, amount]) => <span key={category}>{category} <strong>{money(amount)}</strong></span>)}
            </p> : null}
          </Card>
          {view === "cash" && data.payouts.length ? <Card><h2 className="text-lg font-semibold">Stripe deposits</h2>
            {data.payouts.map((payout) => <details key={payout.id} className="mt-3 rounded-md border border-slate-200 p-3">
              <summary className="cursor-pointer break-words text-sm font-semibold">{payout.confirmedDate ?? payout.date} · {money(payout.amountAud)} · {payout.confirmedDate ? "Bank confirmed" : `${payout.status}, bank unconfirmed`}</summary>
              <p className="mt-3 break-all text-xs text-slate-600">{payout.id}</p>
              {payout.bankEvidence ? <p className="mt-2 break-words text-sm text-slate-600">Evidence {payout.bankEvidence}</p> : null}
              {payout.detail ? <>
                <dl className="mt-2 grid gap-2 text-sm sm:grid-cols-2 lg:grid-cols-5">{Object.entries(payout.detail).map(([label, amount]) => <div key={label}><dt className="capitalize text-slate-600">{label}</dt><dd className="font-semibold">{money(amount)}</dd></div>)}</dl>
                <ul className="mt-3 divide-y divide-slate-100 text-sm">{payout.transactionRows?.map((tx) => <li key={tx.id} className="break-words py-2">{tx.type} · {tx.source || tx.id} · {money(tx.net)}</li>)}</ul>
              </> : <p className="mt-2 text-sm text-slate-600">Transaction breakdown unavailable.</p>}
              {["paid", "manual", "pending", "in_transit"].includes(payout.status) ? <button type="button" className={`${plainButton} mt-3`} onClick={() => editRecord({ kind: "bank_confirmation", ref: payout.id, date: payout.date, settlementDate: payout.confirmedDate, evidence: payout.bankEvidence })}>{payout.confirmedDate ? "Edit bank confirmation" : "Confirm bank settlement"}</button> : null}
            </details>)}
          </Card> : null}
          <Card><h2 className="text-lg font-semibold">Source coverage</h2>
            <p className="mt-2 text-sm text-slate-600">Stripe · {data.lastSuccess ? new Date(data.lastSuccess).toLocaleString("en-AU", { timeZone: "Australia/Sydney" }) : "No successful sync"}{data.lastAttempt && data.lastAttempt !== data.lastSuccess ? " · Latest attempt incomplete" : ""}</p>
            {data.issues.length ? <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-amber-900">{data.issues.map((issue) => <li key={issue}>{issue}</li>)}</ul> : null}
            <div className="mt-3 divide-y divide-slate-100">{data.coverage.map((item) => <div key={item.supplier} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
              <span className="font-semibold">{item.supplier}</span><span className="text-slate-600">{item.entered} bills · {item.billsConfirmed ? "Bills confirmed" : "Bills unconfirmed"} · {item.paymentsConfirmed ? "Payments confirmed" : "Payments unconfirmed"}</span>
              <button type="button" className={plainButton} onClick={() => editRecord({ kind: "coverage", service: item.supplier, date: data.range.start, periodEnd: data.range.end > data.today ? data.today : data.range.end, related: "all" })}>Record coverage</button>
            </div>)}</div>
          </Card>
          <Card><h2 className="text-lg font-semibold">Planning</h2>
            <p className="mt-2 flex flex-wrap gap-4 text-sm"><span>Usage estimates <strong>{money(data.totals.estimates)}</strong></span><span>Budget <strong>{money(data.totals.budget)}</strong></span><span>Founder support estimate <strong>{money(data.totals.founderTime)}</strong></span></p>
            <button className={`${plainButton} mt-3`} onClick={() => drill("planning")}>View planning records</button>
          </Card>
          <Card id="finance-records" className="scroll-mt-48">
            <div className="flex flex-wrap items-center justify-between gap-3"><h2 className="text-lg font-semibold">Source records</h2>
              <label className="flex items-center gap-2 text-sm">Filter<select className={plainButton} value={filter} onChange={(event) => { setFilter(event.target.value); setPage(0); }}>
                {[["revenue", "Invoices and credits"], ["collection", "Collections"], ["cost", "Operating costs"], ["cash", "Bank cash"], ["operating", "Operating records"], ["planning", "Planning"], ["unclassified", `Unclassified (${data.unclassified})`], ["all", "All records"], ...Object.keys(data.costs).map((service) => [service, service])].map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select></label>
            </div>
            <RecordList data={data} filter={filter} page={page} setPage={setPage} onEdit={editRecord} />
          </Card>
        </> : null}
      </Section>
    </>
  );
}

function MonthlyChart({ data }: { data: Dashboard }) {
  const max = Math.max(1, ...data.trends.flatMap((row) => [Math.abs(row.income), Math.abs(row.cost)]));
  return <div className="mt-3 space-y-3">
    {!data.operatingComplete ? <StatusBadge label="Recorded amounts only" tone="amber" /> : null}
    {data.trends.map((month) => <div key={month.month} className="grid gap-1 sm:grid-cols-[5rem_minmax(0,1fr)] sm:gap-3">
      <p className="text-sm font-semibold">{month.month}</p>
      <div className="space-y-1">
        {([["Income", month.income, "bg-teal-700"], ["Costs", month.cost, "bg-sky-700"]] as const).map(([label, amount, tone]) =>
          <div key={label} className="grid grid-cols-[3rem_minmax(0,1fr)_auto] items-center gap-2 text-xs"><span>{label}</span><span className="h-2 bg-slate-100" aria-hidden="true"><span className={`block h-2 ${tone}`} style={{ width: `${Math.abs(amount) / max * 100}%` }} /></span><span className="tabular-nums">{amount === 0 ? "—" : money(amount)}</span></div>)}
      </div>
    </div>)}
  </div>;
}

function RecordList({ data, filter, page, setPage, onEdit }: { data: Dashboard; filter: string; page: number; setPage: (page: number) => void; onEdit: (entry: Partial<ManualRecord>) => void }) {
  const matches = data.rows.filter((row) => filter === "all" || (filter === "unclassified" ? row.classification === "unclassified" && !row.groups.includes("cost") :
    filter === "operating" ? row.groups.some((group) => group === "revenue" || group === "cost") : row.groups.includes(filter) || row.service === filter));
  const size = 20;
  const current = Math.min(page, Math.max(0, Math.ceil(matches.length / size) - 1));
  return <>
    {!matches.length ? <p className="mt-3 text-sm text-slate-600">No matching source records.</p> : null}
    <div className="mt-3 divide-y divide-slate-200">{matches.slice(current * size, (current + 1) * size).map((row) => <SourceRow key={row.id} row={row} onEdit={onEdit} />)}</div>
    {matches.length > size ? <div className="mt-3 flex flex-wrap items-center gap-3 text-sm">
      <button type="button" className={plainButton} disabled={current === 0} onClick={() => setPage(current - 1)}>Previous</button>
      <span>Page {current + 1} of {Math.ceil(matches.length / size)}</span>
      <button type="button" className={plainButton} disabled={(current + 1) * size >= matches.length} onClick={() => setPage(current + 1)}>Next</button>
    </div> : null}
  </>;
}

function SourceRow({ row, onEdit }: { row: FinanceRow; onEdit: (entry: Partial<ManualRecord>) => void }) {
  const ref = [row.payer, row.related, row.kind === "Invoice" ? row.id : row.note].find((value) => value && payerReference.test(value));
  const canClassify = row.classification !== undefined && Boolean(ref);
  const amounts = row.manual?.kind === "expense" ? expenseAmounts(row.manual) : null;
  return <details className="py-3">
    <summary className="cursor-pointer break-words text-sm"><strong>{row.kind}</strong> · {row.service} · {money(row.amount)} · {row.date}{row.classification ? ` · ${row.classification}` : ""}</summary>
    <div className="mt-3 space-y-2 break-words text-sm text-slate-700">
      <p className="break-all">{row.source} · {row.manual?.ref || row.id}</p>
      {row.note ? <p>{row.note}</p> : null}
      {row.related ? <p className="break-all">Related {row.related}</p> : null}
      {row.gst !== undefined ? <p>GST {row.gst === null ? "unconfirmed" : money(row.gst)}</p> : null}
      {row.manual ? <p>Evidence {row.manual.evidence}{row.manual.settlementDate ? ` · Settled ${row.manual.settlementDate}` : ""}</p> : null}
      {row.manual?.amount !== undefined ? <p>Original amount {row.manual.amount} {row.manual.currency} minor units{row.manual.periodEnd ? ` · Period ${row.manual.date} to ${row.manual.periodEnd}` : ""}{row.manual.fx ? ` · AUD FX ${row.manual.fx}` : ""}</p> : null}
      {amounts && row.manual ? <p>Full bill {money(amounts.full)} · Allocated {money(amounts.allocated)} · {row.manual.allocation || "direct"}{row.manual.shareBps ? ` (${row.manual.shareBps / 100}%)` : ""}</p> : null}
      <div className="flex flex-wrap gap-2">
        {row.manual ? <button type="button" className={plainButton} onClick={() => onEdit(row.manual!)}>Edit record</button> : null}
        {canClassify ? <button type="button" className={plainButton} onClick={() => onEdit({ kind: "classification", ref, date: row.date, classification: row.classification })}>Classify</button> : null}
      </div>
    </div>
  </details>;
}
