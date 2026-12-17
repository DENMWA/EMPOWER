import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { AdminGate } from "@/components/admin/AdminGate";
import { XeroPayrollPanel } from "@/components/admin/XeroPayrollPanel";
import { ServerFeatureGate } from "@/components/subscription/ServerFeatureGate";
import { PageHeader, Section } from "@/components/ui";

export default function AdminRosterTimesheetsPage() {
  return (
    <AdminGate permission="scheduling">
      <ServerFeatureGate category="billing" feature="schedulingEnabled" title="Scheduling is not available on this plan">
        <PageHeader
          eyebrow="Rostering"
          title="Timesheets"
          actions={
            <Link href="/admin/scheduling" className="inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-teal-800 hover:underline">
              <ArrowLeft size={17} aria-hidden="true" />Back to roster
            </Link>
          }
        />
        <Section>
          <XeroPayrollPanel screen="timesheets" />
        </Section>
      </ServerFeatureGate>
    </AdminGate>
  );
}
