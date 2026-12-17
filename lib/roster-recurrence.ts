export const rosterRepeatOptions = [
  { value: "weekly", label: "Weekly" }, { value: "fortnightly", label: "Fortnightly" },
  { value: "monthly", label: "Monthly" }, { value: "half-yearly", label: "Half-yearly (every 6 months)" }
] as const;
export type RosterFrequency = (typeof rosterRepeatOptions)[number]["value"];

export function rosterRepeatDates(start: string, end: string, frequency: string) {
  const first = parseDate(start);
  const last = parseDate(end);
  if (!first || !last || end <= start) throw new Error("Choose an end date after the first shift.");
  if (!rosterRepeatOptions.some((option) => option.value === frequency)) throw new Error("Choose a repeat frequency.");
  const result = [start];
  for (let i = 1; i <= 104; i++) {
    const next = new Date(first);
    if (frequency === "weekly" || frequency === "fortnightly") {
      next.setUTCDate(first.getUTCDate() + i * (frequency === "weekly" ? 7 : 14));
    } else {
      next.setUTCDate(1);
      next.setUTCMonth(first.getUTCMonth() + i * (frequency === "monthly" ? 1 : 6));
      const endOfMonth = new Date(Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, 0));
      next.setUTCDate(Math.min(first.getUTCDate(), endOfMonth.getUTCDate()));
    }
    const date = next.toISOString().slice(0, 10);
    if (date > end) break;
    if (result.length === 104) throw new Error("A series can contain up to 104 shifts. Choose an earlier end date.");
    result.push(date);
  }
  if (result.length < 2) throw new Error("Choose an end date that includes at least one repeat.");
  return result;
}

function parseDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(value + "T00:00:00Z");
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? date : null;
}
