import Link from "next/link";
import { ButtonLink, Section } from "@/components/ui";
import { JsonLd } from "@/components/seo/JsonLd";
import {
  AlertTriangle,
  ArrowRight,
  CalendarDays,
  ClipboardCheck,
  Clock3,
  CheckCircle2,
  FileText,
  FolderLock,
  Link2,
  Mic2,
  ReceiptText,
  ShieldCheck,
  Smartphone,
  Users,
  type LucideIcon
} from "lucide-react";
import { plans as pricingPlans } from "@/lib/pricing-data";

const workflows: Array<{ title: string; detail: string; icon: LucideIcon; href: string }> = [
  {
    title: "Document support",
    detail: "Write or dictate clear, professional notes.",
    icon: Mic2,
    href: "/ai-progress-notes"
  },
  {
    title: "Manage clients",
    detail: "Keep profiles, incidents and documents together.",
    icon: Users,
    href: "/features#client-records"
  },
  {
    title: "Roster teams",
    detail: "Coordinate houses, services and staff shifts.",
    icon: CalendarDays,
    href: "/features"
  },
  {
    title: "Invoice services",
    detail: "Turn completed support into checked invoices.",
    icon: ReceiptText,
    href: "/features"
  }
];

const heroRecords: Array<{ title: string; detail: string; icon: LucideIcon }> = [
  { title: "Progress note", detail: "Professional wording, ready to review.", icon: FileText },
  { title: "Incident report", detail: "Details, actions and follow-up.", icon: AlertTriangle },
  { title: "Client documents", detail: "Plans, agreements and reminders.", icon: FolderLock }
];

