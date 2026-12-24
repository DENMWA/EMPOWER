"use client";

import { useState } from "react";
import type { NativeBillingRecords, ServiceAgreement } from "@/lib/native-billing";
import type { RosterShift } from "@/lib/roster";
import { numericInput, reconcileSilWeek, summarizeSilInvoiceRecords, weekEnd, type SilClaimingMethod } from "@/lib/sil-reconciliation";

const aud = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" });
const dollars = (n: number | null) => n === null ? "Not established" : aud.format(n);
const hours = (n: number | null) => n === null ? "Not established" : `${n} h`;
const field = "w-full min-w-0 max-w-full min-h-11 rounded-md border border-slate-300 bg-white px-3 font-normal text-ink";

type Draft = {
  method: SilClaimingMethod; itemId: string; plannedHours: string; verifiedHours: string;
  plannedUnits: string; verifiedUnits: string; plannedCost: string; actualCost: string;
};
const emptyDraft: Draft = { method: "unknown", itemId: "", plannedHours: "", verifiedHours: "", plannedUnits: "", verifiedUnits: "", plannedCost: "", actualCost: "" };

export function SilReconciliationPilot({ agreement, records, rosterShifts }: { agreement: ServiceAgreement; records: NativeBillingRecords; rosterShifts: RosterShift[] }) {
  const [start, setStart] = useState(agreement.startDate);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const draft = drafts[start] || emptyDraft;
  const set = (patch: Partial<Draft>) => setDrafts(current => ({ ...current, [start]: { ...(current[start] || emptyDraft), ...patch } }));
  const end = weekEnd(start);
  const rosterRows = end ? rosterShifts.filter(s => s.participantId === agreement.participantId && s.shiftDate >= start && s.shiftDate <= end) : [];
  const cancelled = rosterRows.filter(s => s.status === "Cancelled" || s.status === "No Show").length;
  const items = records.agreementItems.filter(i => i.serviceAgreementId === agreement.id && i.participantId === agreement.participantId && i.status === "active"
    && ((draft.method === "weekly" && /^weeks?$/i.test(i.unitType.trim()) && (start >= "2026-07-01" ? i.supportItemNumber === "01_821_0138_1_1" : Boolean(end && end < "2026-07-01" && i.supportItemNumber === "01_821_0115_1_1")))
      || (draft.method === "hourly" && /^hours?$/i.test(i.unitType.trim()))));
  const item = items.find(i => i.id === draft.itemId);
  const result = reconcileSilWeek({
    method: draft.method, weekStart: start, agreementStart: agreement.startDate, agreementEnd: agreement.endDate,
    agreedRate: item?.agreedRate ?? null,
    plannedSupportHours: numericInput(draft.plannedHours), verifiedSupportHours: numericInput(draft.verifiedHours),
    plannedEligibleUnits: numericInput(draft.plannedUnits), verifiedEligibleUnits: numericInput(draft.verifiedUnits),
    plannedLabourCost: numericInput(draft.plannedCost), actualLabourCost: numericInput(draft.actualCost)
  });
  const invoices = summarizeSilInvoiceRecords({ participantId: agreement.participantId, agreementId: agreement.id, start, items: records.agreementItems, invoices: records.invoices, lines: records.invoiceLines });

  return <details className="rounded-md border border-slate-200 bg-white p-4">
    <summary className="cursor-pointer font-semibold text-ink">SIL weekly reconciliation (pilot)</summary>
    <div className="mt-4 space-y-4">
      <p className="text-sm text-slate-600">Review only, for this agreement and one week. Inputs are temporary; nothing is saved, invoiced or claimed. Confirm the regular SIL claiming method, not the invoice frequency.</p>
      <p className="text-sm font-semibold text-ink">{agreement.agreementName} · {agreement.participantName}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="grid min-w-0 gap-1 text-sm font-semibold">Week starting<input type="date" className={field} value={start} onChange={e => setStart(e.target.value)} /></label>
        <label className="grid min-w-0 gap-1 text-sm font-semibold">Regular SIL claiming method<select className={field} value={draft.method} onChange={e => set({ method: e.target.value as SilClaimingMethod, itemId: "", plannedUnits: "", verifiedUnits: "" })}>
          <option value="unknown">Not confirmed</option><option value="weekly">Weekly bundled SIL</option><option value="hourly">Hourly SIL</option>
        </select></label>
      </div>
      <p className="text-xs text-slate-600">Period ends {weekEnd(start) || "—"}. Choose a complete agreed week.</p>
      {!result.fullWeek && <p role="status" className="text-sm font-semibold text-amber-900">The chosen week is outside the agreement or spans its boundary. Forecast is withheld.</p>}
      {draft.method !== "unknown" && <label className="grid min-w-0 gap-1 text-sm font-semibold">Confirmed regular SIL agreement item
        <select className={field} value={draft.itemId} onChange={e => set({ itemId: e.target.value })}>
          <option value="">Select explicitly (no automatic match)</option>
          {items.map(i => <option key={i.id} value={i.id}>{i.supportItemNumber} · {i.supportItemName} · {aud.format(i.agreedRate)}/{i.unitType}</option>)}
        </select>
        {item && <span className="break-words text-xs font-normal text-slate-600">{item.supportItemNumber} · {item.supportItemName} · {aud.format(item.agreedRate)}/{item.unitType}</span>}
      </label>}
      <p className="text-sm text-slate-600">{rosterRows.length ? `${rosterRows.length} loaded participant roster records begin in this period (${cancelled} cancelled/no-show). These are scheduling records, not verified regular SIL delivery.` : "No participant roster records loaded for this period; support requirements are not established."}</p>
      <p className="text-xs text-slate-600">One regular SIL item only in this pilot. If different rates, irregular supports, or shared staffing apply, confirm eligible units separately; do not use worker hours as participant units. If an item is missing, leave it unresolved.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <NumberField label="Agreed planned participant support hours" value={draft.plannedHours} onChange={v => set({ plannedHours: v })} />
        <NumberField label="Verified participant support hours" value={draft.verifiedHours} onChange={v => set({ verifiedHours: v })} />
        {draft.method === "hourly" && <>
          <NumberField label="Planned eligible units for selected item" value={draft.plannedUnits} onChange={v => set({ plannedUnits: v })} />
          <NumberField label="Verified eligible units for selected item" value={draft.verifiedUnits} onChange={v => set({ verifiedUnits: v })} />
        </>}
        <NumberField label="Planned labour cost (AUD)" value={draft.plannedCost} onChange={v => set({ plannedCost: v })} />
        <NumberField label="Actual reviewed labour cost (AUD)" value={draft.actualCost} onChange={v => set({ actualCost: v })} />
      </div>
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        <Value label="Selected item forecast reference" value={dollars(result.forecast)} />
        <Value label="Verified hourly value (provisional)" value={draft.method === "weekly" ? "Not applicable to weekly bundle" : dollars(result.verifiedValue)} />
        <Value label="Planned minus verified care" value={hours(result.careGap)} />
        <Value label="Actual minus planned labour cost" value={dollars(result.labourVariance)} />
        <Value label="Claim eligibility / settlement" value="Not established" />
        <Value label="Realised margin" value="Not established" />
      </div>
      {result.careGap !== null && result.careGap !== 0 && <p role="status" className="text-sm font-semibold text-amber-900">Support discrepancy requires review; this is not automatically missed or claimable care.</p>}
      {end && <>
      <h3 className="font-semibold text-ink">Loaded invoice records for this agreement and period</h3>
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        <Value label="Approved and allocation-linked" value={dollars(invoices.approvedLinked)} />
        <Value label="Approved, awaiting allocation" value={dollars(invoices.approvedUnallocated)} />
        <Value label="Draft" value={dollars(invoices.draft)} />
        <Value label="Needs correction / review" value={dollars(invoices.review)} />
        <Value label="Voided" value={dollars(invoices.voided)} />
        <Value label="Marked paid (internal record)" value={dollars(invoices.markedPaid)} />
      </div>
      {!!invoices.unresolved && <p role="status" className="text-sm font-semibold text-amber-900">{invoices.unresolved} invoice line(s) require reconciliation; totals may be incomplete.</p>}
      <p className="text-xs text-slate-600">These are internal recorded invoice lines, not available NDIS funding for the participant, approval by NDIA or bank settlement. Marked paid is a subset, not additional revenue. No automatic allocation by support code. Missing records are not proof of zero actual spend.</p>
      </>}
    </div>
  </details>;
}

function NumberField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return <label className="grid min-w-0 gap-1 text-sm font-semibold">{label}<input className={field} type="number" min="0" step="0.01" value={value} onChange={e => onChange(e.target.value)} placeholder="Not established" /></label>;
}
function Value({ label, value }: { label: string; value: string }) {
  return <div className="rounded-md bg-slate-50 p-3 text-sm"><p className="text-slate-600">{label}</p><p className="mt-1 font-semibold text-ink">{value}</p></div>;
}
