"use client";

import { useState, type FormEvent } from "react";
import { X } from "lucide-react";
import { Card } from "@/components/ui";
import { incomeCategories, manualKinds, minorDigits, parseManualRecord, parseMinor, suppliers, type ManualKind, type ManualRecord } from "@/lib/finance/model";

const titles: Record<ManualKind, string> = {
  expense: "Supplier bill", estimate: "Usage estimate", budget: "Budget", founder_time: "Founder support estimate",
  invoice: "Stripe invoice", credit: "Stripe credit note", refund: "Stripe refund adjustment", collection: "Payment collected",
  fee: "Stripe fee", payout: "Stripe payout", bank_confirmation: "Bank confirmation",
  classification: "Payer classification", coverage: "Source coverage"
};
const input = "mt-1 block min-h-10 w-full min-w-0 rounded-md border border-slate-300 px-3 py-2 text-sm font-normal";
const format = (value: number | undefined, currency: string) => value === undefined ? "" : (value / 10 ** minorDigits(currency)).toFixed(minorDigits(currency));

export function FinanceEntryForm({ initial, importing, today, busy, onClose, onSave }: {
  initial: Partial<ManualRecord> | null; importing: boolean; today: string; busy: boolean;
  onClose: () => void; onSave: (records: ManualRecord[]) => Promise<boolean>;
}) {
  const [kind, setKind] = useState<ManualKind>(initial?.kind || "expense");
  const [allocation, setAllocation] = useState(initial?.allocation || "direct");
  const [error, setError] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const supplier = ["expense", "estimate", "budget", "coverage"].includes(kind);
  const amount = !["bank_confirmation", "classification", "coverage"].includes(kind);
  const stripeIncome = ["invoice", "credit", "refund", "collection"].includes(kind);
  const currency = initial?.currency || "AUD";
  const editing = Boolean(initial?.evidence);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    try {
      let records: ManualRecord[];
      if (importing) {
        if (!file || file.size > 100_000) throw new Error("Choose a JSON file under 100 KB.");
        const content = JSON.parse(await file.text().then((text) => text.replace(/^\uFEFF/, "")));
        if (!Array.isArray(content) || !content.length || content.length > 100) throw new Error("Import 1 to 100 records in a JSON array.");
        records = content.map((entry, index) => {
          try { return parseManualRecord(entry); } catch (cause) { throw new Error(`Record ${index + 1}. ${(cause as Error).message}`); }
        });
      } else {
        const form = new FormData(event.currentTarget);
        const original = String(form.get("currency") || "AUD").trim().toUpperCase();
        const get = (key: string) => String(form.get(key) || "").trim();
        const optionalAmount = (key: string, code: string) => get(key) === "" ? undefined : parseMinor(get(key), code);
        const payoutFields = ["gross", "refunds", "fees", "adjustments"] as const;
        const payoutBreakdown = kind === "payout" && payoutFields.some((key) => get(key)) ? Object.fromEntries(
          payoutFields.map((key) => {
            const value = get(key);
            const negative = key === "adjustments" && value.startsWith("-");
            return [key, (negative ? -1 : 1) * parseMinor(negative ? value.slice(1) : value, original)];
          })
        ) : undefined;
        records = [parseManualRecord({
          kind, service: supplier ? get("service") : kind === "founder_time" ? "Founder support" : "Stripe",
          ref: get("ref"), evidence: get("evidence"), date: get("date"), periodEnd: get("periodEnd"),
          amount: amount ? optionalAmount("amount", original) : undefined, currency: original,
          gst: optionalAmount("gst", original), aud: optionalAmount("aud", "AUD"), fx: get("fx"),
          allocation: supplier && amount ? allocation : undefined,
          shareBps: get("share") ? parseMinor(get("share"), "AUD") : undefined,
          settlementDate: get("settlementDate"), matchingKey: get("matchingKey"), related: get("related"),
          classification: get("classification"), category: get("category"), payer: get("payer"),
          outsideStripe: form.get("outsideStripe") === "on", payoutBreakdown
        })];
      }
      await onSave(records);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Check the finance record.");
    }
  }

  return <Card id="finance-editor" className="scroll-mt-48 border-teal-200">
    <div className="flex items-center justify-between gap-3">
      <h2 className="text-lg font-semibold">{importing ? "Import finance records" : editing ? "Edit finance record" : "Add finance record"}</h2>
      <button type="button" title="Close" aria-label="Close finance form" onClick={onClose} className="grid h-10 w-10 shrink-0 place-items-center rounded hover:bg-slate-100"><X size={19} aria-hidden="true" /></button>
    </div>
    <form className="mt-3" onSubmit={(event) => void submit(event)}>
      <fieldset disabled={busy} className="grid min-w-0 gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {importing ? <>
          <label className="min-w-0 text-sm font-semibold">JSON file<input autoFocus className={input} type="file" required accept=".json,application/json" onChange={(event) => setFile(event.target.files?.[0] || null)} /></label>
          <a href="/finance-import-example.json" download className="self-end py-2 text-sm font-semibold text-teal-800 underline">Download import template</a>
        </> : <>
          <label className="text-sm font-semibold">Type<select autoFocus className={input} value={kind} disabled={editing || Boolean(initial?.kind)} onChange={(event) => setKind(event.target.value as ManualKind)}>{manualKinds.map((item) => <option key={item} value={item}>{titles[item]}</option>)}</select></label>
          {supplier ? <label className="text-sm font-semibold">Service<select name="service" className={input} defaultValue={initial?.service} aria-readonly={editing} onChange={editing ? (event) => { event.target.value = initial?.service || "Supabase"; } : undefined}>{[...suppliers.filter((item) => item !== "Stripe fees"), ...(kind === "coverage" ? ["Stripe"] : [])].map((item) => <option key={item}>{item}</option>)}</select></label> : null}
          <label className="text-sm font-semibold">{kind === "classification" ? "Stripe customer, invoice or payment ID" : "Source reference"}<input name="ref" className={input} required maxLength={100} readOnly={editing} defaultValue={initial?.ref} placeholder={kind === "coverage" ? "e.g. December-statement" : undefined} /></label>
          <label className="text-sm font-semibold">{supplier ? "Billing period start" : "Record date"}<input name="date" className={input} type="date" required defaultValue={initial?.date || today} /></label>
          {supplier || kind === "founder_time" ? <label className="text-sm font-semibold">Period end<input name="periodEnd" className={input} type="date" required defaultValue={initial?.periodEnd || today} /></label> : null}
          {["expense", "payout", "bank_confirmation", "collection"].includes(kind) ? <label className="text-sm font-semibold">Bank settlement date<input name="settlementDate" className={input} type="date" max={today} required={kind === "bank_confirmation"} defaultValue={initial?.settlementDate} /></label> : null}
          {kind === "collection" ? <label className="flex items-center gap-2 text-sm font-semibold"><input type="checkbox" name="outsideStripe" defaultChecked={initial?.outsideStripe} />Payment received outside Stripe</label> : null}
          {amount ? <>
            <label className="text-sm font-semibold">Original currency<input name="currency" className={input} required maxLength={3} defaultValue={currency} /></label>
            <label className="text-sm font-semibold">Original amount<input name="amount" className={input} inputMode="decimal" required defaultValue={format(initial?.amount, currency)} /></label>
            <label className="text-sm font-semibold">GST in original currency<input name="gst" className={input} inputMode="decimal" placeholder="Unknown if blank" defaultValue={format(initial?.gst, currency)} /></label>
            <label className="text-sm font-semibold">Actual AUD settlement<input name="aud" className={input} inputMode="decimal" defaultValue={format(initial?.aud, "AUD")} /></label>
            <label className="text-sm font-semibold">Documented AUD per unit<input name="fx" className={input} inputMode="decimal" defaultValue={initial?.fx} /></label>
          </> : null}
          {kind === "payout" ? (
            <details className="rounded-md border border-slate-200 p-3 sm:col-span-2">
              <summary className="cursor-pointer text-sm font-semibold">Payout breakdown (optional)</summary>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                {(["gross", "refunds", "fees", "adjustments"] as const).map((key) => (
                  <label key={key} className="text-sm font-semibold capitalize">{key}
                    <input name={key} className={input} inputMode="decimal" defaultValue={format(initial?.payoutBreakdown?.[key], currency)} />
                  </label>
                ))}
              </div>
            </details>
          ) : null}
          {supplier && amount ? <label className="text-sm font-semibold">Allocation<select className={input} value={allocation} onChange={(event) => setAllocation(event.target.value as typeof allocation)}><option value="direct">Direct</option><option value="shared">Shared</option><option value="excluded">Excluded</option></select></label> : null}
          {supplier && amount && allocation === "shared" ? <label className="text-sm font-semibold">EmpowerNotes share (%)<input name="share" className={input} inputMode="decimal" required defaultValue={initial?.shareBps === undefined ? "" : initial.shareBps / 100} /></label> : null}
          {["expense", "estimate", "credit", "collection"].includes(kind) ? <label className="text-sm font-semibold">{kind === "credit" ? "Linked refund ID" : kind === "collection" ? "Linked Stripe charge ID" : "Estimate / actual matching key"}<input name="matchingKey" className={input} required={kind === "estimate"} defaultValue={initial?.matchingKey} /></label> : null}
          {stripeIncome ? <>
            <label className="text-sm font-semibold">{kind === "invoice" ? "Linked payment ID" : "Linked invoice ID"}<input name="related" className={input} required={kind === "credit"} defaultValue={initial?.related} /></label>
            <label className="text-sm font-semibold">Customer reference<input name="payer" className={input} defaultValue={initial?.payer} placeholder="cus_… or payer_…" /></label>
            <label className="text-sm font-semibold">Category<select name="category" className={input} defaultValue={initial?.category || "Uncategorised"}>{incomeCategories.map((item) => <option key={item}>{item}</option>)}</select></label>
          </> : null}
          {kind === "classification" ? <label className="text-sm font-semibold">Payer<select name="classification" className={input} defaultValue={initial?.classification || "unclassified"}><option value="unclassified">Unclassified</option><option value="external">External</option><option value="internal">Internal / founder</option></select></label> : null}
          {kind === "coverage" ? <label className="text-sm font-semibold">Confirmed scope<select name="related" className={input} defaultValue={initial?.related || "all"}><option value="all">Bills and payments</option><option value="expense">Bills only</option><option value="cash">Payments only</option></select></label> : null}
          <label className="text-sm font-semibold">Evidence reference<input name="evidence" className={input} required maxLength={240} defaultValue={initial?.evidence} placeholder="Statement, invoice or decision reference" /></label>
        </>}
      </fieldset>
      {error ? <p role="alert" className="mt-3 text-sm text-red-800">{error}</p> : null}
      <button disabled={busy} className="mt-4 min-h-11 rounded-md bg-sea px-4 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-50">{busy ? "Working…" : importing ? "Import records" : "Save record"}</button>
    </form>
  </Card>;
}