export default function HomePage() {
  const softwareJsonLd = {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: "EmpowerNotes",
    applicationCategory: "BusinessApplication",
    operatingSystem: "Web",
    inLanguage: "en-AU",
    areaServed: { "@type": "Country", name: "Australia" },
    audience: { "@type": "Audience", audienceType: "Australian disability support providers" },
    description: "Support documentation, client records, rostering and billing for Australian disability support providers.",
    offers: { "@type": "Offer", category: "Subscription" }
  };

  return (
    <>
      <JsonLd data={softwareJsonLd} />

      <section className="border-b border-slate-200 bg-white">
        <div className="mx-auto grid max-w-7xl gap-10 px-4 py-8 sm:px-6 sm:py-10 lg:grid-cols-[1fr_380px] lg:items-center lg:px-8">
          <div>
            <p className="mb-4 inline-flex items-center gap-2 rounded-md bg-mint px-3 py-1 text-sm font-semibold text-teal-900">
              <ShieldCheck size={16} aria-hidden="true" />
              Australian disability support software
            </p>
            <h1 className="max-w-3xl text-4xl font-bold leading-tight text-ink sm:text-6xl">
              EmpowerNotes for disability support teams
            </h1>
            <p className="mt-5 max-w-2xl text-lg leading-8 text-slate-600">
              Roster your team, record support, review incidents and prepare invoices in one workspace.
            </p>
            <div className="mt-7 flex flex-wrap gap-3">
              <ButtonLink href="/signup">Start free trial</ButtonLink>
              <ButtonLink href="/contact" variant="secondary">Book a demo</ButtonLink>
            </div>
            <div className="mt-7 flex flex-wrap gap-x-5 gap-y-2 text-sm font-semibold text-slate-600">
              {["14 days free", "No card required", "Works on mobile"].map((item) => (
                <span key={item} className="inline-flex items-center gap-2">
                  <CheckCircle2 size={16} className="text-teal-700" aria-hidden="true" />
                  {item}
                </span>
              ))}
            </div>
          </div>

          <MobileAppPreview />
        </div>
      </section>

      <section aria-labelledby="xero-payroll-heading" className="border-b border-teal-100 bg-teal-50">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-x-8 gap-y-4 px-4 py-5 sm:px-6 lg:px-8">
          <div className="flex min-w-0 items-start gap-3">
            <Link2 size={21} className="mt-0.5 shrink-0 text-teal-800" aria-hidden="true" />
            <div className="min-w-0">
              <h2 id="xero-payroll-heading" className="font-bold text-ink">Xero Payroll integration</h2>
              <p className="mt-1 text-sm leading-6 text-slate-700">
                Send approved staff hours from EmpowerNotes to Xero Payroll as draft timesheets.
              </p>
            </div>
          </div>
          <ButtonLink href="/contact" variant="secondary">Ask about Xero integration</ButtonLink>
        </div>
      </section>

      <Section>
        <div className="border-y border-slate-200 py-6">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <h2 className="text-2xl font-bold text-ink sm:text-3xl">From roster to approved hours</h2>
            <Link href="/features" className="inline-flex items-center gap-2 text-sm font-semibold text-teal-800 underline-offset-4 hover:underline">
              See the platform <ArrowRight size={16} aria-hidden="true" />
            </Link>
          </div>
          <RosterWorkflow />
        </div>
      </Section>

      <Section>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {workflows.map((item) => {
            const Icon = item.icon;
            return (
              <Link
                key={item.title}
                href={item.href}
                className="group min-h-48 rounded-md border border-slate-200 bg-white p-5 shadow-soft transition hover:-translate-y-1 hover:border-teal-300 hover:shadow-lift focus:outline focus:outline-2 focus:outline-offset-2 focus:outline-teal-700"
              >
                <span className="grid h-11 w-11 place-items-center rounded-md bg-mint text-teal-900">
                  <Icon size={20} aria-hidden="true" />
                </span>
                <h2 className="mt-5 text-lg font-bold text-ink">{item.title}</h2>
                <p className="mt-2 text-sm leading-6 text-slate-600">{item.detail}</p>
                <span className="mt-4 inline-flex items-center gap-1 text-sm font-semibold text-teal-800">
                  Open <ArrowRight size={15} className="transition group-hover:translate-x-1" aria-hidden="true" />
                </span>
              </Link>
            );
          })}
        </div>
      </Section>

      <Section>
        <div className="flex flex-wrap items-end justify-between gap-4">
          <h2 className="text-2xl font-bold text-ink sm:text-3xl">Plans and pricing</h2>
          <ButtonLink href="/pricing" variant="secondary">Compare plans</ButtonLink>
        </div>
        <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {pricingPlans.map((plan) => (
            <Link
              key={plan.name}
              href={plan.href}
              className={`group flex min-h-36 flex-col rounded-md border p-4 transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700 ${plan.highlighted ? "border-teal-400 bg-teal-50 hover:border-teal-700" : "border-slate-200 bg-white hover:border-teal-400"}`}
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-bold text-ink">{plan.shortName}</h3>
                <ArrowRight size={16} className="shrink-0 text-teal-800 transition group-hover:translate-x-0.5" aria-hidden="true" />
              </div>
              <p className="mt-3 flex flex-wrap items-baseline gap-x-1.5">
                <span className="text-2xl font-bold tabular-nums text-ink">{plan.price.replace("/month", "")}</span>
                {plan.selfService ? <span className="text-sm text-slate-600">/ month</span> : null}
              </p>
              <p className="mt-1 text-sm font-medium text-slate-700">{plan.userLimit}</p>
              {plan.highlighted ? <p className="mt-2 text-xs font-semibold text-teal-800">{plan.stepUp}</p> : null}
            </Link>
          ))}
        </div>
      </Section>

      <Section>
        <Link href="/ndis-documentation-health-check" className="group grid gap-5 rounded-md border border-teal-200 bg-teal-50 p-6 shadow-soft transition hover:-translate-y-1 hover:border-teal-300 hover:shadow-lift lg:grid-cols-[1fr_auto] lg:items-center lg:p-8">
          <div>
            <p className="text-sm font-semibold uppercase tracking-wide text-sea">Free health check</p>
            <h2 className="mt-2 text-3xl font-bold text-ink">NDIS documentation health check</h2>
            <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-700">Paste a de-identified progress note, incident report, evidence summary or billing record and get a practical readiness score.</p>
          </div>
          <span className="inline-flex min-h-11 items-center justify-center gap-2 rounded-md bg-sea px-4 text-sm font-semibold text-white">
            Check a sample <ArrowRight size={16} className="transition group-hover:translate-x-1" aria-hidden="true" />
          </span>
        </Link>
      </Section>

      <Section>
        <div className="grid gap-5 rounded-md border border-teal-200 bg-teal-50 p-6 shadow-soft lg:grid-cols-[1fr_auto] lg:items-center lg:p-8">
          <div>
            <h2 className="text-3xl font-bold text-ink">Ready when you are.</h2>
          </div>
          <ButtonLink href="/signup">Start free trial</ButtonLink>
        </div>
      </Section>
    </>
  );
}

