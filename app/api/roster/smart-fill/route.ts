import { NextResponse } from "next/server";
import { verifyServerAccess } from "@/lib/security/server-access";
import { resolveUserAccessContext } from "@/lib/security/user-access-context";
import { dispatchSmartFillEmails, smartFillEmailReady } from "@/lib/smart-fill/resend";
import { pilotIdPattern, smartFillCommand, smartFillEmailTransport, smartFillPilot } from "@/lib/smart-fill/server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;
const headers = { "Cache-Control": "private, no-store" };
const reply = (body: object, status = 200) => NextResponse.json(body, { status, headers });
const id = (value: unknown): value is string => typeof value === "string" && pilotIdPattern.test(value);

export async function GET(request: Request) {
  const tenant = smartFillPilot();
  if (!tenant) return reply({ enabled: false });
  const admin = new URL(request.url).searchParams.get("view") === "admin";
  const auth = await resolveUserAccessContext(request);
  if (!auth.context) return reply({ error: auth.error }, auth.status);
  const user = auth.context;
  if (user.organisationId !== tenant) return reply({ enabled: false });
  try {
    if (!admin) return reply(await smartFillCommand(tenant, user.userId, "staff"));
    const access = await verifyServerAccess(request, "admin", "scheduling", "rostering.manage");
    if (!access.allowed) return reply({ error: access.reason }, access.status);
    if (access.organisationId !== tenant || access.userId !== user.userId) return reply({ enabled: false });
    const data = await smartFillCommand(tenant, user.userId, "admin");
    return reply(data.enabled && user.activeHouseIds.includes(data.houseId)
      ? { ...data, emailTransport: smartFillEmailTransport(), emailReady: smartFillEmailReady() } : { enabled: false });
  } catch {
    return reply({ error: "Could not refresh cover." }, 503);
  }
}

export async function POST(request: Request) {
  const tenant = smartFillPilot();
  if (!tenant) return reply({ enabled: false }, 404);
  const raw = await request.text().catch(() => "");
  if (raw.length > 4096) return reply({ error: "Request is too large." }, 413);
  let body: Record<string, unknown>;
  try { body = JSON.parse(raw); if (!body || typeof body !== "object") throw new Error(); }
  catch { return reply({ error: "Choose a cover action." }, 400); }
  const action = String(body.action);
  const coordinator = ["open", "manual", "urgent", "preview", "email", "process_email"].includes(action);
  if (!coordinator && !["accept", "ack"].includes(action)) return reply({ error: "Unknown cover action." }, 400);
  if ((action === "open" && (!id(body.shiftId) || (body.assignmentId != null && !id(body.assignmentId)))) ||
    (["manual", "urgent", "ack"].includes(action) && !id(body.slotId)) ||
    (action === "manual" && (!id(body.workerId) || typeof body.reviewed !== "boolean")) ||
    (action === "accept" && !id(body.offerId)) ||
    (["email", "preview"].includes(action) && (!id(body.batchId) || !Array.isArray(body.slotIds) ||
      body.slotIds.length < 1 || body.slotIds.length > 15 || !body.slotIds.every(id))) ||
    (action === "email" && body.reviewed !== true)) {
    return reply({ error: "Choose valid cover details." }, 400);
  }
  const auth = await resolveUserAccessContext(request);
  if (!auth.context) return reply({ error: auth.error }, auth.status);
  const user = auth.context;
  if (user.organisationId !== tenant) return reply({ error: "Cover is not available in this workspace." }, 403);
  try {
    if (coordinator) {
      const access = await verifyServerAccess(request, "admin", "scheduling", "rostering.manage");
      if (!access.allowed) return reply({ error: access.reason }, access.status);
      if (access.organisationId !== tenant || access.userId !== user.userId) return reply({ error: "Workspace changed." }, 403);
      const data = await smartFillCommand(tenant, user.userId, "admin");
      if (!data.enabled || !user.activeHouseIds.includes(data.houseId)) return reply({ error: "Pilot house access is required." }, 403);
    }
    if ((action === "email" && smartFillEmailTransport() === "resend" || action === "process_email") && !smartFillEmailReady()) {
      return reply({ error: "The live cover email sender is not configured." }, 503);
    }
    if (action === "process_email") {
      await smartFillCommand(tenant, null, "tick");
      return reply(await dispatchSmartFillEmails(tenant));
    }
    const fields = ["shiftId","assignmentId","slotId","workerId","reviewed","offerId","slotIds","batchId"];
    const payload = Object.fromEntries(fields.filter((key) => body[key] !== undefined).map((key) => [key, body[key]]));
    const result = await smartFillCommand(tenant, user.userId, action, payload);
    if (!result.ok) return reply({ error: result.reason || "This cover action is no longer available." }, 409);
    if (action === "email" && smartFillEmailTransport() === "resend") {
      await dispatchSmartFillEmails(tenant, body.batchId as string).catch(() => null);
      return reply({ ...result, liveEmail: true });
    }
    if (action === "email" || action === "urgent") {
      const tick = await smartFillCommand(tenant, null, "tick").catch(() => null);
      return reply({ ...result, queued: !tick?.ok });
    }
    return reply(result);
  } catch {
    return reply({ error: "Could not complete this action. Refresh the roster and try again." }, 503);
  }
}
