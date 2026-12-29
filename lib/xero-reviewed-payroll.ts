import { isId, XeroError } from "@/lib/xero-payroll-server";

export const payBuckets = ["ordinary", "penalty", "overtime"] as const;
export type PayBucket = typeof payBuckets[number];
export type PayItem = { id: string; name: string; category: "ordinary" | "overtime"; signature: string };
export type XeroEarningsRate = {
  EarningsRateID?: string; Name?: string; CurrentRecord?: boolean; RateType?: string; TypeOfUnits?: string;
  EarningsType?: string; RatePerUnit?: number; MultipleOfOrdinaryEarningsRate?: number; Multiplier?: number;
  IsSubjectToSuper?: boolean; IsSubjectToTax?: boolean; AccrueLeave?: boolean; IsReportableAsW1?: boolean;
  IsExemptFromSuper?: boolean; IsExemptFromTax?: boolean; IsQualifyingEarnings?: boolean;
};

export function hourlyPayItems(rates: XeroEarningsRate[]): PayItem[] {
  return rates.flatMap((r) => {
    const category = r.EarningsType === "ORDINARYTIMEEARNINGS" ? "ordinary"
      : r.EarningsType === "OVERTIMEEARNINGS" ? "overtime" : null;
    // The v1 PayItems endpoint uses MULTIPLE/Multiplier for hourly multipliers.
    const multiplier = r.RateType === "MULTIPLE" ? r.Multiplier
      : r.RateType === "MULTIPLEOFORDINARYEARNINGSRATE" ? r.MultipleOfOrdinaryEarningsRate : undefined;
    const hourly = (r.RateType === "RATEPERUNIT" && /^hours?$/i.test(r.TypeOfUnits || "")) ||
      (typeof multiplier === "number" && Number.isFinite(multiplier) && multiplier > 0);
    if (r.CurrentRecord !== true || !hourly || !category || !isId(r.EarningsRateID) || !r.Name?.trim()) return [];
    return [{
      id: r.EarningsRateID, name: r.Name, category,
      signature: JSON.stringify([r.RateType, r.TypeOfUnits, r.RatePerUnit, multiplier, r.IsSubjectToSuper,
        r.IsSubjectToTax, r.IsExemptFromSuper, r.IsExemptFromTax, r.IsQualifyingEarnings, r.AccrueLeave, r.IsReportableAsW1])
    }];
  });
}

export type ReviewShift = { id: string; date: string; hours: number; started: number; ended: number };
type ReviewedSelection = Record<PayBucket, number> & { unpaid: number };

export function reviewEarnings(
  rows: ReviewShift[], payItems: PayItem[], selected: unknown, allocations: unknown
) {
  if (!selected || typeof selected !== "object" || Array.isArray(selected) ||
      !Array.isArray(allocations) || allocations.length !== rows.length || !rows.length) {
    throw new XeroError("Review and allocate every approved shift, or leave the period for the accountant.");
  }
  const mapping = selected as Partial<Record<PayBucket, unknown>>;
  const mapped = new Map<PayBucket, PayItem>();
  const used = new Set<string>();
  for (const bucket of payBuckets) {
    const itemId = mapping[bucket];
    if (!itemId) continue;
    const item = payItems.find((rate) => rate.id === itemId && rate.category === (bucket === "overtime" ? "overtime" : "ordinary"));
    if (!item || used.has(item.id)) throw new XeroError("Choose a different active hourly Xero pay item for each mapped category.");
    used.add(item.id);
    mapped.set(bucket, item);
  }

  const plans = new Map<string, ReviewedSelection>();
  for (const allocation of allocations) {
    if (!allocation || typeof allocation !== "object" || !isId(allocation.id) || plans.has(allocation.id)) {
      throw new XeroError("Refresh the approved shifts before reviewing earnings.");
    }
    const minutes = {} as ReviewedSelection;
    for (const field of [...payBuckets, "unpaid"] as const) {
      const value = allocation[field];
      if (!Number.isInteger(value) || value < 0 || value > 1440) throw new XeroError("Enter whole minutes for each pay item and unpaid break.");
      minutes[field] = value;
    }
    plans.set(allocation.id, minutes);
  }

  const aggregated = new Map<string, { date: string; earningsRateID: string; payItem: string; minutes: number }>();
  const reviewedShifts = rows.map((row) => {
    const amounts = plans.get(row.id);
    if (!amounts) throw new XeroError("Approved shifts changed. Review them again.");
    const paid = payBuckets.reduce((total, bucket) => total + amounts[bucket], 0);
    if (!paid || paid + amounts.unpaid !== Math.round((row.ended - row.started) / 60000)) {
      throw new XeroError("For each shift, paid minutes and unpaid breaks must add up to the rounded clock duration. Give adjustments to the accountant.");
    }
    for (const bucket of payBuckets) {
      if (!amounts[bucket]) continue;
      const item = mapped.get(bucket);
      if (!item) throw new XeroError("Map every category with paid minutes to a Xero pay item.");
      const key = row.date + ":" + item.id;
      const previous = aggregated.get(key);
      aggregated.set(key, { date: row.date, earningsRateID: item.id, payItem: item.name, minutes: (previous?.minutes ?? 0) + amounts[bucket] });
    }
    return { id: row.id, date: row.date, ...amounts };
  });

  return {
    lines: Array.from(aggregated.values()).sort((a, b) => a.date.localeCompare(b.date) || a.payItem.localeCompare(b.payItem) || a.earningsRateID.localeCompare(b.earningsRateID)),
    mapping: Array.from(mapped, ([bucket, item]) => ({ bucket, ...item })),
    reviewedShifts
  };
}
