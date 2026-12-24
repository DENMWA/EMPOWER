import Link from "next/link";
import { AdminGate } from "@/components/admin/AdminGate";
import { NativeBillingWorkspace } from "@/components/billing/NativeBillingWorkspace";
import { PageHeader, Section, StatusBadge } from "@/components/ui";

export default function AdminBillingPage() {
  return (
    <AdminGate permission="billing">
      <PageHeader
        eyebrow="Finance"
        title="Invoicing"
        description="Agreements, delivered supports and participant invoices."
        actions={<>
          {process.env.PROVIDER_FUNDING_PILOT === "true" && process.env.VERCEL_ENV === "preview" &&
            process.env.VERCEL_GIT_COMMIT_REF === "staging/roster" &&
            <Link href="/admin/funding" className="rounded-md border border-teal-700 px-3 py-2 text-sm font-semibold text-teal-800">Participant funding</Link>}
          <StatusBadge label="NDIS ready" tone="green" />
        </>}
      />
      <Section>
        <NativeBillingWorkspace />
      </Section>
    </AdminGate>
  );
}
