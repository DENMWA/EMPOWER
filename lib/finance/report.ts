import { expenseAmounts, monthRange, recordKey, type Balance, type Classification, type DateRange, type IncomeCategory, type Invoice, type ManualRecord, type StripeSnapshot, suppliers } from "./model";

export type FinanceRow = {
  id: string; date: string; kind: string; service: string; source: string;
  amount: number | null; gst?: number | null; classification?: Classification; note?: string;
  related?: string; payer?: string; manual?: ManualRecord; groups: string[];
};

type Totals = {
  invoiced: number; credits: number; revenue: number; cost: number; result: number; gst: number; costGst: number;
  collected: number; refunds: number; fees: number; providers: number; deposits: number; bankReceipts: number; supplierPaid: number; cash: number;
  estimates: number; budget: number; founderTime: number;
};

const dayMs = 86_400_000;
const day = (value: string) => Date.parse(`${value}T00:00:00Z`) / dayMs;
const inside = (date: string, range: DateRange) => date >= range.start && date <= range.end;
const overlaps = (start: string, end: string, range: DateRange) => start <= range.end && end >= range.start;
const audOnly = (amount: number, currency: string) => currency.toUpperCase() === "AUD" ? amount : null;
const sourceMoney = (amount: number, currency: string) => `${amount} ${currency.toUpperCase()} minor units`;
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

function prorate(amount: number, start: string, end: string, range: DateRange) {
  if (!overlaps(start, end, range)) return 0;
  const first = day(start);
  const length = day(end) - first + 1;
  const from = Math.max(0, day(range.start) - first);
  const to = Math.min(length, day(range.end) - first + 1);
  const rounded = (days: number) => Number((BigInt(Math.abs(amount)) * BigInt(days) + BigInt(Math.floor(length / 2))) / BigInt(length));
  return Math.sign(amount) * (rounded(to) - rounded(from));
}

