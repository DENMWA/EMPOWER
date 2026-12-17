import { AdminGate } from "@/components/admin/AdminGate";
import { RosterPage } from "@/components/roster/RosterPage";
import { ServerFeatureGate } from "@/components/subscription/ServerFeatureGate";

export default function AdminSchedulingPage({ searchParams }: { searchParams?: { view?: string | string[] } }) {
  return (
    <AdminGate permission="scheduling">
      <ServerFeatureGate category="billing" feature="schedulingEnabled" title="Scheduling is not available on this plan">
        <RosterPage key={searchParams?.view === "timesheets" ? "timesheets" : "calendar"} initialView={searchParams?.view === "timesheets" ? "timesheets" : "calendar"} />
      </ServerFeatureGate>
    </AdminGate>
  );
}