function MobileAppPreview() {
  return (
    <div className="relative mx-auto w-full max-w-[370px]">
      <div className="absolute -left-5 top-10 hidden rounded-md border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-ink shadow-lift sm:flex sm:items-center sm:gap-2">
        <Smartphone size={16} className="text-teal-700" aria-hidden="true" />
        Mobile ready
      </div>
      <div className="rounded-[2rem] border border-slate-900 bg-slate-950 p-3 shadow-lift">
        <div className="overflow-hidden rounded-[1.55rem] bg-white">
          <div className="flex items-center justify-center bg-slate-950 py-2">
            <span className="h-1.5 w-20 rounded-full bg-slate-700" />
          </div>
          <div className="p-4">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <span className="grid h-9 w-9 place-items-center rounded-md bg-ink text-sm font-bold text-white">E</span>
                <div><p className="text-sm font-bold text-ink">EmpowerNotes</p><p className="text-xs text-slate-500">Community access</p></div>
              </div>
              <span className="rounded-md bg-emerald-50 px-2 py-1 text-xs font-bold text-emerald-700">Saved</span>
            </div>
            <div className="mt-4 grid gap-2">
              <div className="rounded-md border border-teal-100 bg-teal-50 p-3">
                <p className="text-xs font-semibold uppercase tracking-wide text-teal-900">Today</p>
                <p className="mt-1 text-base font-bold text-ink">Community access</p>
                <p className="mt-1 text-xs leading-5 text-slate-600">Client record, goals and staff actions in one place.</p>
              </div>
              {heroRecords.map((record) => {
                const Icon = record.icon;
                return (
                  <div key={record.title} className="flex gap-3 rounded-md border border-slate-200 bg-slate-50 p-3">
                    <span className="grid h-8 w-8 shrink-0 place-items-center rounded-md bg-white text-teal-800 shadow-sm"><Icon size={15} aria-hidden="true" /></span>
                    <div><p className="text-sm font-semibold text-ink">{record.title}</p><p className="mt-0.5 text-xs leading-5 text-slate-600">{record.detail}</p></div>
                  </div>
                );
              })}
            </div>
            <div className="mt-3 flex items-center justify-between rounded-md bg-ink p-3 text-white">
              <div><p className="text-sm font-semibold">Note ready</p><p className="mt-1 text-xs text-slate-300">Review and save</p></div>
              <Mic2 size={17} aria-hidden="true" />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function RosterWorkflow() {
  const steps = [
    { title: "Assign a shift", detail: "Tuesday · 9:00 am–1:00 pm", status: "Assigned", tone: "bg-sky-50 text-sky-800", icon: CalendarDays },
    { title: "Start and finish", detail: "Worker records actual shift times on mobile.", status: "Finished", tone: "bg-amber-50 text-amber-800", icon: Clock3 },
    { title: "Review and approve", detail: "Manager checks the recorded hours.", status: "Approved", tone: "bg-emerald-50 text-emerald-800", icon: ClipboardCheck }
  ];

  return (
    <ol aria-label="Example roster workflow" className="mt-5 grid gap-4 sm:grid-cols-3">
      {steps.map(({ title, detail, status, tone, icon: Icon }) => (
        <li key={title} className="flex min-w-0 flex-col items-start gap-2 border-l-2 border-teal-200 pl-3">
          <div className="flex flex-wrap items-center gap-2">
            <Icon size={17} className="shrink-0 text-teal-800" aria-hidden="true" />
            <h3 className="font-semibold text-ink">{title}</h3>
          </div>
          <p className="text-sm leading-5 text-slate-600">{detail}</p>
          <span className={`mt-auto rounded px-2 py-1 text-xs font-semibold ${tone}`}>{status}</span>
        </li>
      ))}
    </ol>
  );
}
