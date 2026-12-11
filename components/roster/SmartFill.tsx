"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Mail, MessageSquare, Phone, UserPlus } from "lucide-react";
import { authSessionChangedEvent, getAuthenticatedApiHeaders } from "@/lib/supabase-auth";
import { activeOrganisationUpdatedEvent } from "@/lib/supabase-rest";
import type { RosterShift } from "@/lib/roster";

type Slot = { id: string; shiftId: string; mode: "open" | "sms" | "duty" | "filled"; start: string; end: string; cutoff?: string;
  emailEligible: boolean; urgentEligible: boolean; reason?: string; backup: boolean; acknowledged: boolean; failures: number };
type AdminData = { enabled: boolean; houseId: string; house: string; workers: { id: string; name: string }[]; slots: Slot[];
  assignments: { id: string; shiftId: string; workerId: string }[]; failedEmails: number; withdrawnEmails: number;
  emailTransport: "simulator" | "resend"; emailReady: boolean; pendingEmails: number; submittedEmails: number; uncertainEmails: number };
type StaffOffer = { id: string; house: string; start: string; end: string };
type StaffData = { enabled: boolean; offers: StaffOffer[]; alerts: (StaffOffer & { kind: string; acknowledged: boolean })[] };
type BatchShift = { slotId: string; when: string; recipients: number };
type BatchReview = { recipients: number; house: string; expiresAt: string; shifts: BatchShift[];
  messages: { workerId: string; name: string; shifts: Pick<BatchShift, "slotId" | "when">[] }[] };
const actionClass = "inline-flex min-h-10 items-center gap-2 rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-ink hover:bg-teal-50 disabled:opacity-50";
const localDate = new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Sydney", weekday: "short", day: "numeric", month: "short" });
const localTime = new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Sydney", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
function timing({ start, end }: { start: string; end: string }) {
  const from = new Date(start), to = new Date(end);
  return `${localDate.format(from)} · ${localTime.format(from)} to ${localDate.format(from) === localDate.format(to) ? "" : localDate.format(to) + " "}${localTime.format(to)}`;
}

class CoverRequestError extends Error {
  constructor(readonly status: number, reason: string) { super(reason); }
}

async function coverRequest<T>(body?: object, admin = false): Promise<T> {
  const response = await fetch(`/api/roster/smart-fill${admin ? "?view=admin" : ""}`, {
    method: body ? "POST" : "GET",
    headers: getAuthenticatedApiHeaders(body ? { "Content-Type": "application/json" } : undefined),
    body: body ? JSON.stringify(body) : undefined, cache: "no-store"
  });
  const data = await response.json();
  if (!response.ok) throw new CoverRequestError(response.status, data.error || "Cover could not be refreshed.");
  return data;
}

export function useSmartFill() {
  const [data, setData] = useState<AdminData | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const latest = useRef(0);
  const invalidate = useCallback(() => { latest.current++; }, []);
  const reload = useCallback(async () => {
    const request = ++latest.current;
    try {
      const result = await coverRequest<AdminData>(undefined, true);
      if (request === latest.current) setData(result.enabled ? result : null);
    } catch {
      if (request === latest.current) setMessage("Smart Fill status could not be refreshed.");
    }
  }, []);
  const enabled = Boolean(data);
  useEffect(() => {
    const changeWorkspace = () => { setData(null); setMessage(""); void reload(); };
    void reload();
    const timer = window.setInterval(() => { if (enabled) void reload(); }, 15000);
    window.addEventListener(authSessionChangedEvent, changeWorkspace);
    window.addEventListener(activeOrganisationUpdatedEvent, changeWorkspace);
    return () => {
      window.clearInterval(timer); invalidate();
      window.removeEventListener(authSessionChangedEvent, changeWorkspace);
      window.removeEventListener(activeOrganisationUpdatedEvent, changeWorkspace);
    };
  }, [reload, enabled, invalidate]);
  async function act<T extends object = { recipients?: number }>(body: object, success: string, update?: () => void) {
    setBusy(true); setMessage("");
    try {
      const result = await coverRequest<T & { queued?: boolean }>(body, true);
      setMessage(result.queued ? "Saved. Waiting for the simulator job." : success);
      update?.();
      return result;
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : "Cover could not be saved.");
      return null;
    } finally {
      setBusy(false);
      void reload();
    }
  }
  return { data, message, busy, act };
}

type Cover = ReturnType<typeof useSmartFill>;

