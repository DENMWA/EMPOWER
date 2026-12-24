// Read-only, single-agreement/week pilot. No claim, payroll or invoice writes.
export type SilClaimingMethod = "unknown" | "weekly" | "hourly";
type Amount = number | null;

export function numericInput(value: string): Amount {
  if (!value.trim()) return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function money(value: number): number { return Math.round(value * 100) / 100; }
function known(value: Amount): value is number {
  return value !== null && Number.isFinite(value) && value >= 0;
}
function dateValue(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(value + "T00:00:00Z");
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? date : null;
}
export function weekEnd(start: string): string | null {
  const date = dateValue(start);
  if (!date) return null;
  date.setUTCDate(date.getUTCDate() + 6);
  return date.toISOString().slice(0, 10);
}

export function reconcileSilWeek(input: {
  method: SilClaimingMethod; weekStart: string; agreementStart: string; agreementEnd: string;
  agreedRate: Amount; plannedSupportHours: Amount; verifiedSupportHours: Amount;
  plannedEligibleUnits: Amount; verifiedEligibleUnits: Amount;
  plannedLabourCost: Amount; actualLabourCost: Amount;
}) {
  const end = weekEnd(input.weekStart);
  const fullWeek = Boolean(end && dateValue(input.agreementStart)
    && input.weekStart >= input.agreementStart
    && (!input.agreementEnd || (dateValue(input.agreementEnd) && end <= input.agreementEnd)));
  const careGap = known(input.plannedSupportHours) && known(input.verifiedSupportHours)
    ? money(input.plannedSupportHours - input.verifiedSupportHours) : null;
  const labourVariance = known(input.plannedLabourCost) && known(input.actualLabourCost)
    ? money(input.actualLabourCost - input.plannedLabourCost) : null;
  let forecast: Amount = null;
  let verifiedValue: Amount = null;
  if (fullWeek && known(input.agreedRate) && input.agreedRate > 0) {
    // The bundled reference is once per agreed week, never one unit per shift.
    if (input.method === "weekly") forecast = money(input.agreedRate);
    if (input.method === "hourly") {
      if (known(input.plannedEligibleUnits)) forecast = money(input.plannedEligibleUnits * input.agreedRate);
      if (known(input.verifiedEligibleUnits)) verifiedValue = money(input.verifiedEligibleUnits * input.agreedRate);
    }
  }
  return { fullWeek, forecast, verifiedValue, careGap, labourVariance };
}

type Item = { id: string; participantId: string; serviceAgreementId: string; status: string };
type Invoice = { id: string; participantId: string; status: string; paymentStatus: string };
type Line = { id: string; invoiceId: string; participantId: string; serviceAgreementId: string; serviceAgreementItemId: string; serviceDate: string; amount: number; approvalStatus: string };

// All labels describe internal records, never NDIA balance or settlement.
// Unlinked lines are not silently assigned based on price source or support code.
export function summarizeSilInvoiceRecords(input: {
  participantId: string; agreementId: string; start: string;
  items: readonly Item[]; invoices: readonly Invoice[]; lines: readonly Line[];
}) {
  const totals = { approvedLinked: 0, approvedUnallocated: 0, draft: 0, review: 0, voided: 0, markedPaid: 0, unresolved: 0 };
  const end = weekEnd(input.start);
  if (!end) return totals;
  const itemIds = new Set(input.items.filter(i => i.participantId === input.participantId && i.serviceAgreementId === input.agreementId && i.status === "active").map(i => i.id));
  const invoices = new Map(input.invoices.filter(i => i.participantId === input.participantId).map(i => [i.id, i]));
  const seen = new Set<string>();
  for (const line of input.lines) {
    if (line.participantId !== input.participantId || line.serviceAgreementId !== input.agreementId || line.serviceDate < input.start || line.serviceDate > end) continue;
    if (!dateValue(line.serviceDate) || !Number.isFinite(line.amount) || line.amount < 0 || seen.has(line.id)) { totals.unresolved++; continue; }
    seen.add(line.id);
    const invoice = invoices.get(line.invoiceId);
    if (!invoice) { totals.unresolved++; continue; }
    if (invoice.status === "void") totals.voided += line.amount;
    else if (invoice.status === "review_required" || line.approvalStatus === "needs_correction") totals.review += line.amount;
    else if (invoice.status === "draft" || line.approvalStatus === "draft") totals.draft += line.amount;
    else if (["approved", "sent", "paid"].includes(invoice.status) && line.approvalStatus === "approved") {
      if (itemIds.has(line.serviceAgreementItemId)) totals.approvedLinked += line.amount;
      else totals.approvedUnallocated += line.amount;
      if (invoice.status === "paid" && invoice.paymentStatus === "paid") totals.markedPaid += line.amount;
    } else totals.unresolved++;
  }
  return Object.fromEntries(Object.entries(totals).map(([key, value]) => [key, money(value)])) as typeof totals;
}
