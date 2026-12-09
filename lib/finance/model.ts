export const suppliers = ["Supabase", "Vercel", "Resend", "OpenAI API", "Smart Fill SMS", "Stripe fees", "Other"] as const;
export const incomeCategories = ["Subscription", "Seat add-on", "SMS", "Setup", "Training", "Uncategorised"] as const;
export const manualKinds = ["expense", "estimate", "budget", "founder_time", "invoice", "credit", "refund", "collection", "fee", "payout", "bank_confirmation", "classification", "coverage"] as const;
export const payerReference = /^(?:(cus|in|ch|pi)_[A-Za-z0-9]+|payer_[A-Za-z0-9_-]+)$/;
export type ManualKind = typeof manualKinds[number];
export type Classification = "external" | "internal" | "unclassified";
export type Allocation = "direct" | "shared" | "excluded";
export type IncomeCategory = typeof incomeCategories[number];
export type DateRange = { start: string; end: string };

export type ManualRecord = {
  kind: ManualKind;
  service: string;
  ref: string;
  date: string;
  periodEnd?: string;
  settlementDate?: string;
  amount?: number;
  currency?: string;
  gst?: number;
  aud?: number;
  fx?: string;
  allocation?: Allocation;
  shareBps?: number;
  related?: string;
  matchingKey?: string;
  classification?: Classification;
  category?: IncomeCategory;
  payer?: string;
  outsideStripe?: boolean;
  payoutBreakdown?: { gross: number; refunds: number; fees: number; adjustments: number };
  evidence: string;
};

export type Invoice = {
  id: string; payer: string; date: string; amount: number; currency: string; gst: number | null;
  category: IncomeCategory; parts?: Array<{ category: IncomeCategory; exTax: number }>; recurring?: boolean;
  provider?: string; status: string; voidDate?: string; outsideStripe?: number;
};
export type Credit = { id: string; invoice: string; payer: string; date: string; amount: number; currency: string; gst: number | null; refunds: Array<{ id: string; amount: number | null }>; voidDate?: string };
export type Balance = {
  id: string; source: string; date: string; amount: number; fee: number; net: number; currency: string;
  type: string; payer?: string; invoice?: string; recurring?: boolean; category?: IncomeCategory;
  originalAmount?: number; originalCurrency?: string; ambiguous?: boolean;
};
export type Payout = { id: string; date: string; amount: number; currency: string; status: string; transactions: string[] | null };
export type StripeSnapshot = {
  startedAt: string; lastSuccess: string; throughDate: string; invoices: Invoice[]; credits: Credit[];
  balance: Balance[]; payouts: Payout[]; warnings: string[];
};

const sydneyDate = new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney", year: "numeric", month: "2-digit", day: "2-digit" });
export const aud = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD", currencyDisplay: "code" });

