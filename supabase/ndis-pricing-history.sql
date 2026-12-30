-- Apply after scheduling-native-invoicing-phase1.sql and central-ndis-pricing-monitor.sql.
begin;

alter policy "authenticated users view available pricing" on public.ndis_pricing_versions
  to authenticated
  using (
    (organisation_id is null and status in ('active', 'superseded'))
    or organisation_id = public.current_user_organisation_id()
  );

alter policy "authenticated users view available support items" on public.ndis_support_items
  to authenticated
  using (
    exists (
      select 1 from public.ndis_pricing_versions pv
      where pv.id = ndis_support_items.pricing_version_id
        and ((pv.organisation_id is null and pv.status in ('active', 'superseded'))
          or pv.organisation_id = public.current_user_organisation_id())
    )
  );

create or replace function public.publish_platform_ndis_pricing(pricing_draft_id uuid, reviewer_id uuid)
returns uuid
language plpgsql
security invoker set search_path = ''
as $$
declare
  draft public.ndis_pricing_versions%rowtype;
  latest_date date;
  expected_rows integer;
  actual_rows integer;
begin
  perform pg_catalog.pg_advisory_xact_lock(824130625);

  select * into draft from public.ndis_pricing_versions
  where id = pricing_draft_id and organisation_id is null and status = 'draft'
  for update;
  if not found then
    raise exception using errcode = '22023', message = 'The platform pricing draft was not found.';
  end if;

  select max(effective_from) into latest_date from public.ndis_pricing_versions
  where organisation_id is null and status in ('active', 'superseded');
  if latest_date is not null and draft.effective_from <= latest_date then
    raise exception using errcode = '22023', message = 'The draft must start after the latest published pricing version. Review the official effective date.';
  end if;

  expected_rows := (draft.import_summary->>'rows')::integer;
  select count(*) into actual_rows from public.ndis_support_items where pricing_version_id = draft.id;
  if expected_rows is null or expected_rows < 1 or actual_rows <> expected_rows
    or not exists (
      select 1 from public.ndis_pricing_import_jobs
      where result_pricing_version_id = draft.id and organisation_id is null and status = 'completed'
    ) then
    raise exception using errcode = '22023', message = 'The catalogue import is incomplete. Import the complete file before publishing.';
  end if;

  update public.ndis_pricing_versions
    set status = 'superseded', effective_to = least(effective_to, draft.effective_from - 1)
    where organisation_id is null and status = 'active';

  update public.ndis_pricing_versions
    set status = 'active', reviewed_by = reviewer_id, reviewed_at = now(),
      activated_by = reviewer_id, activated_at = now()
    where id = draft.id;

  update public.ndis_pricing_source_monitors
    set status = 'current', alert_status = 'resolved', detail = 'The reviewed official pricing version is published.',
      published_version_id = draft.id, updated_at = now()
    where id = 'official-ndis' and draft_version_id = draft.id;

  return draft.id;
end;
$$;
revoke all on function public.publish_platform_ndis_pricing(uuid, uuid) from public, anon, authenticated;
grant execute on function public.publish_platform_ndis_pricing(uuid, uuid) to service_role;
notify pgrst, 'reload schema';
commit;
