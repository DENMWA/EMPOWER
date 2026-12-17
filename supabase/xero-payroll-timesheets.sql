begin;

create table if not exists public.xero_payroll_connections (
  organisation_id uuid primary key references public.organisations(id),
  tenant_id uuid not null unique,
  connection_id uuid not null,
  tenant_name text not null,
  credentials text not null,
  refresh_lock_until timestamptz,
  connected_by uuid not null
);

create table if not exists public.xero_payroll_exports (
  id uuid primary key,
  organisation_id uuid not null references public.organisations(id),
  tenant_id uuid not null,
  employee_id uuid not null,
  period_start date not null,
  period_end date not null check (period_end >= period_start),
  source_shift_ids uuid[] not null,
  draft_id uuid,
  exported_by uuid not null,
  created_at timestamptz not null default now()
);

create index if not exists xero_payroll_exports_lookup
  on public.xero_payroll_exports (organisation_id, tenant_id, employee_id, period_start);

alter table public.xero_payroll_connections enable row level security;
alter table public.xero_payroll_exports enable row level security;
revoke all on public.xero_payroll_connections, public.xero_payroll_exports from public, anon, authenticated;
grant select, insert, update, delete on public.xero_payroll_connections, public.xero_payroll_exports to service_role;

create or replace function public.reserve_xero_payroll_export(
  export_id uuid, org_id uuid, xero_tenant uuid, employee uuid,
  starts date, ends date, shift_ids uuid[], actor_id uuid
) returns boolean
language plpgsql
set search_path = ''
as $$
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(org_id::text, 0));
  if not exists (
    select 1 from public.xero_payroll_connections c
    where c.organisation_id = org_id and c.tenant_id = xero_tenant
  ) or exists (
    select 1 from public.xero_payroll_exports e
    where e.organisation_id = org_id
      and (e.source_shift_ids && shift_ids or
        (e.tenant_id = xero_tenant and e.employee_id = employee
          and e.period_start <= ends and e.period_end >= starts))
  ) then
    return false;
  end if;
  insert into public.xero_payroll_exports
    (id, organisation_id, tenant_id, employee_id, period_start, period_end, source_shift_ids, exported_by)
  values (export_id, org_id, xero_tenant, employee, starts, ends, shift_ids, actor_id);
  return true;
end;
$$;

revoke all on function public.reserve_xero_payroll_export(uuid, uuid, uuid, uuid, date, date, uuid[], uuid)
  from public, anon, authenticated;
grant execute on function public.reserve_xero_payroll_export(uuid, uuid, uuid, uuid, date, date, uuid[], uuid)
  to service_role;

-- Preserve clock readings written by staff when the roster UI saves or approves.
create or replace function public.preserve_roster_payroll_clock()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.shift_signoff_status::text = 'approved' then
    new.actual_start_time := old.actual_start_time;
    new.actual_end_time := old.actual_end_time;
    new.shift_signed_off_by := old.shift_signed_off_by;
  end if;
  return new;
end;
$$;

drop trigger if exists preserve_roster_payroll_clock on public.support_shifts;
create trigger preserve_roster_payroll_clock before update on public.support_shifts
for each row execute function public.preserve_roster_payroll_clock();

commit;
