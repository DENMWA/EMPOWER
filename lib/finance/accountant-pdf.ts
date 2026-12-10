import { assemblePdf, wrapPdfText } from "@/lib/invoice-pdf";
import { known, type ExportReport } from "./accountant-csv";

const ink = "0.09 0.13 0.17";
const muted = "0.33 0.39 0.45";
const teal = "0.06 0.46 0.43";
const mist = "0.94 0.98 0.97";
const slate = "0.95 0.96 0.97";
const white = "1 1 1";
const left = 42;
const right = 553;
const width = right - left;
const currency = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD", currencyDisplay: "narrowSymbol" });
const reportDate = new Intl.DateTimeFormat("en-AU", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const date = (value: string) => reportDate.format(new Date(value + "T00:00:00Z"));

function escapeText(value: string) {
  return value.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^\x20-\x7e]/g, " ").replace(/[\\()]/g, "\\$&");
}

function money(value: number, complete = true) {
  const amount = known(value, complete);
  return amount === null ? "Pending" : currency.format(amount);
}

export function buildAccountantPdf(report: ExportReport) {
  const { totals, operatingComplete, revenueComplete, cashComplete } = report;
  const pages: string[][] = [];
  const draw = (command: string) => pages[pages.length - 1].push(command);
  const text = (value: string, x: number, y: number, size = 10, bold = false, colour = ink) =>
    draw(`q ${colour} rg BT /${bold ? "F2" : "F1"} ${size} Tf ${x} ${y} Td (${escapeText(value)}) Tj ET Q`);
  const fill = (x: number, y: number, w: number, h: number, colour: string) =>
    draw(`q ${colour} rg ${x} ${y} ${w} ${h} re f Q`);
  const rule = (y: number) => fill(left, y, width, 0.6, "0.84 0.88 0.89");
  const span = `${date(report.range.start)} to ${date(report.range.end)}`;
  const complete = (value: boolean) => value ? "Confirmed" : "Unconfirmed";
  const open = (heading: string) => {
    pages.push([]);
    fill(0, 834, 595.28, 7.89, teal);
    // The teal E and wordmark match the public EmpowerNotes brand.
    draw(`q ${teal} rg 48 768 m 69 768 l 72.3 768 75 770.7 75 774 c 75 795 l 75 798.3 72.3 801 69 801 c 48 801 l 44.7 801 42 798.3 42 795 c 42 774 l 42 770.7 44.7 768 48 768 c h f Q`);
    text("E", 52, 778, 18, true, white);
    text("EmpowerNotes", 85, 779, 17, true);
    text("PRIVATE FINANCE  /  AUD", 423, 781, 9, true, teal);
    rule(755);
    text(heading, left, 717, 27, true);
    text(`${span} | Australia/Sydney | As at ${date(report.today)}`, left, 695, 10, false, muted);
  };

  open("Finance report");
  const summary = (x: number, y: number, label: string, value: number, confirmed: boolean) => {
    fill(x, y, 249, 66, mist);
    text(label, x + 12, y + 47, 10, true);
    text(money(value, confirmed), x + 12, y + 23, 21, true, teal);
    text(confirmed ? "Coverage confirmed" : "Incomplete - recorded amounts only", x + 12, y + 7, 8, false, muted);
  };
  summary(left, 612, "External revenue (ex GST)", totals.revenue, revenueComplete);
  summary(304, 612, "Operating costs", totals.cost, operatingComplete);
  summary(left, 535, "Operating result before income tax", totals.result, revenueComplete && operatingComplete);
  summary(304, 535, "Net cash movement", totals.cash, cashComplete);

  text("Operating costs by service", left, 503, 15, true);
  text("EmpowerNotes share for the selected period. GST is excluded where known.", left, 485, 9, false, muted);
  fill(left, 450, width, 22, slate);
  text("Service", left + 8, 458, 9, true);
  text("Amount (AUD)", 444, 458, 9, true);
  const costs = Object.entries(report.costs).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  let y = 437;
  costs.forEach(([service, amount]) => {
    text(service, left + 8, y);
    text(money(amount), 444, y, 10, true);
    rule(y - 7);
    y -= 22;
  });
  if (!costs.length) {
    text(operatingComplete ? "No costs recorded for this period." : "No costs confirmed for this period.", left + 8, y, 10, false, muted);
    y -= 22;
  }
  text("Known GST", left, y - 11, 14, true);
  text(`Sales: ${money(totals.gst, revenueComplete)}`, left, y - 30, 10);
  text(`Costs: ${money(totals.costGst, operatingComplete)}`, 304, y - 30, 10);
  for (const [index, note] of [
    "Use the CSV for source references and allocation details. Keep the original invoices and bank statements.",
    "This report supports accountant review; it is not a tax return or BAS."
  ].entries()) text(note, left, y - 63 - index * 15, 9, false, muted);

  open("Reconciliation");
  const details = (x: number, heading: string, rows: Array<[string, number, boolean]>) => {
    text(heading, x, 658, 13, true);
    rows.forEach(([label, amount, confirmed], index) => {
      const row = 633 - index * 20;
      text(label, x, row, 9);
      text(money(amount, confirmed), x + 166, row, 9, true);
    });
  };
  details(left, "Operating and collection", [
    ["External invoices (ex GST)", totals.invoiced, revenueComplete],
    ["External credits (ex GST)", totals.credits, revenueComplete],
    ["External cash collected", totals.collected, revenueComplete],
    ["External refunds and chargebacks", totals.refunds, revenueComplete],
  ]);
  details(304, "Bank-confirmed cash", [
    ["Stripe deposits", totals.deposits, cashComplete],
    ["Other bank receipts", totals.bankReceipts, cashComplete],
    ["Supplier payments", totals.supplierPaid, cashComplete],
  ]);
  text("Stripe deposits are transfers, not revenue. Internal subscriptions are excluded from external revenue.", left, 546, 9, false, muted);
  rule(526);
  text("Source coverage", left, 504, 15, true);
  fill(left, 462, width, 22, slate);
  text("Source", left + 8, 470, 9, true);
  text("Bills or records", 234, 470, 9, true);
  text("Bank payments", 423, 470, 9, true);
  const coverage: Array<[string, string, string]> = [
    ["Stripe", complete(report.stripeCoverage), "See bank cash above"],
    ...report.coverage.map(({ supplier, entered, billsConfirmed, paymentsConfirmed }): [string, string, string] =>
      [supplier, `${entered} recorded - ${complete(billsConfirmed).toLowerCase()}`, complete(paymentsConfirmed)]),
  ];
  y = 449;
  coverage.forEach(([name, bills, payments]) => {
    text(name, left + 8, y, 9, true);
    text(bills, 234, y, 9);
    text(payments, 423, y, 9);
    rule(y - 7);
    y -= 22;
  });
  text("Reconciliation notes", left, y - 14, 13, true);
  y -= 36;
  if (!report.issues.length) text("No gaps flagged for the selected period.", left, y, 10, false, muted);
  for (const issue of report.issues) {
    const lines = wrapPdfText(issue, 88);
    lines.forEach((line, index) => {
      if (y < 65) { open("Reconciliation notes"); y = 658; }
      if (index === 0) text("-", left, y, 9, true, teal);
      text(line, left + 12, y, 9);
      y -= 15;
    });
    y -= 5;
  }
  const count = pages.length;
  pages.forEach((page, index) => {
    page.push(`q 0.84 0.88 0.89 rg ${left} 44 ${width} 0.6 re f Q`);
    page.push(`q ${muted} rg BT /F1 8 Tf ${left} 29 Td (EmpowerNotes | Accountant review) Tj ET Q`);
    page.push(`q ${muted} rg BT /F1 8 Tf 506 29 Td (Page ${index + 1} of ${count}) Tj ET Q`);
  });
  return assemblePdf(pages, report.today);
}
