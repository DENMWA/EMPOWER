import { pilotIdPattern, smartFillCommand, smartFillEmailTransport, smartFillPilot } from "./server";

type CoverEmailJob = {
  id: string;
  to: string;
  message: { name: string; shifts: { house: string; when: string }[] };
};

function config() {
  if (!smartFillPilot() || smartFillEmailTransport() !== "resend" || process.env.VERCEL_ENV !== "preview" ||
      process.env.VERCEL_GIT_COMMIT_REF !== "staging/roster") return null;
  const key = process.env.RESEND_API_KEY?.trim();
  const from = process.env.RESEND_FROM_EMAIL?.trim() || "EmpowerNotes <invites@empowernotes.org>";
  const recipients = new Set((process.env.SMART_FILL_EMAIL_TEST_RECIPIENTS || "").split(",")
    .map((email) => email.trim().toLowerCase()).filter((email) => /^[^\s,@]+@[^\s,@]+\.[^\s,@]+$/.test(email)));
  try {
    const url = new URL(process.env.SMART_FILL_EMAIL_APP_URL || "");
    if (!key || !recipients.size || url.protocol !== "https:" || url.pathname !== "/" || url.search || url.hash || url.username || url.password ||
        ["empowernotes.org","www.empowernotes.org",process.env.VERCEL_PROJECT_PRODUCTION_URL].includes(url.hostname)) return null;
    return { key, from, recipients, link: new URL("/my-roster?cover=1", url).href };
  } catch { return null; }
}

export function smartFillEmailReady() {
  return Boolean(config());
}

function escapeHtml(value: string) {
  const entities: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  return value.replace(/[&<>"']/g, (character) => entities[character]);
}

async function submit(job: CoverEmailJob, settings: NonNullable<ReturnType<typeof config>>) {
  const { name, shifts } = job.message;
  const items = shifts.map(({ when, house }) => `${when} | ${house}`);
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(4500),
      headers: { Authorization: `Bearer ${settings.key}`, "Content-Type": "application/json", "Idempotency-Key": job.id },
      body: JSON.stringify({
        from: settings.from, to: [job.to], subject: "EmpowerNotes: Shifts needing cover",
        text: `Hi ${name},\n\nOpen shifts:\n${items.join("\n")}\n\nView shifts: ${settings.link}\nSign in to accept a shift.`,
        html: `<p>Hi ${escapeHtml(name)},</p><p>Open shifts:</p><ul>${items.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul><p><a href="${escapeHtml(settings.link)}">View shifts</a></p><p>Sign in to accept a shift.</p>`
      })
    });
    const body = await response.json().catch(() => null);
    if (response.ok && typeof body?.id === "string" && pilotIdPattern.test(body.id)) {
      return { status: "submitted", reference: body.id };
    }
    return { status: [400, 401, 403, 404, 422, 429].includes(response.status) ? "failed" : "uncertain" };
  } catch {
    return { status: "uncertain" };
  }
}

export async function dispatchSmartFillEmails(tenant: string, batchId?: string) {
  const settings = config();
  if (!settings || tenant !== smartFillPilot()) return { ran: false, submitted: 0 };
  let submitted = 0;
  const deadline = performance.now() + 15000;
  for (let attempt = 0; attempt < 4 && performance.now() < deadline; attempt++) {
    const claim: { ok?: boolean; skipped?: boolean; job?: CoverEmailJob } = await smartFillCommand(tenant, null, "claim_email", { batchId });
    if (!claim.job) { if (claim.skipped) continue; break; }
    const outcome = settings.recipients.has(claim.job.to.trim().toLowerCase())
      ? await submit(claim.job, settings) : { status: "failed" };
    const saved = await smartFillCommand(tenant, null, "finish_email", { jobId: claim.job.id, ...outcome });
    if (!saved.ok) throw new Error("Email outcome could not be recorded.");
    if (outcome.status === "submitted") submitted++;
  }
  return { ran: true, submitted };
}
