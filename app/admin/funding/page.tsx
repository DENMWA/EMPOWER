import Link from "next/link";
import { AdminGate } from "@/components/admin/AdminGate";
import { ParticipantFundingWorkspace } from "@/components/billing/ParticipantFundingWorkspace";
import { PageHeader, Section } from "@/components/ui";

export default function ParticipantFundingPage() {
  if (process.env.PROVIDER_FUNDING_PILOT !== "true" || process.env.VERCEL_ENV !== "preview" ||
      process.env.VERCEL_GIT_COMMIT_REF !== "staging/roster") {
    return <PageHeader title="Funding pilot unavailable" />;
  }
  return <AdminGate permission="billing">
    <PageHeader eyebrow="Organisation workspace" title="Participant funding"
      description="Provider allocations, forecast and delivered supports."
      actions={<Link href="/admin/billing" className="text-sm font-semibold text-teal-800 underline">Back to invoicing</Link>} />
    <Section><ParticipantFundingWorkspace /></Section>
  </AdminGate>;
}
