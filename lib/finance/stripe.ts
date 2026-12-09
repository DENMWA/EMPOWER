import { getTierForStripePrice, stripeFinanceRead } from "@/lib/stripe/server";
import { financeDate, monthRange, validDate, type Balance, type Credit, type IncomeCategory, type Invoice, type Payout, type StripeSnapshot } from "./model";

type StripeRef = string | { id: string } | null;
type StripeList<T> = { data: T[]; has_more: boolean };
type Tax = { amount: number; tax_rate_details?: { country?: string; tax_type?: string }; tax_rate?: { country?: string; tax_type?: string } | string };
type Line = {
  amount: number; description?: string; metadata?: Record<string, string>;
  amount_excluding_tax?: number; pricing?: { price_details?: { price?: StripeRef } };
  parent?: { type?: string }; discount_amounts?: Array<{ amount: number }>; taxes?: Tax[];
};
type StripeInvoice = {
  id: string; livemode: boolean; customer: StripeRef; created: number; status: string; total: number; currency: string;
  total_excluding_tax?: number | null; total_taxes?: Tax[]; billing_reason?: string; amount_paid_out_of_band?: number;
  status_transitions?: { finalized_at?: number; voided_at?: number }; lines?: StripeList<Line>;
};
type StripeCredit = {
  id: string; livemode: boolean; customer: StripeRef; invoice: StripeRef; created: number; total: number; currency: string;
  total_excluding_tax?: number; total_taxes?: Tax[]; tax_amounts?: Tax[]; status: string; voided_at?: number;
  refunds?: Array<{ refund?: StripeRef; amount_refunded?: number }>; refund?: StripeRef;
};
type StripeBalance = {
  id: string; source: StripeRef | StripeSource; created: number; amount: number; fee: number; net: number; currency: string;
  reporting_category: string; type: string;
};
type StripeSource = { id: string; customer?: StripeRef; invoice?: StripeRef; payment_intent?: StripeRef; charge?: StripeRef; amount?: number; currency?: string; livemode?: boolean };
type StripeInvoicePayment = { id: string; invoice: StripeRef; payment: { type: string; payment_intent?: StripeRef; charge?: StripeRef } };
type StripePayout = { id: string; livemode: boolean; amount: number; currency: string; status: string; arrival_date: number; automatic: boolean; reconciliation_status?: string };

const idOf = (ref?: StripeRef) => typeof ref === "string" ? ref : ref?.id ?? "";
const dateOf = (seconds: number) => financeDate(new Date(seconds * 1000));
const MAP_BATCH = 6;

async function get<T>(path: string) {
  const result = await stripeFinanceRead<T>(path);
  if (!result.data) throw new Error(`Could not read Stripe ${path.split("?")[0].split("/")[1]}.`);
  return result.data;
}

async function list<T>(path: string, parameters: Record<string, string> = {}) {
  const query = new URLSearchParams({ limit: "100", ...parameters });
  const result: T[] = [];
  for (let page = 0; page < 65; page += 1) {
    const response = await get<StripeList<T & { id: string }>>(`${path}?${query}`);
    result.push(...response.data);
    if (!response.has_more) return result;
    const last = response.data.at(-1);
    if (!last?.id) break;
    query.set("starting_after", last.id);
  }
  throw new Error("Stripe paging limit reached. Narrow the sync window.");
}

async function mapBatches<T, U>(items: T[], transform: (item: T) => Promise<U>) {
  const result: U[] = [];
  for (let offset = 0; offset < items.length; offset += MAP_BATCH) {
    result.push(...await Promise.all(items.slice(offset, offset + MAP_BATCH).map(transform)));
  }
  return result;
}

function knownGst(amount: number, exTax: number | null | undefined, taxes: Tax[] | undefined) {
  if (exTax !== undefined && exTax !== null && exTax >= 0 && amount >= exTax) return amount - exTax;
  if (Array.isArray(taxes)) return taxes.reduce((total, item) => total + item.amount, 0);
  return null;
}

function categoryOf(line: Line): IncomeCategory {
  const priceId = idOf(line.pricing?.price_details?.price);
  const configured = line.metadata?.empowernotes_finance_category?.toLowerCase();
  const label = line.description?.toLowerCase() ?? "";
  if (configured === "seat" || /\b(seat add.on|additional seats?|extra seats?)\b/.test(label)) return "Seat add-on";
  if (configured === "sms" || /\bsms\b/.test(label)) return "SMS";
  if (configured === "setup" || /\bsetup\b/.test(label)) return "Setup";
  if (configured === "training" || /\btraining\b/.test(label)) return "Training";
  if (configured === "subscription" || getTierForStripePrice(priceId) || line.parent?.type === "subscription_item_details") return "Subscription";
  return "Uncategorised";
}

