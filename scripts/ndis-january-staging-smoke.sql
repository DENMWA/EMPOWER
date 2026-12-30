-- Staging only. Synthetic records are rolled back.
begin;
create temp table january_pricing_probe (
  organisation_id uuid, participant_id uuid, shift_id uuid, service_agreement_id uuid, service_date date,
  ndis_support_item_id uuid, support_item_number text, pricing_version_id uuid, rate numeric, quantity numeric,
  amount numeric, ndis_price_limit_used numeric
);
create trigger test_same_invoice_guard after insert or update on january_pricing_probe
  for each row execute function public.enforce_verified_ndis_registration_invoice_line();

do $$
declare
  tenant uuid := gen_random_uuid();
  other_tenant uuid := gen_random_uuid();
  participant uuid := gen_random_uuid();
  delivered uuid := gen_random_uuid();
  agreement uuid := gen_random_uuid();
  catalogue uuid := gen_random_uuid();
  item uuid := gen_random_uuid();
  registered_only uuid := gen_random_uuid();
  reviewer uuid := '4014fc7f-589e-49a8-ba09-85de89ba6408';
  cap numeric;
begin
  insert into public.organisations(id, name) values (tenant, 'NDIS test rolled back'), (other_tenant, 'NDIS other test rolled back');
  insert into public.organisation_profiles(organisation_id, organisation_name, abn)
    values (tenant, 'NDIS test', '12345678901'), (other_tenant, 'NDIS other test', '12345678902');
  insert into public.participants_or_clients(id, organisation_id, name) values (participant, tenant, 'Synthetic');
  insert into public.support_shifts(id, organisation_id, participant_id, start_time, end_time, timezone, status)
    values (delivered, tenant, participant, '2026-12-31T13:00:00Z', '2026-12-31T15:00:00Z', 'Australia/Sydney', 'completed');
  insert into public.service_agreements(id, organisation_id, participant_id, start_date, end_date, invoice_recipient_type)
    values (agreement, tenant, participant, '2026-12-01', '2027-01-31', 'plan_managed');

  begin
    insert into january_pricing_probe values (tenant,participant,delivered,agreement,'2026-12-31',null,'04_102_0125_6_1',null,163.46,2,326.92,163.46);
    raise exception 'Accepted a UTC-date bypass';
  exception when check_violation then null;
  end;
  begin
    insert into public.ndis_pricing_versions(id, status, effective_from, version_name)
      values (catalogue,'active','2027-01-01','Unverified test');
    raise exception 'Accepted unverified publication';
  exception when check_violation then null;
  end;

  insert into public.ndis_pricing_versions(id, status, effective_from, version_name, checksum, reviewed_at, activated_at, import_summary)
    values (catalogue,'active','2027-01-01','TEST ONLY - transaction rolls back',repeat('a',64),now(),now(),
            jsonb_build_object('verifiedRegistrationCatalogueChecksum',repeat('a',64)));
  insert into public.ndis_support_items(id,pricing_version_id,support_item_number,support_item_name,unit_type,price_limit,effective_from,metadata)
    values (item,catalogue,'04_102_0125_6_1','Community','hour',163.46,'2027-01-01','{"registrationPricing":{"kind":"differentiated","unregisteredLimit":130.77}}'),
      (registered_only,catalogue,'01_832_0138_1_1','SIL sleepover','each',311.79,'2027-01-01','{"registrationPricing":{"kind":"differentiated","unregisteredLimit":null}}');

  begin
    insert into january_pricing_probe values (tenant,participant,delivered,agreement,'2027-01-01',item,'04_102_0125_6_1',catalogue,163.46,2,326.92,163.46);
    raise exception 'Accepted missing registration evidence';
  exception when check_violation then null;
  end;

  insert into public.ndis_provider_registration_checks(organisation_id,provider_abn,registration_group,registration_status,effective_from,effective_to,verified_by,evidence_reference)
    values (tenant,'12345678901','0125','unregistered','2027-01-01','2027-01-05',reviewer,'synthetic case'),
      (tenant,'12345678901','0138','unregistered','2027-01-01','2027-01-05',reviewer,'synthetic case'),
      (other_tenant,'12345678902','0125','registered','2027-01-01','2027-01-05',reviewer,'synthetic case');

  select rate_limit into cap from public.resolve_verified_ndis_registration_rate(tenant,'2027-01-01',item,'04_102_0125_6_1',catalogue);
  if cap is distinct from 130.77 then raise exception 'Expected the lower rate'; end if;
  select rate_limit into cap from public.resolve_verified_ndis_registration_rate(other_tenant,'2027-01-01',item,'04_102_0125_6_1',catalogue);
  if cap is distinct from 163.46 then raise exception 'Expected the registered rate'; end if;
  if exists (select 1 from public.resolve_verified_ndis_registration_rate(tenant,'2027-01-06',item,'04_102_0125_6_1',catalogue)) then
    raise exception 'Accepted expired evidence';
  end if;

  insert into january_pricing_probe values (tenant,participant,delivered,agreement,'2027-01-01',item,'04_102_0125_6_1',catalogue,130.77,2,261.54,130.77);
  begin
    update january_pricing_probe set rate=163.46, amount=326.92;
    raise exception 'Accepted an above-limit rate';
  exception when check_violation then null;
  end;
  begin
    update january_pricing_probe set ndis_support_item_id=registered_only, support_item_number='01_832_0138_1_1',
      rate=311.79, quantity=1, amount=311.79, ndis_price_limit_used=311.79;
    raise exception 'Accepted a registration-only item';
  exception when check_violation then null;
  end;
end;
$$;

select 'staging registration and invoice guards passed; synthetic records rolled back' as result;
rollback;

