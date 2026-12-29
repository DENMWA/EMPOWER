import { notFound } from "next/navigation";
import { AdminGate } from "@/components/admin/AdminGate";
import { XeroPayrollPanel } from "@/components/admin/XeroPayrollPanel";
import { pilotRedirectUri } from "@/lib/xero-payroll-server";

export const dynamic = "force-dynamic";

export default function PilotTimesheetsPage() {
  if (!pilotRedirectUri()) notFound();
  return <AdminGate permission="settings"><XeroPayrollPanel screen="timesheets" /></AdminGate>;
}
