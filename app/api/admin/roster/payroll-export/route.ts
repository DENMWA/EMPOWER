import { verifyServerAccess } from "@/lib/security/server-access";
import {
  buildPayrollCsv, parsePayrollPeriod, payrollPilotDatabase, payrollPilotOrgId, rosterPayrollExportEnabled,
  type PayrollAssignment, type PayrollStaff
} from "@/lib/roster-payroll-export";

export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
const limit = 500;
const roles = new Set(["owner", "admin", "sole_provider"]);
const isId = (id: unknown): id is string => typeof id === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id);
const error = (message: string, status: number) => Response.json({ error: message }, { status, headers });

async function readRows<T>(table: string, organisationId: string, filters: Record<string, string>) {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new Error("Payroll export is unavailable.");
  const query = new URLSearchParams({ ...filters, organisation_id: `eq.${organisationId}` });
  const response = await fetch(`${payrollPilotDatabase}/rest/v1/${table}?${query}`, {
    headers: { apikey: key, Authorization: `Bearer ${key}` }, cache: "no-store", signal: AbortSignal.timeout(8_000)
  });
  if (!response.ok) throw new Error("Payroll records could not be read.");
  return await response.json() as T[];
}

async function readStaff(table: "users" | "staff_invites", ids: unknown[], organisationId: string) {
  const keys = Array.from(new Set(ids.filter(isId)));
  const chunks = Array.from({ length: Math.ceil(keys.length / 50) }, (_, index) => keys.slice(index * 50, (index + 1) * 50));
  const staff = await Promise.all(chunks.map((chunk) => readRows<PayrollStaff & { id: string }>(table, organisationId, {
    select: table === "users" ? "id,name" : "id,name,employment_type",
    id: `in.(${chunk.join(",")})`
  })));
  return new Map(staff.flat().map((row) => [row.id, row]));
}

export async function GET(request: Request) {
  if (!rosterPayrollExportEnabled()) return error("Payroll export is unavailable.", 404);
  const access = await verifyServerAccess(request, "admin", "settings");
  if (!access.allowed) return error(access.reason, access.status);
  if (!roles.has(access.role) || access.organisationId !== payrollPilotOrgId) return error("Organisation-wide payroll access is required.", 403);

  const query = new URL(request.url).searchParams;
  const period = parsePayrollPeriod(query.get("start") || "", query.get("end") || "");
  if (!period) return error("Choose a valid payroll period of up to 31 days.", 400);

  try {
    const rows = await readRows<PayrollAssignment>("shift_staff", access.organisationId, {
      select: "staff_user_id,staff_invite_id,support_shifts!inner(id,source_roster_shift_id,start_time,actual_start_time,actual_end_time,shift_signed_off_by,shift_approved_at,shift_signoff_status,timezone,support_type)",
      "support_shifts.organisation_id": `eq.${access.organisationId}`,
      "support_shifts.status": "eq.completed",
      "support_shifts.or": `(and(actual_start_time.lt.${period.queryUntil},or(actual_end_time.gte.${period.queryFrom},actual_start_time.gte.${period.queryFrom})),and(actual_start_time.is.null,start_time.gte.${period.queryFrom},start_time.lt.${period.queryUntil}))`,
      order: "id.asc",
      limit: String(limit + 1)
    });
    if (rows.length > limit) return error("This period has too many shifts. Choose a shorter date range.", 422);
    const [users, invites] = await Promise.all([
      readStaff("users", rows.map((row) => row.staff_user_id), access.organisationId),
      readStaff("staff_invites", rows.map((row) => row.staff_invite_id), access.organisationId)
    ]);
    const result = buildPayrollCsv(period, rows, users, invites);
    if (!result.shiftCount) return error("There are no completed staff shifts in this period.", 422);
    return new Response(result.csv, { headers: {
      ...headers,
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="empowernotes-payroll-${period.start}-to-${period.end}.csv"`,
      "X-Payroll-Shift-Count": String(result.shiftCount),
      "X-Payroll-Unquantified-Count": String(result.reviewCount)
    } });
  } catch {
    return error("Payroll records could not be read. Try the export again.", 502);
  }
}