export function buildFinanceReport(range: DateRange, today: string, snapshot: StripeSnapshot | null, manual: ManualRecord[], syncError = "") {
  const issues = new Set<string>();
  const rows: FinanceRow[] = [];
  const costs: Record<string, number> = {};
  const income: Partial<Record<IncomeCategory, number>> = {};
  const totals: Totals = {
    invoiced: 0, credits: 0, revenue: 0, cost: 0, result: 0, gst: 0, costGst: 0,
    collected: 0, refunds: 0, fees: 0, providers: 0, deposits: 0, bankReceipts: 0, supplierPaid: 0, cash: 0,
    estimates: 0, budget: 0, founderTime: 0
  };
  const monthKeys: Array<{ month: string; income: number; cost: number }> = [];
  for (let month = monthRange(range.start); month.start <= range.end; month = monthRange(month.start, 1)) {
    monthKeys.push({ month: month.start.slice(0, 7), income: 0, cost: 0 });
  }
  const months = new Map(monthKeys.map((month) => [month.month, month]));
  const effectiveEnd = range.end < today ? range.end : today;
  const scope = { start: range.start, end: effectiveEnd };
  const covered = (service: string, bucket: string) => {
    if (scope.start > scope.end) return false;
    let through = day(scope.start) - 1;
    for (const entry of manual.filter((m) => m.kind === "coverage" && m.service === service && (m.related === bucket || m.related === "all")).sort((a, b) => a.date.localeCompare(b.date))) {
      if (day(entry.date) > through + 1) break;
      through = Math.max(through, day(entry.periodEnd!));
    }
    return through >= day(scope.end);
  };
  const synced = Boolean(snapshot && snapshot.startedAt <= scope.start && snapshot.throughDate >= scope.end && !syncError && !snapshot.warnings.length);
  const stripeCoverage = synced || covered("Stripe", "all");
  if (!stripeCoverage) issues.add(syncError || (snapshot ? "Stripe coverage is incomplete for these dates." : "Stripe sync has no recorded data. Import source records or connect Stripe."));
  snapshot?.warnings.forEach((warning) => issues.add(warning));
  const coverage = suppliers.filter((supplier) => supplier !== "Stripe fees").map((supplier) => ({
    supplier, entered: manual.filter((item) => item.service === supplier && item.kind === "expense" &&
      (overlaps(item.date, item.periodEnd!, range) || Boolean(item.settlementDate && inside(item.settlementDate, range)))).length,
    billsConfirmed: covered(supplier, "expense"), paymentsConfirmed: covered(supplier, "cash")
  }));
  const operatingGaps = new Set<string>();
  const cashGaps = new Set<string>();
  const revenueGaps = new Set<string>();
  const addRevenue = (date: string, amount: number, category?: IncomeCategory) => {
    const month = months.get(date.slice(0, 7));
    if (month) month.income += amount;
    if (category) income[category] = (income[category] ?? 0) + amount;
  };
  const addCost = (date: string, end: string, amount: number, service: string) => {
    const selected = prorate(amount, date, end, range);
    totals.cost += selected;
    costs[service] = (costs[service] ?? 0) + selected;
    for (const month of monthKeys) {
      const monthDates = monthRange(`${month.month}-01`);
      month.cost += prorate(amount, date, end, { start: monthDates.start < range.start ? range.start : monthDates.start, end: monthDates.end > range.end ? range.end : monthDates.end });
    }
  };
  const classifications = new Map(manual.filter((entry) => entry.kind === "classification").map((entry) => [entry.ref, entry.classification!]));
  const classify = (...ids: Array<string | undefined>) => {
    const assigned = new Set(ids.flatMap((id) => id && classifications.has(id) ? [classifications.get(id)!] : []));
    if (assigned.has("internal")) return "internal";
    return assigned.size === 1 && assigned.has("external") ? "external" : "unclassified";
  };
  const stripeInvoices = new Map((snapshot?.invoices ?? []).map((row) => [row.id, row]));
  const stripeCredits = new Map((snapshot?.credits ?? []).map((row) => [row.id, row]));
  const balance = snapshot?.balance ?? [];
  const stripePayouts = new Map((snapshot?.payouts ?? []).map((row) => [row.id, row]));
  const linkedRefunds = new Map<string, number | null>();
  const recordedPayers = new Set<string>();
  const adjustments = (id: string, date: string, gross: number | null, gst: number | null, classification: Classification, kind: string, source: string, related?: string, entry?: ManualRecord) => {
    if (!inside(date, range)) return;
    const amount = gross === null || gst === null ? null : gross - gst;
    if (classification === "external") {
      if (amount === null) operatingGaps.add("An adjustment needs its GST or AUD amount.");
      else {
        totals.credits -= amount;
        totals.gst -= gst!;
        addRevenue(date, -amount);
      }
    } else if (classification === "unclassified" && gross !== 0) operatingGaps.add("Classify unclassified Stripe income and adjustments.");
    rows.push({ id, date, kind, service: "Stripe", source, amount: amount === null ? null : -amount, gst: gst === null ? null : -gst, classification, related, manual: entry, groups: ["revenue"] });
  };
  const openingInvoices: Invoice[] = [
    ...stripeInvoices.values(),
    ...manual.filter((m) => m.kind === "invoice" && !stripeInvoices.has(m.ref)).map((m) => ({
      id: m.ref, payer: m.payer ?? "", date: m.date, amount: m.amount!, currency: m.currency!, gst: m.gst ?? null,
      category: m.category ?? "Uncategorised", status: "manual", recurring: m.category === "Subscription"
    }))
  ];
  const invoicesById = new Map(openingInvoices.map((invoice) => [invoice.id, invoice]));
  const manualIncome = new Map(manual.filter((m) => m.kind === "invoice" || m.kind === "credit" || m.kind === "refund").map((m) => [m.ref, m]));
  for (const invoice of openingInvoices) {
    const entry = manualIncome.get(invoice.id);
    const classification = classify(invoice.id, invoice.payer, entry?.related);
    const amounts = entry && invoice.currency !== "AUD" ? expenseAmounts(entry) : null;
    const gross = audOnly(invoice.amount, invoice.currency) ?? amounts?.full ?? null;
    const gst = (invoice.gst === null ? null : audOnly(invoice.gst, invoice.currency) ?? amounts?.gst ?? null) ?? (entry ? expenseAmounts(entry).gst : null);
    const ex = gross === null || gst === null ? null : gross - gst;
    if (inside(invoice.date, range)) {
      if (classification === "external") {
        if (ex === null) operatingGaps.add("An external invoice needs its GST or AUD amount.");
        else {
          totals.invoiced += ex;
          totals.gst += gst!;
          addRevenue(invoice.date, ex);
          const breakdown = "parts" in invoice && invoice.parts && sum(invoice.parts.map((part) => part.exTax)) === ex ? invoice.parts : [{ category: invoice.category, exTax: ex }];
          for (const part of breakdown) income[part.category] = (income[part.category] ?? 0) + part.exTax;
        }
      } else if (classification === "unclassified" && invoice.amount > 0) operatingGaps.add("Classify unclassified Stripe income and adjustments.");
      rows.push({ id: invoice.id, date: invoice.date, kind: "Invoice", service: invoice.category, source: stripeInvoices.has(invoice.id) ? "Stripe" : "Manual", amount: ex, gst, classification, payer: invoice.payer, note: `${invoice.status} · ${sourceMoney(invoice.amount, invoice.currency)}`, manual: entry, groups: ["revenue"] });
      if (invoice.outsideStripe && !manual.some((m) => m.kind === "collection" && m.outsideStripe && m.related === invoice.id)) {
        cashGaps.add("Record and confirm invoice payments made outside Stripe.");
      }
    }
    if (invoice.voidDate) adjustments(`${invoice.id}:void`, invoice.voidDate, gross, gst, classification, "Voided invoice", "Stripe", invoice.id);
  }
  for (const credit of stripeCredits.values()) {
    for (const item of credit.refunds) {
      const previous = linkedRefunds.get(item.id);
      linkedRefunds.set(item.id, previous === null || item.amount === null ? null : (previous ?? 0) + item.amount);
    }
    const override = manualIncome.get(credit.id);
    const converted = override ? expenseAmounts(override) : null;
    const amount = audOnly(credit.amount, credit.currency) ?? converted?.full ?? null;
    const gst = (credit.gst === null ? null : audOnly(credit.gst, credit.currency)) ?? converted?.gst ?? null;
    const classification = classify(credit.invoice, credit.payer || invoicesById.get(credit.invoice)?.payer);
    adjustments(credit.id, credit.date, amount, gst, classification, "Credit note", "Stripe", credit.invoice, override);
    if (credit.voidDate) adjustments(`${credit.id}:void`, credit.voidDate, amount === null ? null : -amount, gst === null ? null : -gst, classification, "Voided credit", "Stripe", credit.invoice);
  }
  for (const entry of manual.filter((m) => m.kind === "credit")) {
    if (entry.matchingKey && !stripeCredits.has(entry.ref)) linkedRefunds.set(entry.matchingKey, null);
    if (stripeCredits.has(entry.ref)) continue;
    const amount = expenseAmounts(entry);
    adjustments(entry.ref, entry.date, amount.full, amount.gst, classify(entry.related, entry.payer || invoicesById.get(entry.related ?? "")?.payer), "Credit note", "Manual", entry.related, entry);
  }
  const balanceSources = new Set(balance.map((transaction) => transaction.source));
  const reconcile = (transaction: Balance) => {
    if (!inside(transaction.date, range)) return;
    const { date, id, type, source } = transaction;
    const manualInvoice = manual.find((entry) => entry.kind === "invoice" && entry.related === source);
    const invoiceId = transaction.invoice || manualInvoice?.ref;
    const classification = classify(invoiceId, source, transaction.payer || manualInvoice?.payer);
    const amount = audOnly(transaction.amount, transaction.currency);
    const fee = audOnly(transaction.fee, transaction.currency);
    let cost = fee ?? 0;
    if (type === "fee" || type === "network_cost") cost -= amount ?? 0;
    if (cost || (fee === null && (transaction.fee || type === "fee" || type === "network_cost"))) {
      const manualFee = manual.find((m) => m.kind === "fee" && m.ref === id);
      const audCost = fee === null ? manualFee ? expenseAmounts(manualFee).full : null : cost;
      const gst = manualFee ? expenseAmounts(manualFee).gst : null;
      if (audCost === null) operatingGaps.add("A Stripe fee needs an AUD amount.");
      else {
        totals.fees += audCost;
        const netCost = audCost - (gst ?? 0);
        totals.costGst += gst ?? 0;
        addCost(date, date, netCost, "Stripe fees");
        if (gst === null && audCost) operatingGaps.add("GST is unconfirmed for one or more Stripe fees.");
      }
      rows.push({ id: `${id}:fee`, date, kind: "Processing fee", service: "Stripe fees", source: "Stripe", amount: audCost, gst, classification, manual: manualFee, note: sourceMoney(transaction.fee - (type === "fee" || type === "network_cost" ? transaction.amount : 0), transaction.currency), groups: ["cost"] });
    }
    if (type === "charge" || type === "payment") {
      const invoice = invoicesById.get(invoiceId ?? "");
      const payer = transaction.payer || invoice?.payer;
      const hasInvoice = Boolean(invoice);
      if (classification === "external") {
        if (amount === null) operatingGaps.add("An external payment needs an AUD value.");
        else {
          totals.collected += amount;
          if (amount > 0 && (invoice?.recurring || transaction.recurring) && payer) recordedPayers.add(invoice?.provider || payer);
        }
        if (!hasInvoice || transaction.ambiguous) operatingGaps.add("An external payment needs a confirmed invoice link or a manual income record.");
      } else if (classification === "unclassified") operatingGaps.add("Classify unclassified Stripe income and adjustments.");
      rows.push({ id, date, kind: "Payment collected", service: transaction.category ?? "Stripe", source: "Stripe", amount, classification, related: invoiceId, payer, note: source, groups: ["collection"] });
    }
    if (["refund", "chargeback", "dispute", "dispute_reversal", "refund_failure"].includes(type)) {
      const refundEntry = manualIncome.get(source);
      if (classification === "external" && amount !== null) totals.refunds -= amount;
      rows.push({ id, date, kind: type.replaceAll("_", " "), service: "Stripe", source: "Stripe", amount, classification, related: transaction.invoice, note: source, groups: ["collection"] });
      if (type === "refund" || type === "refund_failure") {
        const linked = linkedRefunds.get(source);
        if (linked === null || (linked !== undefined && linked >= Math.abs(transaction.originalAmount ?? transaction.amount))) return;
        const manualAmounts = refundEntry ? expenseAmounts(refundEntry) : null;
        if (linked !== undefined && !refundEntry) operatingGaps.add("A partially linked refund needs a documented adjustment for the uncovered amount.");
        adjustments(`${id}:reversal`, date, manualAmounts?.full ?? (linked === undefined && amount !== null ? -amount : null), manualAmounts?.gst ?? null, classification, "Refund adjustment", "Stripe", transaction.invoice, refundEntry);
      } else {
        const evidence = manualIncome.get(id) || refundEntry;
        const documented = evidence ? expenseAmounts(evidence) : null;
        const gross = amount === null ? documented?.full ?? null : Math.abs(amount);
        const direction = amount !== null && amount > 0 ? -1 : 1;
        adjustments(`${id}:dispute`, date, gross === null ? null : direction * gross, documented?.gst == null ? null : direction * documented.gst, classification, "Dispute adjustment", "Stripe", invoiceId, evidence);
      }
    }
  };
  balance.forEach(reconcile);
  for (const entry of manual) {
    if (entry.kind === "classification" || entry.kind === "coverage" || entry.kind === "invoice" || entry.kind === "credit" || entry.kind === "payout" || entry.kind === "bank_confirmation") continue;
    const { date, settlementDate, periodEnd = date, kind, service, ref } = entry;
    if (!overlaps(date, periodEnd, range) && !(settlementDate && inside(settlementDate, range))) continue;
    const amounts = expenseAmounts(entry);
    const id = recordKey(entry);
    if (kind === "refund") {
      if (balanceSources.has(ref) || balance.some((row) => row.id === ref)) continue;
      const classification = classify(entry.related, entry.payer || invoicesById.get(entry.related ?? "")?.payer);
      if (classification === "external" && amounts.full !== null && inside(date, range)) totals.refunds += amounts.full;
      if (linkedRefunds.has(ref)) continue;
      adjustments(id, date, amounts.full, amounts.gst, classification, "Refund adjustment", "Manual", entry.related, entry);
    } else if (kind === "collection") {
      if (balanceSources.has(ref) || (entry.matchingKey && balanceSources.has(entry.matchingKey))) continue;
      const classification = classify(entry.related, ref, entry.payer || invoicesById.get(entry.related ?? "")?.payer);
      if (classification === "unclassified") operatingGaps.add("Classify unclassified Stripe income and adjustments.");
      if (classification === "external" && inside(date, range)) {
        if (amounts.full === null) operatingGaps.add("An external payment needs an AUD value.");
        else {
          totals.collected += amounts.full;
          const payer = entry.payer || invoicesById.get(entry.related ?? "")?.payer;
          if (amounts.full > 0 && payer && (entry.category === "Subscription" || invoicesById.get(entry.related ?? "")?.recurring)) recordedPayers.add(payer);
        }
      }
      if (inside(date, range)) rows.push({ id, date, kind: "Payment collected", service, amount: amounts.full, source: "Manual", classification, related: entry.related, payer: entry.payer, manual: entry, groups: ["collection"] });
      if (entry.outsideStripe && settlementDate && inside(settlementDate, range)) {
        const actual = entry.currency === "AUD" || entry.aud !== undefined ? amounts.full : null;
        if (actual === null) cashGaps.add("An outside-Stripe receipt needs its actual AUD settlement.");
        else totals.bankReceipts += actual;
        rows.push({ id: `${id}:cash`, date: settlementDate, kind: "Bank receipt", service, amount: actual, source: "Manual", classification, related: entry.related, manual: entry, groups: ["cash"] });
      }
    } else if (kind === "expense" || kind === "fee") {
      if (kind === "fee" && balance.some((row) => row.id === ref)) continue;
      const costService = kind === "fee" ? "Stripe fees" : service;
      const inOperating = overlaps(date, periodEnd, range);
      if (inOperating && entry.allocation !== "excluded") {
        if (amounts.net === null) operatingGaps.add("A supplier cost needs an AUD settlement or documented FX rate.");
        else {
          totals.costGst += prorate(amounts.gst ?? 0, date, periodEnd, range);
          addCost(date, periodEnd, amounts.net, costService);
          if (amounts.gst === null) operatingGaps.add("Some supplier GST amounts are unconfirmed.");
          if (kind === "fee") totals.fees += amounts.net;
        }
      }
      const inCash = kind === "expense" && settlementDate && inside(settlementDate, range) && entry.allocation !== "excluded";
      if (inCash) {
        if (amounts.allocated === null || (entry.currency !== "AUD" && entry.aud === undefined)) cashGaps.add("A foreign supplier payment needs its actual AUD settlement.");
        else totals.supplierPaid += amounts.allocated;
        rows.push({ id: `${id}:cash`, date: settlementDate, kind: "Supplier payment", service, amount: entry.currency === "AUD" || entry.aud !== undefined ? amounts.allocated : null, source: "Manual", manual: entry, groups: ["cash"] });
      }
      if (inOperating) rows.push({ id, date, kind: entry.allocation === "excluded" ? "Excluded expense" : "Expense", service: costService, source: "Manual", amount: amounts.net === null ? null : prorate(amounts.net, date, periodEnd, range), gst: amounts.gst === null ? null : prorate(amounts.gst, date, periodEnd, range), manual: entry, groups: ["cost", costService] });
    } else {
      const reconciled = kind === "estimate" && manual.some((actual) => actual.kind === "expense" && actual.service === service && actual.matchingKey === entry.matchingKey && actual.allocation !== "excluded");
      const amount = amounts.allocated === null ? null : prorate(amounts.allocated, date, periodEnd, range);
      if (!reconciled && amount !== null) {
        if (kind === "estimate") totals.estimates += amount;
        if (kind === "budget") totals.budget += amount;
        if (kind === "founder_time") totals.founderTime += amount;
      }
      rows.push({ id, date, kind: reconciled ? "Reconciled estimate" : kind.replaceAll("_", " "), service, source: "Manual", amount, manual: entry, groups: ["planning"] });
    }
  }
  const bankConfirmations = new Map(manual.filter((m) => m.kind === "bank_confirmation").map((m) => [m.ref, m]));
  const payoutInputs = [
    ...stripePayouts.values(),
    ...manual.filter((m) => m.kind === "payout" && !stripePayouts.has(m.ref)).map((m) => ({
      id: m.ref, date: m.date, amount: m.amount!, currency: m.currency!, status: "manual", transactions: null
    }))
  ];
  const transactionsById = new Map(balance.map((tx) => [tx.id, tx]));
  const payouts = payoutInputs.flatMap((payout) => {
    const imported = manual.find((m) => m.kind === "payout" && m.ref === payout.id);
    const bank = bankConfirmations.get(payout.id);
    const validStatus = ["paid", "manual", "in_transit", "pending"].includes(payout.status);
    const confirmedDate = validStatus ? bank?.settlementDate || imported?.settlementDate : undefined;
    const date = confirmedDate ?? payout.date;
    if (!inside(date, range)) return [];
    const amount = audOnly(payout.amount, payout.currency) ?? (imported?.aud ?? null);
    const transactions = payout.transactions?.map((id) => transactionsById.get(id)).filter((row): row is Balance => Boolean(row)) ?? null;
    const stripeDetail = transactions && transactions.length === payout.transactions?.length && transactions.every((row) => row.currency.toUpperCase() === "AUD") ? {
      gross: sum(transactions.filter((row) => row.type === "charge" || row.type === "payment").map((row) => row.amount)),
      refunds: sum(transactions.filter((row) => row.type === "refund" || row.type === "refund_failure").map((row) => -row.amount)),
      fees: sum(transactions.map((row) => row.fee - (row.type === "fee" || row.type === "network_cost" ? row.amount : 0))),
      adjustments: sum(transactions.filter((row) => !["charge", "payment", "refund", "refund_failure", "fee", "network_cost"].includes(row.type)).map((row) => row.amount)),
      net: sum(transactions.map((row) => row.net))
    } : null;
    const detail = stripeDetail ?? (imported?.currency === "AUD" && imported.payoutBreakdown ? { ...imported.payoutBreakdown, net: imported.amount! } : null);
    if (confirmedDate && amount !== null) totals.deposits += amount;
    if (validStatus && !confirmedDate) cashGaps.add("One or more Stripe deposits are awaiting bank confirmation.");
    if (validStatus && amount === null) cashGaps.add("A payout needs its actual AUD settlement.");
    if (validStatus && !detail) cashGaps.add("Some payouts have no transaction breakdown.");
    if (detail && amount !== null && detail.net !== amount) cashGaps.add("A Stripe payout breakdown does not match its net amount.");
    rows.push({ id: payout.id, date, kind: "Stripe deposit", service: "Stripe", source: stripePayouts.has(payout.id) ? "Stripe" : "Manual", amount, note: confirmedDate ? "Bank confirmed" : `${payout.status} · bank date unconfirmed`, manual: imported, groups: ["cash"] });
    return [{ ...payout, amountAud: amount, confirmedDate, bankEvidence: bank?.evidence || imported?.evidence, detail, transactionRows: transactions }];
  });
  for (const entry of bankConfirmations.values()) {
    if (!payoutInputs.some((payout) => payout.id === entry.ref) && entry.settlementDate && inside(entry.settlementDate, range)) cashGaps.add("A bank confirmation needs its payout record.");
  }
  totals.revenue = totals.invoiced + totals.credits;
  totals.result = totals.revenue - totals.cost;
  totals.cash = totals.deposits + totals.bankReceipts - totals.supplierPaid;
  totals.providers = recordedPayers.size;
  for (const message of operatingGaps) if (/external|adjustment|unclassified|refund|chargeback/i.test(message)) revenueGaps.add(message);
  const revenueComplete = stripeCoverage && revenueGaps.size === 0;
  const operatingComplete = stripeCoverage && coverage.every((item) => item.billsConfirmed) && operatingGaps.size === 0;
  const cashComplete = stripeCoverage && coverage.every((item) => item.paymentsConfirmed) && cashGaps.size === 0;
  return {
    totals, costs, income, months: monthKeys, payouts, rows: rows.sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id)),
    coverage, revenueComplete, operatingComplete, cashComplete, stripeCoverage, lastSuccess: snapshot?.lastSuccess ?? null,
    issues: [...new Set([...issues, ...operatingGaps, ...cashGaps])],
    unclassified: rows.filter((row) => row.classification === "unclassified" && row.amount !== 0 && ["Invoice", "Payment collected", "Credit note", "Refund adjustment", "Dispute adjustment"].includes(row.kind)).length
  };
}

export type FinanceReport = ReturnType<typeof buildFinanceReport>;
