import { expenseAmounts, minorDigits, type DateRange } from "./model";
import type { FinanceReport, FinanceRow } from "./report";

type Cell = string | number | null | undefined;
export type ExportReport = FinanceReport & { range: DateRange; today: string };

function cell(value: Cell) {
  if (value == null) return "";
  if (typeof value === "number") return String(value);
  const safe = /^[\s\uFEFF]*[=+\-@]|^[\t\r\n]/u.test(value) ? "'" + value : value;
  return `"${safe.replaceAll('"', '""')}"`;
}

function aud(amount: number | null | undefined) {
  return amount == null ? null : amount / 100;
}

function original(amount: number | undefined, currency: string | undefined) {
  return amount === undefined || !currency ? null : amount / 10 ** minorDigits(currency);
}

export function known(amount: number, complete: boolean) {
  return amount !== 0 || complete ? aud(amount) : null;
}

const coverageLabel = (complete: boolean) => complete ? "Confirmed" : "Incomplete - recorded amounts only";

function recordBasis(row: FinanceRow) {
  if (row.kind === "Stripe deposit") return "Transfer; not revenue";
  if (row.groups.includes("cash")) return "Bank cash";
  if (row.groups.includes("collection")) return "Collection or reversal; not invoiced revenue";
  if (row.kind === "Processing fee") return "Gross fee; GST shown separately when known";
  return "Ex GST in selected period where GST is known";
}

export function buildAccountantCsv(data: ExportReport) {
  const { totals, operatingComplete, revenueComplete, cashComplete, stripeCoverage } = data;
  const rows: Cell[][] = [
    ["EmpowerNotes - Finance report for accountant review"],
    ["Period from", data.range.start, "Period to", data.range.end, "Data as at", data.today],
    ["Reporting currency", "AUD", "Time zone", "Australia/Sydney"],
    ["Supporting report only. Reconcile to source invoices and bank statements before lodgment."],
    ["Blank amounts are unconfirmed or not applicable. Do not add source rows across operating, collection and cash views."],
    ["Stripe payouts are transfers, not revenue. Only bank-confirmed transactions contribute to net cash movement."],
    ["Internal and unclassified payments are not external revenue; incurred Stripe fees remain costs."],
    [],
    ["Summary", "Amount (AUD)", "Coverage"],
    ["External invoiced revenue before adjustments (ex GST)", known(totals.invoiced, revenueComplete), coverageLabel(revenueComplete)],
    ["External credits and adjustments (ex GST)", known(totals.credits, revenueComplete), coverageLabel(revenueComplete)],
    ["External revenue (ex GST)", known(totals.revenue, revenueComplete), coverageLabel(revenueComplete)],
    ["Operating costs per dashboard", known(totals.cost, operatingComplete), coverageLabel(operatingComplete)],
    ["Operating result before income tax", known(totals.result, revenueComplete && operatingComplete), coverageLabel(revenueComplete && operatingComplete)],
    ["Known sales GST", known(totals.gst, revenueComplete), coverageLabel(revenueComplete)],
    ["Known cost GST", known(totals.costGst, operatingComplete), coverageLabel(operatingComplete)],
    ["External cash collected (gross)", known(totals.collected, revenueComplete), coverageLabel(revenueComplete)],
    ["External refunds and chargebacks (gross)", known(totals.refunds, revenueComplete), coverageLabel(revenueComplete)],
    ["Bank-confirmed Stripe deposits", known(totals.deposits, cashComplete), coverageLabel(cashComplete)],
    ["Other bank receipts", known(totals.bankReceipts, cashComplete), coverageLabel(cashComplete)],
    ["Supplier payments", known(totals.supplierPaid, cashComplete), coverageLabel(cashComplete)],
    ["Net cash movement", known(totals.cash, cashComplete), coverageLabel(cashComplete)],
    [],
    ["Operating costs by service", "Amount (AUD)"],
    ...Object.entries(data.costs).sort(([a], [b]) => a.localeCompare(b)).map(([service, amount]) => [service, aud(amount)]),
    [],
    ["Source coverage", "Recorded bills", "Bill coverage", "Payment coverage"],
    ["Stripe", null, coverageLabel(stripeCoverage), coverageLabel(cashComplete)],
    ...data.coverage.map(({ supplier, entered, billsConfirmed, paymentsConfirmed }) => [supplier, entered, coverageLabel(billsConfirmed), coverageLabel(paymentsConfirmed)]),
    [],
    ["Reconciliation notes"],
    ...data.issues.map((issue) => [issue]),
    [],
    ["Record date", "Type", "Service", "Source", "Source reference", "Classification", "Basis", "Recorded amount (AUD)", "GST (AUD)", "Period start", "Period end", "Original currency", "Original amount", "Original GST", "EmpowerNotes share (%)", "Documented AUD per unit", "Bank settlement date", "Settlement status", "Full bill gross (AUD)", "Allocated bill gross (AUD)"],
  ];
  const payouts = new Map(data.payouts.map((payout) => [payout.id, payout]));
  for (const row of data.rows) {
    const manual = row.manual;
    if (row.groups.includes("planning") || manual?.allocation === "excluded") continue;
    const deposit = row.kind === "Stripe deposit" ? payouts.get(row.id) : undefined;
    const bankDate = deposit?.confirmedDate ?? (row.kind === "Expense" || row.groups.includes("cash") ? manual?.settlementDate : undefined);
    const share = manual?.allocation === "shared" ? (manual.shareBps ?? 0) / 100 : manual?.kind === "expense" ? 100 : null;
    const bill = manual?.kind === "expense" ? expenseAmounts(manual) : undefined;
    rows.push([
      row.date, row.kind, row.service, row.source, manual?.ref ?? row.id, row.classification, recordBasis(row),
      aud(row.amount), aud(row.gst), manual?.periodEnd ? manual.date : undefined, manual?.periodEnd, manual?.currency,
      original(manual?.amount, manual?.currency), original(manual?.gst, manual?.currency), share, manual?.fx, bankDate,
      bankDate ? "Bank confirmed" : deposit || manual?.kind === "expense" ? "Bank posting unconfirmed" : null,
      aud(bill?.full), aud(bill?.allocated),
    ]);
  }
  return "\uFEFF" + rows.map((row) => row.map(cell).join(",")).join("\r\n") + "\r\n";
}
