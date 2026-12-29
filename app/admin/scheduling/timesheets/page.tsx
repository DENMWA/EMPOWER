import { notFound } from "next/navigation";
import { AdminGate } from "@/components/admin/AdminGate";
import { XeroPayrollPanel } from "@/components/admin/XeroPayrollPanel";
import { RosterPayrollExport } from "@/components/admin/RosterPayrollExport";
import { defaultPayrollPeriod, rosterPayrollExportEnabled } from "@/lib/roster-payroll-export";
import { pilotRedirectUri } from "@/lib/xero-payroll-server";
import { PageHeader, Section } from "@/components/ui";

export const dynamic = "force-dynamic";

export default function PilotTimesheetsPage() {
  const exportEnabled = rosterPayrollExportEnabled();
  const xeroEnabled = Boolean(pilotRedirectUri());
  if (!exportEnabled && !xeroEnabled) notFound();
  return (
    <AdminGate permission="settings">
      <PageHeader title="Timesheets" />
      <Section className="grid gap-4">
        {exportEnabled ? <RosterPayrollExport defaultPeriod={defaultPayrollPeriod()} /> : null}
        {xeroEnabled ? <XeroPayrollPanel screen="timesheets" /> : null}
      </Section>
    </AdminGate>
  );
}
