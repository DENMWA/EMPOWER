import { supabaseServiceRequest } from "@/lib/stripe/server";
import { recordKey, type ManualRecord, type StripeSnapshot } from "./model";
import { readStripeFinance } from "./stripe";

type SyncRecord = { attempted_at: string; snapshot: StripeSnapshot | null; error: string };

export async function readFinanceStore() {
  const sync = supabaseServiceRequest<SyncRecord[]>("platform_finance_sync?select=attempted_at,snapshot,error&source=eq.stripe");
  const records: ManualRecord[] = [];
  for (let offset = 0; ; offset += 500) {
    const page = await supabaseServiceRequest<Array<{ record: ManualRecord }>>(`platform_finance_manual?select=record&order=record_key.asc&limit=500&offset=${offset}`);
    if (page.error || !page.data) throw new Error("Finance storage is unavailable. Check the Finance migration.");
    records.push(...page.data.map((row) => row.record));
    if (page.data.length < 500) break;
  }
  const syncResult = await sync;
  if (syncResult.error || !syncResult.data) throw new Error("Finance sync history is unavailable.");
  return { ...syncResult.data[0], records };
}

export async function saveFinanceRecords(actorId: string, records: ManualRecord[]) {
  const entries = new Map(records.map((record) => [recordKey(record), record]));
  if (entries.size !== records.length) throw new Error("Remove repeated source references from this import.");
  const saved = await supabaseServiceRequest<number>("rpc/save_platform_finance_records", "POST", {
    finance_actor: actorId, finance_entries: [...entries].map(([key, record]) => ({ key, record }))
  });
  if (saved.error || typeof saved.data !== "number") throw new Error("Finance records could not be saved.");
  return saved.data;
}

export async function syncStripeFinance() {
  const attempt = new Date();
  let snapshot: StripeSnapshot | null = null;
  let error = "";
  try {
    snapshot = await readStripeFinance(attempt);
    if (snapshot.warnings.length) {
      const prior = await supabaseServiceRequest<SyncRecord[]>("platform_finance_sync?select=snapshot&source=eq.stripe");
      snapshot.lastSuccess = prior.data?.[0]?.snapshot?.lastSuccess || "";
    }
  } catch (cause) {
    error = cause instanceof Error ? cause.message : "Stripe sync could not be completed.";
  }
  const saved = await supabaseServiceRequest<boolean>("rpc/save_platform_finance_sync", "POST", {
    finance_attempt: attempt.toISOString(), finance_snapshot: snapshot, finance_error: error
  });
  if (saved.error || saved.data === null) throw new Error("Could not save Finance sync status. Check the Finance migration.");
  return { ok: !error, error, partial: Boolean(snapshot?.warnings.length) };
}