async function normaliseInvoice(invoice: StripeInvoice): Promise<Invoice> {
  const lines = invoice.lines?.has_more ? await list<Line>(`/invoices/${invoice.id}/lines`) : invoice.lines?.data ?? [];
  const categories = [...new Set(lines.map(categoryOf))];
  const gst = knownGst(invoice.total, invoice.total_excluding_tax, invoice.total_taxes);
  const parts = lines.map((line) => ({
    category: categoryOf(line),
    exTax: (line.amount_excluding_tax ?? line.amount) - (line.discount_amounts ?? []).reduce((amount, item) => amount + item.amount, 0)
  }));
  return {
    id: invoice.id, date: dateOf(invoice.status_transitions?.finalized_at || invoice.created),
    status: invoice.status, payer: idOf(invoice.customer), amount: invoice.total, currency: invoice.currency.toUpperCase(), gst,
    category: categories.length === 1 ? categories[0] : "Uncategorised", parts,
    recurring: invoice.billing_reason?.startsWith("subscription") || categories.includes("Subscription"),
    voidDate: invoice.status_transitions?.voided_at ? dateOf(invoice.status_transitions.voided_at) : undefined,
    outsideStripe: invoice.amount_paid_out_of_band
  };
}

function normaliseCredit(credit: StripeCredit): Credit {
  const refunds = (credit.refunds ?? []).flatMap((item) => {
    const id = idOf(item.refund);
    return id ? [{ id, amount: item.amount_refunded ?? null }] : [];
  });
  const legacy = idOf(credit.refund);
  if (legacy && !refunds.some((item) => item.id === legacy)) refunds.push({ id: legacy, amount: null });
  return {
    id: credit.id, invoice: idOf(credit.invoice), payer: idOf(credit.customer), date: dateOf(credit.created),
    amount: credit.total, currency: credit.currency.toUpperCase(),
    gst: knownGst(credit.total, credit.total_excluding_tax, credit.total_taxes ?? credit.tax_amounts),
    refunds, voidDate: credit.voided_at ? dateOf(credit.voided_at) : undefined
  };
}

