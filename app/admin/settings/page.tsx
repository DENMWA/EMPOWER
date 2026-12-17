import Link from "next/link";
import { Activity, Building2, CalendarDays, Plug, ShieldCheck } from "lucide-react";
import { AdminGate } from "@/components/admin/AdminGate";
import { DataLifecyclePanel } from "@/components/admin/DataLifecyclePanel";
import { OrganisationBrandingForm } from "@/components/admin/OrganisationBrandingForm";
import { PresentationModeCard } from "@/components/admin/PresentationModeCard";
import { RosteringModeSettings } from "@/components/admin/RosteringModeSettings";
import { XeroPayrollPanel } from "@/components/admin/XeroPayrollPanel";
import { SupabaseSecurityPanel } from "@/components/auth/SupabaseSecurityPanel";
import { ProgressIntelligenceSettings } from "@/components/settings/progress/ProgressIntelligenceSettings";
import { PageHeader, Section } from "@/components/ui";
import { cn } from "@/lib/utils";

const sections = [
  { id: "organisation", label: "Organisation", icon: Building2 },
  { id: "rostering", label: "Rostering", icon: CalendarDays },
  { id: "integrations", label: "Integrations", icon: Plug },
  { id: "progress", label: "Progress tracking", icon: Activity },
  { id: "security", label: "Security & compliance", icon: ShieldCheck }
] as const;

type SettingsSection = (typeof sections)[number]["id"];
type SettingsSearchParams = { section?: string | string[]; xero?: string | string[] };

export default function AdminSettingsPage({ searchParams }: { searchParams?: SettingsSearchParams }) {
  // Xero returns to the settings root before the panel completes authorisation.
  const returningFromXero = searchParams?.xero === "returned" || searchParams?.xero === "cancelled";
  const selected = returningFromXero
    ? sections[2]
    : sections.find((section) => section.id === searchParams?.section) ?? sections[0];

  return (
    <AdminGate permission="settings">
      <PageHeader eyebrow="Admin" title="Settings" />
      <Section className="grid items-start gap-4 md:gap-6 lg:grid-cols-[13rem_minmax(0,1fr)]">
        <nav aria-label="Admin settings sections" className="lg:sticky lg:top-24">
          <ul className="grid grid-cols-2 gap-1.5 sm:grid-cols-3 lg:grid-cols-1">
            {sections.map(({ id, label, icon: Icon }) => {
              const active = selected.id === id;

              return (
                <li key={id} className="min-w-0">
                  <Link
                    href={`/admin/settings?section=${id}`}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "flex h-full min-h-11 items-center gap-2 rounded-md px-2.5 py-2 text-sm font-semibold leading-snug focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700",
                      active ? "bg-teal-50 text-teal-900 ring-1 ring-inset ring-teal-200" : "text-slate-700 hover:bg-slate-100 hover:text-ink"
                    )}
                  >
                    <Icon size={17} className="shrink-0" aria-hidden="true" />
                    <span className="min-w-0 break-words">{label}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
        <section className="min-w-0" aria-labelledby="settings-section-heading">
          <h2 id="settings-section-heading" className="mb-3 text-lg font-semibold text-ink">{selected.label}</h2>
          <div className="space-y-4" key={selected.id}>
            <SettingsContent section={selected.id} />
          </div>
        </section>
      </Section>
    </AdminGate>
  );
}

function SettingsContent({ section }: { section: SettingsSection }) {
  switch (section) {
    case "organisation":
      return <><OrganisationBrandingForm /><PresentationModeCard /></>;
    case "rostering":
      return <RosteringModeSettings />;
    case "integrations":
      return <XeroPayrollPanel />;
    case "progress":
      return <ProgressIntelligenceSettings />;
    case "security":
      return <><SupabaseSecurityPanel /><DataLifecyclePanel /></>;
  }
}
