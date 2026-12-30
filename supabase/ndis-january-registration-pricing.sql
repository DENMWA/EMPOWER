-- Run after ndis-pricing-history.sql. No invoices or invoice lines are backfilled.
begin;

alter table public.organisation_profiles add column if not exists abn text;

create table if not exists public.ndis_provider_registration_checks (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id) on delete cascade,
  provider_abn text not null check (provider_abn ~ '^[0-9]{11}$'),
  registration_group text not null check (registration_group ~ '^[0-9]{4}$'),
  registration_status text not null check (registration_status in ('registered', 'unregistered')),
  effective_from date not null,
  effective_to date not null check (effective_to >= effective_from),
  verified_by uuid not null references auth.users(id),
  verified_at timestamptz not null default now(),
  evidence_reference text not null check (length(btrim(evidence_reference)) > 0)
);

create index if not exists ndis_registration_checks_tenant_group
  on public.ndis_provider_registration_checks (organisation_id, registration_group, effective_from, effective_to);
alter table public.ndis_provider_registration_checks enable row level security;
revoke all on public.ndis_provider_registration_checks from public, anon, authenticated;
grant select (registration_group, registration_status, effective_from, effective_to)
  on public.ndis_provider_registration_checks to authenticated;
grant select, insert, update, delete on public.ndis_provider_registration_checks to service_role;
drop policy if exists "billing managers read verified registration" on public.ndis_provider_registration_checks;
create policy "billing managers read verified registration" on public.ndis_provider_registration_checks
  for select to authenticated using (
    organisation_id = (select public.current_user_organisation_id())
    and (select public.current_user_can_manage_billing())
    and exists (select 1 from public.organisation_profiles p
      where p.organisation_id = ndis_provider_registration_checks.organisation_id
        and regexp_replace(p.abn, '[[:space:]]', '', 'g') = ndis_provider_registration_checks.provider_abn)
  );

alter table public.native_invoice_lines add column if not exists ndis_support_item_id uuid;

