import Link from "next/link";
import { AdminGate } from "@/components/admin/AdminGate";
import { NativeBillingWorkspace } from "@/components/billing/NativeBillingWorkspace";
import { PageHeader, Section, StatusBadge } from "@/components/ui";
import { clientInvoicingPilotEnabled, getClientInvoicingEntry } from "@/lib/client-invoicing-entry";

export default function AdminBillingPage({ searchParams }: { searchParams: { clientId?: string | string[]; view?: string | string[] } }) {
  const pilot = clientInvoicingPilotEnabled(process.env);
  const entry = pilot ? getClientInvoicingEntry(searchParams) : undefined;
  return (
    <AdminGate permission="billing">
      <PageHeader
        eyebrow="Finance"
        title="Invoicing"
        description="Agreements, delivered supports and participant invoices."
        actions={<>
          {pilot && process.env.PROVIDER_FUNDING_PILOT === "true" &&
            <Link href="/admin/funding" className="rounded-md border border-teal-700 px-3 py-2 text-sm font-semibold text-teal-800">Participant funding</Link>}
          {!pilot ? <StatusBadge label="NDIS ready" tone="green" /> : null}
        </>}
      />
      <Section>
        <NativeBillingWorkspace key={entry ? JSON.stringify(entry) : "general-invoicing"} entry={entry} />
      </Section>
    </AdminGate>
  );
}