export async function readStripeFinance(now = new Date()): Promise<StripeSnapshot> {
  const accountId = process.env.STRIPE_FINANCE_ACCOUNT_ID;
  if (!/^acct_[A-Za-z0-9]+$/.test(accountId || "")) throw new Error("Set the EmpowerNotes Stripe account ID.");
  if (!process.env.STRIPE_FINANCE_READ_KEY?.startsWith("rk_live_")) throw new Error("Configure a restricted live Stripe reporting key.");
  const account = await get<{ id: string }>("/account");
  if (account.id !== accountId) throw new Error("Stripe reporting key is connected to a different account.");
  const today = financeDate(now);
  const start = process.env.STRIPE_FINANCE_START_DATE || monthRange(today, -5).start;
  if (!validDate(start) || start > today) throw new Error("Set a valid Stripe reporting start date.");
  // Include a buffer for Sydney dates, open invoices finalised after creation and payout status changes.
  const boundary = String(Math.floor(Date.parse(`${start}T00:00:00Z`) / 1000) - 35 * 86400);
  const created = { "created[gte]": boundary };
  const warnings = new Set<string>();
  const [invoices, credits, transactions, payouts] = await Promise.all([
    list<StripeInvoice>("/invoices", created),
    list<StripeCredit>("/credit_notes", created),
    list<StripeBalance>("/balance_transactions", created),
    list<StripePayout>("/payouts", { "arrival_date[gte]": boundary })
  ]);
  const invoiceMap = new Map(invoices.filter((invoice) => invoice.livemode && invoice.status !== "draft").map((invoice) => [invoice.id, invoice]));
  const allCredits = new Map(credits.filter((item) => item.livemode).map((credit) => [credit.id, credit]));
  const txs = new Map(transactions.map((transaction) => [transaction.id, transaction]));
  const livePayouts = payouts.filter((payout) => payout.livemode);
  const payoutRows = await mapBatches(livePayouts, async (payout): Promise<Payout> => {
    let links: string[] | null = null;
    if (payout.automatic && payout.reconciliation_status === "completed" && payout.status === "paid") {
      try {
        const linked = await list<StripeBalance>("/balance_transactions", { payout: payout.id });
        links = linked.filter((row) => idOf(row.source) !== payout.id && row.reporting_category !== "payout").map((row) => {
          txs.set(row.id, row);
          return row.id;
        });
      } catch {
        warnings.add("Some payout transaction links could not be read.");
      }
    }
    return { id: payout.id, date: dateOf(payout.arrival_date), amount: payout.amount, currency: payout.currency.toUpperCase(), status: payout.status, transactions: links };
  });
  const invoiceLinks = new Map<string, Promise<StripeInvoicePayment[]>>();
  const findInvoice = (intent: string) => {
    if (!invoiceLinks.has(intent)) invoiceLinks.set(intent, list<StripeInvoicePayment>("/invoice_payments", { "payment[type]": "payment_intent", "payment[payment_intent]": intent, status: "paid" }));
    return invoiceLinks.get(intent)!;
  };
  const invoiceFetches = new Map<string, Promise<StripeInvoice>>();
  async function loadInvoice(id: string) {
    if (invoiceMap.has(id)) return invoiceMap.get(id);
    if (!invoiceFetches.has(id)) invoiceFetches.set(id, get<StripeInvoice>(`/invoices/${id}`));
    const invoice = await invoiceFetches.get(id)!;
    if (!invoice.livemode || invoice.status === "draft") return undefined;
    invoiceMap.set(id, invoice);
    return invoice;
  }
  const refundInvoices = new Set<string>();
  const balanceRows = await mapBatches([...txs.values()].filter((row) => row.reporting_category !== "payout" && !["payout", "payout_failure", "payout_cancel"].includes(row.type)), async (row): Promise<Balance | null> => {
    const type = row.reporting_category;
    const result: Balance = {
      id: row.id, source: idOf(row.source), date: dateOf(row.created), amount: row.amount,
      fee: row.fee, net: row.net, type, currency: row.currency.toUpperCase()
    };
    if (!["charge", "payment", "refund", "refund_failure", "dispute", "dispute_reversal", "chargeback"].includes(type)) return result;
    try {
      const source = row.source && typeof row.source === "object" ? row.source as StripeSource : await readStripeSource(result.source);
      if (source?.livemode === false) return null;
      result.originalAmount = source?.amount;
      result.originalCurrency = source?.currency?.toUpperCase();
      const chargeId = idOf(source?.charge);
      const charge = chargeId ? await get<StripeSource>(`/charges/${chargeId}`) : source;
      result.payer = idOf(charge?.customer);
      const intent = idOf(charge?.payment_intent) || idOf(source?.payment_intent);
      const linkIds = idOf(charge?.invoice) ? [idOf(charge?.invoice)] : intent ? [...new Set((await findInvoice(intent)).map((link) => idOf(link.invoice)).filter(Boolean))] : [];
      result.ambiguous = linkIds.length > 1;
      if (linkIds.length === 1) {
        result.invoice = linkIds[0];
        const invoice = await loadInvoice(linkIds[0]);
        result.payer ||= idOf(invoice?.customer);
        result.recurring = invoice?.billing_reason?.startsWith("subscription");
        if (type === "refund" || type === "refund_failure") refundInvoices.add(linkIds[0]);
      }
    } catch {
      warnings.add("Some Stripe payments or adjustments lack invoice links.");
    }
    return result;
  });
  await mapBatches([...refundInvoices], async (invoice) => {
    try {
      for (const credit of await list<StripeCredit>("/credit_notes", { invoice })) {
        if (credit.livemode) allCredits.set(credit.id, credit);
      }
    } catch {
      warnings.add("Some refund-to-credit links could not be verified.");
    }
  });
  const normalisedInvoices = await mapBatches([...invoiceMap.values()], normaliseInvoice);
  return {
    startedAt: start, throughDate: today, lastSuccess: now.toISOString(), invoices: normalisedInvoices,
    credits: [...allCredits.values()].map(normaliseCredit), payouts: payoutRows,
    balance: balanceRows.filter((row): row is Balance => row !== null), warnings: [...warnings]
  };
}

async function readStripeSource(id: string) {
  if (id.startsWith("ch_")) return get<StripeSource>(`/charges/${id}`);
  if (id.startsWith("re_")) return get<StripeSource>(`/refunds/${id}`);
  if (id.startsWith("dp_")) return get<StripeSource>(`/disputes/${id}`);
  return undefined;
}