-- A separate audit record is not needed for catalogue provenance: use the existing
-- import checksum, explicit review and publication dates, and source filename.
create or replace function public.publish_verified_registration_catalogue(
  pricing_draft_id uuid, reviewer_id uuid, verified_checksum text
)
returns uuid
language plpgsql
security invoker set search_path = ''
as $$
begin
  if verified_checksum is null or verified_checksum !~ '^[a-f0-9]{64}$' then
    raise exception using errcode = '22023', message = 'Provide the SHA-256 of the final official NDIA workbook.';
  end if;
  update public.ndis_pricing_versions
    set import_summary = import_summary || jsonb_build_object('verifiedRegistrationCatalogueChecksum', verified_checksum)
    where id = pricing_draft_id and organisation_id is null and status = 'draft'
      and effective_from >= date '2027-01-01' and checksum = verified_checksum
      and source_filename ~* '\.xlsx$'
      and exists (select 1 from public.ndis_support_items where pricing_version_id = pricing_draft_id)
      and not exists (
        select 1 from public.ndis_support_items
        where pricing_version_id = pricing_draft_id and (
          coalesce(metadata #>> '{registrationPricing,kind}', '') not in ('common', 'differentiated')
          or (metadata #>> '{registrationPricing,kind}' = 'differentiated'
            and (support_item_number !~ '^[0-9]{2}_[0-9]{3}_[0-9]{4}_[0-9]+_[0-9]+(_[A-Za-z]+)*$'
              or coalesce(jsonb_typeof(metadata #> '{registrationPricing,unregisteredLimit}'), '') not in ('number', 'null')
              or (metadata #>> '{registrationPricing,unregisteredLimit}')::numeric >= price_limit
              or (metadata #>> '{registrationPricing,unregisteredLimit}')::numeric <= 0))
        )
      );
  if not found then
    raise exception using errcode = '22023', message = 'The reviewed January workbook checksum or registration coverage does not match this draft.';
  end if;
  return public.publish_platform_ndis_pricing(pricing_draft_id, reviewer_id);
end;
$$;
revoke all on function public.publish_verified_registration_catalogue(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.publish_verified_registration_catalogue(uuid, uuid, text) to service_role;

create or replace function public.require_final_ndis_registration_catalogue()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.organisation_id is null and new.status = 'active' and new.effective_from >= date '2027-01-01'
    and (coalesce(new.checksum, '') !~ '^[a-f0-9]{64}$'
      or new.import_summary->>'verifiedRegistrationCatalogueChecksum' is distinct from new.checksum) then
    raise exception using errcode = '23514', message = 'Verify the final official January catalogue before publication.';
  end if;
  return new;
end;
$$;
drop trigger if exists require_final_ndis_registration_catalogue on public.ndis_pricing_versions;
create trigger require_final_ndis_registration_catalogue before insert or update on public.ndis_pricing_versions
  for each row execute function public.require_final_ndis_registration_catalogue();

create or replace function public.resolve_verified_ndis_registration_rate(
  tenant_id uuid, service_day date, item_id uuid, item_code text, version_id uuid
)
returns table(rate_limit numeric, applied_status text)
language plpgsql stable security invoker set search_path = ''
as $$
declare
  item public.ndis_support_items%rowtype;
  latest_version uuid;
  check_count integer;
  registration text;
  group_code text;
  kind text;
  unregistered_cap numeric;
begin
  select v.id into latest_version
    from public.ndis_pricing_versions v
    where v.organisation_id is null and v.status in ('active', 'superseded')
      and v.effective_from between date '2027-01-01' and service_day
      and (v.effective_to is null or v.effective_to >= service_day)
      and v.reviewed_at is not null and v.activated_at is not null
      and v.checksum ~ '^[a-f0-9]{64}$'
      and v.import_summary->>'verifiedRegistrationCatalogueChecksum' = v.checksum
    order by v.effective_from desc, v.activated_at desc, v.id asc limit 1;

  if latest_version is null or version_id is distinct from latest_version then return; end if;
  select * into item from public.ndis_support_items n
    where n.id = item_id and n.pricing_version_id = latest_version and n.support_item_number = item_code
      and n.effective_from <= service_day and (n.effective_to is null or n.effective_to >= service_day)
      and n.price_limit > 0;
  if not found then return; end if;
  kind := item.metadata #>> '{registrationPricing,kind}';
  if kind = 'common' then
    return query select item.price_limit, 'common'::text;
    return;
  end if;
  if kind is distinct from 'differentiated' then return; end if;

  group_code := substring(item_code from '^[0-9]{2}_[0-9]{3}_([0-9]{4})_[0-9]+_[0-9]+(_[A-Za-z]+)*$');
  if group_code is null then return; end if;
  select count(*), min(c.registration_status) into check_count, registration
    from public.ndis_provider_registration_checks c
    join public.organisation_profiles p on p.organisation_id = c.organisation_id
    where c.organisation_id = tenant_id and c.registration_group = group_code
      and regexp_replace(p.abn, '[[:space:]]', '', 'g') = c.provider_abn
      and c.effective_from <= service_day and c.effective_to >= service_day;
  if check_count <> 1 then return; end if;

  if registration = 'registered' then
    return query select item.price_limit, registration;
  elsif registration = 'unregistered' and jsonb_typeof(item.metadata #> '{registrationPricing,unregisteredLimit}') = 'number' then
    unregistered_cap := (item.metadata #>> '{registrationPricing,unregisteredLimit}')::numeric;
    if unregistered_cap > 0 and unregistered_cap < item.price_limit then
      return query select unregistered_cap, registration;
    end if;
  end if;
end;
$$;
revoke all on function public.resolve_verified_ndis_registration_rate(uuid, date, uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.resolve_verified_ndis_registration_rate(uuid, date, uuid, text, uuid) to service_role;

create or replace function public.enforce_verified_ndis_registration_invoice_line()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  delivered_date date;
  funding_management text;
  allowed_rate numeric;
  provider_status text;
begin
  if tg_op = 'UPDATE' then
    if row(new.organisation_id, new.participant_id, new.shift_id, new.service_agreement_id, new.service_date,
           new.ndis_support_item_id, new.support_item_number, new.pricing_version_id, new.rate, new.quantity, new.amount, new.ndis_price_limit_used)
       is not distinct from
       row(old.organisation_id, old.participant_id, old.shift_id, old.service_agreement_id, old.service_date,
           old.ndis_support_item_id, old.support_item_number, old.pricing_version_id, old.rate, old.quantity, old.amount, old.ndis_price_limit_used) then
      return new;
    end if;
  end if;

  select (s.start_time at time zone coalesce(nullif(s.timezone, ''), 'Australia/Sydney'))::date
    into delivered_date from public.support_shifts s
    where s.id = new.shift_id and s.organisation_id = new.organisation_id and s.participant_id = new.participant_id;
  if new.service_date < date '2027-01-01' and (delivered_date is null or delivered_date < date '2027-01-01') then
    return new;
  end if;

  select a.invoice_recipient_type into funding_management
    from public.service_agreements a
    where a.id = new.service_agreement_id and a.organisation_id = new.organisation_id and a.participant_id = new.participant_id;
  if delivered_date is distinct from new.service_date or funding_management is null
    or funding_management not in ('plan_managed', 'agency_managed', 'self_managed') then
    raise exception using errcode = '23514', message = 'January pricing requires a verified service date and funding management type.';
  end if;

  select r.rate_limit, r.applied_status into allowed_rate, provider_status
  from public.resolve_verified_ndis_registration_rate(new.organisation_id, new.service_date, new.ndis_support_item_id, new.support_item_number, new.pricing_version_id) r;
  if allowed_rate is null or new.ndis_price_limit_used is distinct from allowed_rate or new.rate <= 0 or new.quantity <= 0
    or new.amount is distinct from round(new.quantity * new.rate, 2)
    or (funding_management = 'agency_managed' and provider_status = 'unregistered')
    or (funding_management <> 'self_managed' and new.rate > allowed_rate) then
    raise exception using errcode = '23514', message = 'January pricing blocked: verify the applicable catalogue rate and provider registration.';
  end if;
  return new;
end;
$$;
revoke all on function public.enforce_verified_ndis_registration_invoice_line() from public, anon, authenticated;
drop trigger if exists enforce_verified_ndis_registration_invoice_line on public.native_invoice_lines;
create trigger enforce_verified_ndis_registration_invoice_line
  after insert or update on public.native_invoice_lines
  for each row execute function public.enforce_verified_ndis_registration_invoice_line();

create or replace function public.sync_native_invoice_bundle(
  invoice_rows jsonb,
  invoice_line_rows jsonb
)
returns boolean
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  tenant_id uuid := public.current_user_organisation_id();
begin
  if tenant_id is null or not public.current_user_can_manage_billing() then
    raise exception 'Billing access is required.' using errcode = '42501';
  end if;

  if exists (
    select 1 from jsonb_array_elements(coalesce(invoice_rows, '[]'::jsonb)) row_data
    where (row_data->>'organisation_id')::uuid is distinct from tenant_id
  ) or exists (
    select 1 from jsonb_array_elements(coalesce(invoice_line_rows, '[]'::jsonb)) row_data
    where (row_data->>'organisation_id')::uuid is distinct from tenant_id
  ) then
    raise exception 'Cross-organisation invoice data is not permitted.' using errcode = '42501';
  end if;

  insert into public.native_invoices (
    id, organisation_id, participant_id, participant_ndis_number,
    invoice_number, recipient_name, recipient_email, billing_period_start,
    billing_period_end, invoice_date, due_date, status, payment_status,
    total_amount, created_by, created_at
  )
  select * from jsonb_to_recordset(coalesce(invoice_rows, '[]'::jsonb)) as row_data(
    id uuid, organisation_id uuid, participant_id uuid,
    participant_ndis_number text, invoice_number text, recipient_name text,
    recipient_email text, billing_period_start date, billing_period_end date,
    invoice_date date, due_date date, status text, payment_status text,
    total_amount numeric, created_by uuid, created_at timestamptz
  )
  on conflict (id) do update set
    participant_id = excluded.participant_id,
    participant_ndis_number = excluded.participant_ndis_number,
    invoice_number = excluded.invoice_number,
    recipient_name = excluded.recipient_name,
    recipient_email = excluded.recipient_email,
    billing_period_start = excluded.billing_period_start,
    billing_period_end = excluded.billing_period_end,
    invoice_date = excluded.invoice_date,
    due_date = excluded.due_date,
    status = excluded.status,
    payment_status = excluded.payment_status,
    total_amount = excluded.total_amount;

  insert into public.native_invoice_lines (
    id, organisation_id, invoice_id, shift_id, service_agreement_id,
    service_agreement_item_id, participant_id, service_date,
    support_item_number, support_item_name, description, quantity, unit_type,
    rate, amount, gst_code, pricing_version_id, pricing_version_name,
    ndis_price_limit_used, agreed_rate_used, evidence_status,
    price_check_status, approval_status, exception_reason, note_reference, ndis_support_item_id
  )
  select * from jsonb_to_recordset(coalesce(invoice_line_rows, '[]'::jsonb)) as row_data(
    id uuid, organisation_id uuid, invoice_id uuid, shift_id uuid,
    service_agreement_id uuid, service_agreement_item_id uuid,
    participant_id uuid, service_date date, support_item_number text,
    support_item_name text, description text, quantity numeric, unit_type text,
    rate numeric, amount numeric, gst_code text, pricing_version_id uuid,
    pricing_version_name text, ndis_price_limit_used numeric,
    agreed_rate_used numeric, evidence_status text, price_check_status text,
    approval_status text, exception_reason text, note_reference text, ndis_support_item_id uuid
  )
  on conflict (id) do update set
    invoice_id = excluded.invoice_id,
    shift_id = excluded.shift_id,
    service_agreement_id = excluded.service_agreement_id,
    service_agreement_item_id = excluded.service_agreement_item_id,
    participant_id = excluded.participant_id,
    service_date = excluded.service_date,
    support_item_number = excluded.support_item_number,
    support_item_name = excluded.support_item_name,
    description = excluded.description,
    quantity = excluded.quantity,
    unit_type = excluded.unit_type,
    rate = excluded.rate,
    amount = excluded.amount,
    gst_code = excluded.gst_code,
    pricing_version_id = excluded.pricing_version_id,
    pricing_version_name = excluded.pricing_version_name,
    ndis_price_limit_used = excluded.ndis_price_limit_used,
    agreed_rate_used = excluded.agreed_rate_used,
    evidence_status = excluded.evidence_status,
    price_check_status = excluded.price_check_status,
    approval_status = excluded.approval_status,
    exception_reason = excluded.exception_reason,
    note_reference = excluded.note_reference,
    ndis_support_item_id = excluded.ndis_support_item_id;

  return true;
end;
$$;

notify pgrst, 'reload schema';
commit;

