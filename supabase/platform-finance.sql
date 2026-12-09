-- Apply in the authorised staging project before testing Finance.
begin;

create table if not exists public.platform_finance_manual (
  record_key text primary key,
  record jsonb not null check (jsonb_typeof(record) = 'object'),
  updated_at timestamptz not null default now()
);

create table if not exists public.platform_finance_audit (
  id bigint generated always as identity primary key,
  actor_id uuid not null,
  record_key text not null,
  previous_record jsonb,
  new_record jsonb not null,
  created_at timestamptz not null default now()
);

create table if not exists public.platform_finance_sync (
  source text primary key check (source = 'stripe'),
  attempted_at timestamptz not null,
  snapshot jsonb,
  error text not null default ''
);

alter table public.platform_finance_manual enable row level security;
alter table public.platform_finance_audit enable row level security;
alter table public.platform_finance_sync enable row level security;
revoke all on public.platform_finance_manual, public.platform_finance_audit, public.platform_finance_sync from public, anon, authenticated;
grant select, insert, update on public.platform_finance_manual, public.platform_finance_sync to service_role;
grant select, insert on public.platform_finance_audit to service_role;
grant usage on sequence public.platform_finance_audit_id_seq to service_role;

create or replace function public.save_platform_finance_records(finance_actor uuid, finance_entries jsonb)
returns integer language plpgsql security invoker set search_path = '' as $$
declare
  item jsonb;
  entry_key text;
  before_record jsonb;
  after_record jsonb;
  changed integer := 0;
begin
  for item in select value from pg_catalog.jsonb_array_elements(finance_entries) order by value->>'key'
  loop
    entry_key := item->>'key';
    after_record := item->'record';
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('platform-finance:' || entry_key, 0));
    select record into before_record from public.platform_finance_manual where record_key = entry_key;
    if before_record is not distinct from after_record then continue; end if;
    insert into public.platform_finance_manual (record_key, record) values (entry_key, after_record)
      on conflict (record_key) do update set record = excluded.record, updated_at = now();
    insert into public.platform_finance_audit (actor_id, record_key, previous_record, new_record)
      values (finance_actor, entry_key, before_record, after_record);
    changed := changed + 1;
  end loop;
  return changed;
end;
$$;

create or replace function public.save_platform_finance_sync(finance_attempt timestamptz, finance_snapshot jsonb, finance_error text)
returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  insert into public.platform_finance_sync (source, attempted_at, snapshot, error)
    values ('stripe', finance_attempt, finance_snapshot, finance_error)
    on conflict (source) do update set attempted_at = excluded.attempted_at,
      snapshot = coalesce(excluded.snapshot, platform_finance_sync.snapshot), error = excluded.error
    where platform_finance_sync.attempted_at <= excluded.attempted_at;
  return found;
end;
$$;

revoke all on function public.save_platform_finance_records(uuid, jsonb), public.save_platform_finance_sync(timestamptz, jsonb, text) from public, anon, authenticated;
grant execute on function public.save_platform_finance_records(uuid, jsonb), public.save_platform_finance_sync(timestamptz, jsonb, text) to service_role;
notify pgrst, 'reload schema';
commit;