export function financeDate(date: Date) {
  const parts = Object.fromEntries(sydneyDate.formatToParts(date).map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function monthRange(date: string, offset = 0): DateRange {
  const [year, month] = date.split("-").map(Number);
  const start = new Date(Date.UTC(year, month - 1 + offset, 1));
  const end = new Date(Date.UTC(year, month + offset, 0));
  return { start: start.toISOString().slice(0, 10), end: end.toISOString().slice(0, 10) };
}

export function validDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^20\d\d-\d\d-\d\d$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

export function validRange(start: unknown, end: unknown): start is string {
  return validDate(start) && validDate(end) && start <= end && end <= monthRange(start, 12).end;
}

export function minorDigits(currency: string) {
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error("Use a three-letter currency code.");
  const supported = ["AUD", "USD", "NZD", "CAD", "GBP", "EUR", "SGD", "HKD", "JPY", "SEK", "CHF", "INR", "KRW", "BHD", "KWD"];
  if (!supported.includes(currency)) throw new Error("This currency needs an AUD source record.");
  return new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
}

export function parseMinor(value: string, currency: string) {
  const digits = minorDigits(currency);
  const [whole, fraction = ""] = value.trim().split(".");
  if (!/^\d{1,9}(?:\.\d{1,3})?$/.test(value.trim()) || fraction.length > digits) throw new Error(`Enter a valid ${currency} amount.`);
  return Number(whole) * 10 ** digits + Number(fraction.padEnd(digits, "0"));
}

function ratio(amount: number, numerator: number, denominator: number) {
  const top = BigInt(Math.abs(amount)) * BigInt(numerator);
  const divisor = BigInt(denominator);
  return Math.sign(amount) * Number((top + divisor / BigInt(2)) / divisor);
}

function converted(record: ManualRecord, amount: number): number | null {
  if (record.aud !== undefined && record.amount) return ratio(amount, record.aud, record.amount);
  if (record.currency === "AUD") return amount;
  if (!record.fx || !record.currency) return null;
  const parts = record.fx.split(".");
  const scale = parts[1]?.length ?? 0;
  const numerator = Number(parts.join("")) * 100;
  return ratio(amount, numerator, 10 ** (scale + minorDigits(record.currency)));
}

export function expenseAmounts(record: ManualRecord) {
  const full = converted(record, record.amount ?? 0);
  const tax = record.gst === undefined ? null : converted(record, record.gst);
  const share = record.allocation === "excluded" ? 0 : record.allocation === "shared" ? record.shareBps ?? 0 : 10000;
  return {
    full, allocated: full === null ? null : ratio(full, share, 10000),
    gst: tax === null ? null : ratio(tax, share, 10000),
    net: full === null ? null : ratio(full, share, 10000) - (tax === null ? 0 : ratio(tax, share, 10000))
  };
}

export function recordKey(record: ManualRecord) {
  const ref = record.service === "Stripe" ? record.ref : record.ref.toLowerCase();
  return `${record.kind}:${record.service}:${ref}`;
}

export function parseManualRecord(value: unknown): ManualRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Enter a finance record.");
  const input = value as Record<string, unknown>;
  const kind = input.kind as ManualKind;
  const service = input.service;
  const ref = input.ref;
  const date = input.date;
  const evidence = input.evidence;
  const isSupplier = ["expense", "estimate", "budget", "coverage"].includes(kind);
  if (!manualKinds.includes(kind) || typeof service !== "string" ||
    !(isSupplier ? [...suppliers.filter((name) => name !== "Stripe fees"), ...(kind === "coverage" ? ["Stripe"] : [])].some((item) => item === service) : service === (kind === "founder_time" ? "Founder support" : "Stripe"))) throw new Error("Choose a valid record type and service.");
  if (typeof ref !== "string" || !/^[A-Za-z0-9][A-Za-z0-9 _./:-]{0,99}$/.test(ref.trim()) ||
    !validDate(date) || typeof evidence !== "string" || !evidence.trim() || evidence.length > 240) throw new Error("Enter a source reference, date and evidence reference.");
  const record: ManualRecord = { kind, service, ref: ref.trim(), date, evidence: evidence.trim() };
  for (const key of ["periodEnd", "settlementDate"] as const) {
    if (input[key] === undefined || input[key] === "") continue;
    if (!validDate(input[key])) throw new Error("Enter a valid period end or settlement date.");
    record[key] = input[key];
  }
  if (record.periodEnd && record.periodEnd < date) throw new Error("Period end precedes its start.");
  if (isSupplier && !record.periodEnd) throw new Error("Enter the billing period end.");
  if (record.kind === "coverage" && !["expense", "cash", "all"].includes(String(input.related))) throw new Error("Choose the coverage being confirmed.");
  for (const key of ["related", "matchingKey", "payer"] as const) {
    if (input[key] === undefined || input[key] === "") continue;
    const id = input[key];
    if (typeof id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/.test(id)) throw new Error("Enter a valid matching or related reference.");
    record[key] = id;
  }
  if (kind === "estimate" && !record.matchingKey) throw new Error("Give this estimate a matching key for the actual bill.");
  if (kind === "credit" && record.matchingKey && !/^re_[A-Za-z0-9]+$/.test(record.matchingKey)) throw new Error("Use the original Stripe refund ID.");
  if (kind === "classification") {
    if (!payerReference.test(record.ref) ||
      !["external", "internal", "unclassified"].includes(String(input.classification))) throw new Error("Enter a Stripe customer, invoice or payment reference and a classification.");
    record.classification = input.classification as Classification;
    return record;
  }
  if (kind === "coverage") return record;
  const prefix: Partial<Record<ManualKind, RegExp>> = {
  credit: /^cn_/, refund: /^(re|dp|txn)_/, fee: /^txn_/, payout: /^po_/, bank_confirmation: /^po_/
  };
  if (prefix[kind] && (!prefix[kind]?.test(record.ref) || !/^[A-Za-z0-9_]+$/.test(record.ref))) throw new Error("Enter the original Stripe object ID.");
  if (kind === "credit" && !record.related) throw new Error("Enter the related invoice ID.");
  if (kind === "bank_confirmation" && !record.settlementDate) throw new Error("Enter the bank settlement date.");
  if (kind === "bank_confirmation") return record;
  if (input.outsideStripe === true && kind === "collection") {
    if (!record.related || !record.settlementDate) throw new Error("Enter the linked invoice and bank date for an outside-Stripe receipt.");
    if (/^(ch|pi|inpay)_/.test(record.ref)) throw new Error("Use the bank reference for an outside-Stripe receipt.");
    record.outsideStripe = true;
  } else if (kind === "collection" && !/^(ch|pi|inpay)_[A-Za-z0-9]+$/.test(record.ref)) {
    throw new Error("Enter the original Stripe payment ID.");
  }
  if (typeof input.currency !== "string") throw new Error("Enter the original currency.");
  record.currency = input.currency.toUpperCase();
  minorDigits(record.currency);
  for (const key of ["amount", "gst", "aud", "shareBps"] as const) {
    const number = input[key];
    if (number === undefined) continue;
    if (typeof number !== "number" || !Number.isSafeInteger(number) || number < 0 || number > 99_999_999_999) throw new Error("Amounts must use non-negative integer minor units.");
    record[key] = number;
  }
  if (record.amount === undefined || (record.gst !== undefined && record.gst > record.amount)) throw new Error("Enter the original amount and check the GST amount.");
  if (record.aud !== undefined && (!record.amount || (record.currency === "AUD" && record.amount !== record.aud))) throw new Error("Enter the actual AUD amount only when it matches an original charge.");
  if (input.fx !== undefined && input.fx !== "") {
    if (typeof input.fx !== "string" || !/^\d{1,4}(?:\.\d{1,8})?$/.test(input.fx) || Number(input.fx) <= 0) throw new Error("Enter the documented AUD per unit FX rate.");
    record.fx = input.fx;
  }
  const convertedValue = converted(record, record.amount);
  if (convertedValue !== null && (!Number.isSafeInteger(convertedValue) || convertedValue > 99_999_999_999)) throw new Error("The converted AUD amount is too large.");
  if (input.allocation !== undefined) {
    if (!["direct", "shared", "excluded"].includes(String(input.allocation))) throw new Error("Choose a valid allocation.");
    record.allocation = input.allocation as Allocation;
  }
  if (kind === "payout" && input.payoutBreakdown !== undefined) {
    const details = input.payoutBreakdown as ManualRecord["payoutBreakdown"];
    if (!details || !["gross", "refunds", "fees", "adjustments"].every((key) => {
      const value = details[key as keyof typeof details];
      return Number.isSafeInteger(value) && Math.abs(value) <= 99_999_999_999 && (key === "adjustments" || value >= 0);
    })) throw new Error("Enter all four payout components in original currency minor units.");
    const { gross, refunds, fees, adjustments } = details;
    if (gross - refunds - fees + adjustments !== record.amount) throw new Error("The payout breakdown must match the original net payout.");
    record.payoutBreakdown = { gross, refunds, fees, adjustments };
  }
  if (record.allocation === "shared" && (record.shareBps === undefined || record.shareBps <= 0 || record.shareBps >= 10000)) throw new Error("Shared costs need an allocation greater than 0% and below 100%.");
  if (incomeCategories.includes(input.category as IncomeCategory)) record.category = input.category as IncomeCategory;
  return record;
}