export function SmartFillDrawer({ shift, cover, refresh }: { shift: RosterShift; cover: Cover; refresh: () => void }) {
  const [worker, setWorker] = useState("");
  const [reviewed, setReviewed] = useState(false);
  const [manual, setManual] = useState("");
  const { data } = cover;
  if (!data || data.houseId !== shift.serviceLocationId || shift.status !== "Scheduled") return null;
  const slots = data.slots.filter((slot) => slot.shiftId === shift.id);
  const assignments = data.assignments.filter((assignment) => assignment.shiftId === shift.id);
  const required = Number((shift.staffingRatio || "1:1").split(":")[0]);
  const canOpen = shift.shiftDate >= new Date().toLocaleDateString("en-CA", { timeZone: "Australia/Sydney" });
  return <section className="mt-5 space-y-3 border-t border-slate-200 pt-4" aria-label="Smart Fill">
    <h3 className="font-semibold text-ink">Smart Fill <span className="text-xs font-normal text-slate-600">Simulator</span></h3>
    {canOpen && <div className="flex flex-wrap gap-2">
      {assignments.map((assignment) => <button className={actionClass} key={assignment.id} type="button" disabled={cover.busy}
        onClick={() => void cover.act({ action: "open", shiftId: shift.id, assignmentId: assignment.id }, "Worker slot marked as needing cover.", refresh)}>
        Cover {shift.assignedWorkers?.find((item) => item.id === assignment.workerId)?.name || "assigned worker"}&apos;s slot
      </button>)}
      {assignments.length + slots.filter((slot) => slot.mode !== "filled").length < required ? <button className={actionClass} type="button"
        disabled={cover.busy} onClick={() => void cover.act({ action: "open", shiftId: shift.id }, "Vacant slot opened for cover.", refresh)}>Open vacant slot</button> : null}
    </div>}
    {slots.map((slot) => <div key={slot.id} className="space-y-2 border-t border-slate-200 pt-3">
      <p className="text-sm font-semibold text-ink">
        {slot.mode === "filled" ? "Covered" : slot.mode === "sms" ? `SMS wave · expires ${localTime.format(new Date(slot.cutoff!))}` :
          slot.mode === "duty" ? slot.backup ? "Escalated to backup" : "Handed to duty coordinator" : "Needs cover"}
        {slot.acknowledged ? " · acknowledged" : ""}{slot.failures ? ` · ${slot.failures} SMS failures` : ""}
      </p>
      {slot.reason ? <p className="text-sm text-slate-700">{slot.reason}</p> : null}
      {slot.mode !== "filled" ? <div className="flex flex-wrap gap-2">
        <button type="button" className={actionClass} onClick={() => { setManual(manual === slot.id ? "" : slot.id); setWorker(""); setReviewed(false); }}>
          <UserPlus size={16} aria-hidden="true" /> Assign manually
        </button>
        {slot.urgentEligible ? <button type="button" className={actionClass} disabled={cover.busy}
          onClick={() => void cover.act({ action: "urgent", slotId: slot.id }, "Urgent cover route updated.")}>
          <MessageSquare size={16} aria-hidden="true" /> Start urgent SMS cover
        </button> : null}
      </div> : null}
      {slot.mode !== "filled" && manual === slot.id ? <form className="grid gap-2 text-sm" onSubmit={async (event) => {
        event.preventDefault();
        if (await cover.act({ action: "manual", slotId: slot.id, workerId: worker, reviewed }, "Worker booked.", refresh)) setManual("");
      }}>
        <label className="grid gap-1">Worker<select required value={worker} onChange={(event) => setWorker(event.target.value)} className={actionClass}>
          <option value="">Choose worker</option>{data.workers.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>
        <label className="flex items-start gap-2"><input type="checkbox" checked={reviewed} onChange={(event) => setReviewed(event.target.checked)} />
          I checked availability and roster rules that aren&apos;t on file.
        </label>
        <button type="submit" className={actionClass} disabled={cover.busy || !worker}>Book worker</button>
      </form> : null}
    </div>)}
    <p role="status" className="text-sm text-slate-700">{cover.message}</p>
  </section>;
}

export function SmartFillBatch({ cover }: { cover: Cover }) {
  const [selected, setSelected] = useState<string[]>([]);
  const [preview, setPreview] = useState<(BatchReview & { id: string }) | null>(null);
  const [reviewed, setReviewed] = useState(false);
  const { data } = cover;
  if (!data) return null;
  const live = data.emailTransport === "resend";
  const open = data.slots.filter((slot) => slot.emailEligible);
  const ids = selected.filter((id) => open.some((slot) => slot.id === id));
  return <details className="rounded-md border border-slate-200 bg-white p-4">
    <summary className="cursor-pointer font-semibold text-ink">Cover emails · {data.house}</summary>
    <div className="mt-3 space-y-3">
      {open.length ? <fieldset className="grid gap-2"><legend className="mb-2 text-sm font-medium text-slate-700">Open non-urgent slots</legend>
        <button type="button" className={`${actionClass} justify-self-start`} disabled={cover.busy || open.length > 15}
          onClick={() => { setSelected(ids.length === open.length ? [] : open.map((slot) => slot.id)); setPreview(null); setReviewed(false); }}>
          {ids.length === open.length ? "Clear selection" : "Select all"}
        </button>
        {open.length > 15 ? <p className="text-sm text-slate-600">Select up to 15 slots per batch.</p> : null}
        {open.map((slot, index) => <label key={slot.id} className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={ids.includes(slot.id)} disabled={cover.busy || (ids.length >= 15 && !ids.includes(slot.id))}
            onChange={(event) => { setSelected(event.target.checked ? [...ids, slot.id] : ids.filter((id) => id !== slot.id)); setPreview(null); setReviewed(false); }} />
          {timing(slot)} · Slot {index + 1}
        </label>)}</fieldset> : <p className="text-sm text-slate-600">No open non-urgent slots.</p>}
      <button type="button" className={actionClass} disabled={cover.busy || !ids.length} onClick={async () => {
        setPreview(null); setReviewed(false);
        const id = crypto.randomUUID();
        const result = await cover.act<BatchReview>({ action: "preview", slotIds: ids, batchId: id }, "");
        if (result) setPreview({ ...result, id });
      }}>Preview cover list</button>
      {preview ? <div className="space-y-3 border-t border-slate-200 pt-3">
        <h3 className="font-semibold text-ink">{preview.recipients} {preview.recipients === 1 ? "worker" : "workers"} · {preview.shifts.length} {preview.shifts.length === 1 ? "slot" : "slots"}</h3>
        <ul className="divide-y divide-slate-100 text-sm" aria-label="Selected shifts">
          {preview.shifts.map((slot) => <li className="flex flex-wrap justify-between gap-2 py-2" key={slot.slotId}>
            <span>{slot.when} · {preview.house}</span><span className={slot.recipients ? "text-slate-600" : "font-semibold text-amber-900"}>
              {slot.recipients ? `${slot.recipients} ${slot.recipients === 1 ? "recipient" : "recipients"}` : "No new eligible recipients"}
            </span>
          </li>)}
        </ul>
        {preview.messages.length ? <ul className="divide-y divide-slate-100 text-sm" aria-label="Individual email previews">
          {preview.messages.map(({ workerId, name, shifts }) => <li key={workerId} className="py-2">
            <details>
              <summary className="cursor-pointer font-semibold text-ink">{name} · {shifts.length} {shifts.length === 1 ? "slot" : "slots"}</summary>
              <ul className="mt-2 space-y-1 pl-4 text-slate-700">
                {shifts.map((slot) => <li key={slot.slotId}>{slot.when} · {preview.house}</li>)}
              </ul>
            </details>
          </li>)}
        </ul> : null}
        <label className="flex items-start gap-2 text-sm text-slate-700">
          <input type="checkbox" checked={reviewed} disabled={cover.busy || !preview.recipients} onChange={(event) => setReviewed(event.target.checked)} />
          <span>I reviewed these offers, including ordinary hours and possible overtime.
            {live ? <span className="mt-1 block text-xs text-slate-600">Resend receives the worker&apos;s name, email address and approved shift list.</span> : null}
          </span>
        </label>
        <button type="button" className={actionClass}
          disabled={cover.busy || !reviewed || !preview.recipients || ids.length !== selected.length || (live && !data.emailReady)}
          onClick={async () => {
            if (await cover.act({ action: "email", slotIds: ids, batchId: preview.id, reviewed: true },
              live ? "Cover emails approved. See delivery status below." : "Approved cover emails recorded in the simulator.")) {
              setSelected([]); setPreview(null); setReviewed(false);
            }
          }}><Mail size={16} aria-hidden="true" /> {live ? "Approve and send cover emails" : "Approve cover emails"}</button>
        <p className="text-xs text-slate-600">Preview valid until {localTime.format(new Date(preview.expiresAt))} Sydney time.</p>
      </div> : null}
      {data.failedEmails ? <p className="text-sm text-amber-900">{data.failedEmails} cover emails failed.</p> : null}
      {data.withdrawnEmails ? <p className="text-sm text-amber-900">{data.withdrawnEmails} cover emails withdrawn before delivery.</p> : null}
      {live && !data.emailReady ? <p className="text-sm text-amber-900">Live cover email sender is not configured.</p> : null}
      {live && data.emailReady ? <div className="flex flex-wrap items-center gap-2 text-sm text-slate-700">
        <span>{data.submittedEmails} accepted by Resend · {data.pendingEmails} pending</span>
        <button type="button" className={actionClass} disabled={cover.busy || !data.pendingEmails}
          onClick={() => void cover.act({ action: "process_email" }, "Approved email queue checked.")}>Process pending emails</button>
      </div> : null}
      {live && data.uncertainEmails ? <p className="text-sm text-amber-900">{data.uncertainEmails} sends unconfirmed. Check Resend before arranging another offer.</p> : null}
      <p role="status" className="text-sm text-slate-700">{cover.message}</p>
    </div>
  </details>;
}

export function SmartFillStaff({ onBooked, showCover }: { onBooked: () => void; showCover: boolean }) {
  const [data, setData] = useState<StaffData | null>(null);
  const [needsSignIn, setNeedsSignIn] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const latest = useRef(0);
  const invalidate = useCallback(() => { latest.current++; }, []);
  const load = useCallback(async () => {
    const request = ++latest.current;
    try {
      const result = await coverRequest<StaffData>();
      if (request === latest.current) { setData(result.enabled ? result : null); setNeedsSignIn(false); }
    } catch (error) {
      if (request === latest.current) {
        setData(null);
        setNeedsSignIn(error instanceof CoverRequestError && error.status === 401);
      }
    }
  }, []);
  useEffect(() => {
    const refresh = () => void load();
    const reset = () => { setData(null); setMessage(""); refresh(); };
    refresh();
    const timer = window.setInterval(refresh, 15000);
    window.addEventListener(authSessionChangedEvent, reset);
    window.addEventListener(activeOrganisationUpdatedEvent, reset);
    return () => {
      invalidate();
      window.clearInterval(timer);
      window.removeEventListener(authSessionChangedEvent, reset);
      window.removeEventListener(activeOrganisationUpdatedEvent, reset);
    };
  }, [load, invalidate]);
  if (showCover && needsSignIn) return <section className="rounded-md border border-slate-200 bg-white p-4">
    <Link className={actionClass} href="/signin?next=%2Fmy-roster%3Fcover%3D1">Sign in to view cover shifts</Link>
  </section>;
  if (!data || (!data.alerts.length && !data.offers.length && !message && !showCover)) return null;
  async function respond(body: object, success: string) {
    setBusy(true); setMessage("");
    try { await coverRequest(body); setMessage(success); if ("offerId" in body) onBooked(); }
    catch (cause) { setMessage(cause instanceof Error ? cause.message : "Could not record your response."); }
    finally { setBusy(false); void load(); }
  }
  return <section aria-label="Open cover" className="space-y-3 rounded-md border border-slate-200 bg-white p-4">
    <h2 className="font-semibold text-ink">Open cover</h2>
    {!data.offers.length && !data.alerts.length ? <p className="text-sm text-slate-600">No open offers.</p> : null}
    {data.alerts.map((alert) => <div key={`${alert.kind}:${alert.id}`} className="flex flex-wrap items-center gap-3 text-sm">
      <Phone size={16} aria-hidden="true" /><span>{alert.kind === "backup" ? "Backup escalation" : "Duty handoff"} · {alert.house} · {timing(alert)}</span>
      <button type="button" className={actionClass} disabled={busy || alert.acknowledged}
        onClick={() => void respond({ action: "ack", slotId: alert.id }, "Handoff acknowledged.")}>{alert.acknowledged ? "Acknowledged" : "Acknowledge"}</button>
    </div>)}
    {data.offers.map((offer) => <div key={offer.id} className="flex flex-wrap items-center gap-3 text-sm">
      <span>{offer.house} · {timing(offer)}</span><button type="button" className={actionClass} disabled={busy}
        onClick={() => void respond({ action: "accept", offerId: offer.id }, "Shift booked.")}>Accept shift</button>
    </div>)}
    <p role="status" className="text-sm text-slate-700">{message}</p>
  </section>;
}
