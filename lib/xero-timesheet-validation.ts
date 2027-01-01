import { isId, XeroError } from "@/lib/xero-payroll-server";

type JsonObject = Record<string, unknown>;

function object(value: unknown): JsonObject | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : undefined;
}

function validationText(value: unknown) {
  if (typeof value !== "string") return "";
  return value.slice(0, 600)
    .replace(/\b(?:bearer|basic)\s+\S+/gi, "[redacted]")
    .replace(/https?:\/\/\S+|\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b|\b[a-z0-9_-]{24,}(?:\.[a-z0-9_-]+)*/gi, "[redacted]")
    .replace(/[\x00-\x1f\x7f<>]/g, " ")
    .replace(/\s+/g, " ").trim().slice(0, 220);
}

export async function xeroTimesheetProblem(response: Response) {
  const body = object(await response.json().catch(() => null));
  const problem = object(body?.problem) || body;
  const fields = Array.isArray(problem?.invalidFields) ? problem.invalidFields.slice(0, 4) : [];
  const reasons = fields.flatMap((entry) => {
    const field = object(entry);
    const reason = validationText(field?.reason);
    const name = validationText(field?.name);
    return reason ? [name ? `${name}: ${reason}` : reason] : [];
  });
  if (!reasons.length) {
    const detail = validationText(problem?.detail) || validationText(problem?.title);
    if (detail) reasons.push(detail);
  }
  const reference = response.headers.get("xero-correlation-id") || body?.id;
  return [`HTTP ${response.status}`, ...reasons, ...(isId(reference) ? [`reference ${reference}`] : [])].join("; ");
}

export async function assertXeroTimesheetOrder(read: (path: string) => Promise<Response>, employee: string, start: string) {
  const unavailable = () => new XeroError("Xero timesheet history could not be verified. No draft was sent.", 502);
  // Xero AU v2 only accepts a period that starts after the employee's existing timesheets.
  for (let page = 1; page <= 5; page++) {
    const query = new URLSearchParams({ filter: `employeeId==${employee}`, page: String(page) });
    const response = await read(`/payroll.xro/2.0/Timesheets?${query}`);
    if (!response.ok) throw new XeroError(`Xero timesheet lookup failed (${await xeroTimesheetProblem(response)}). No draft was sent.`, 502);
    const body = object(await response.json().catch(() => null));
    if (!Array.isArray(body?.timesheets)) throw unavailable();
    let last = "";
    for (const entry of body.timesheets) {
      const row = object(entry);
      if (!isId(row?.employeeID) || row.employeeID.toLowerCase() !== employee.toLowerCase()) throw unavailable();
      const date = row.endDate;
      if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}(?:T|$)/.test(date)) throw unavailable();
      const key = date.slice(0, 10);
      if (key > last) last = key;
    }
    if (last >= start) {
      throw new XeroError(`Xero already has a timesheet ending ${last} for this employee. Choose a period after it. No draft was sent.`, 409);
    }
    const pagination = object(body.pagination);
    const pageCount = pagination?.pageCount;
    if (typeof pageCount === "number" && Number.isInteger(pageCount) && pageCount >= 0) {
      if (page >= pageCount) return;
    } else if (body.timesheets.length < 100) {
      return;
    }
  }
  throw unavailable();
}
