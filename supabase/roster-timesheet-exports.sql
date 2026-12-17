begin;

create table if not exists public.roster_timesheet_csv_exports (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id),
  period_start date not null,
  period_end date not null check (period_end >= period_start),
  row_count integer not null check (row_count > 0),
  exported_by uuid not null,
  exported_by_name text not null,
  created_at timestamptz not null default now()
);

create index if not exists roster_timesheet_csv_exports_history
  on public.roster_timesheet_csv_exports (organisation_id, created_at desc);

alter table public.roster_timesheet_csv_exports enable row level security;
revoke all on public.roster_timesheet_csv_exports from public, anon, authenticated;
grant select, insert on public.roster_timesheet_csv_exports to service_role;

commit;
