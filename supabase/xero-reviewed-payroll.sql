-- Roster staging only. Keep atomic duplicate protection shared with the earlier pilot.
alter table public.xero_payroll_exports add column if not exists review_snapshot jsonb;

create or replace function public.reserve_reviewed_xero_payroll_export(
  export_id uuid, org_id uuid, xero_tenant uuid, employee uuid,
  starts date, ends date, shift_ids uuid[], actor_id uuid, review_snapshot jsonb
) returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if org_id <> '89548377-5894-4b5f-95d2-2b2236bc1613'::uuid or
    coalesce(cardinality(shift_ids), 0) = 0 or
    jsonb_typeof(review_snapshot->'lines') is distinct from 'array' or
    jsonb_typeof(review_snapshot->'reviewedShifts') is distinct from 'array' then
    return false;
  end if;

  if not public.reserve_xero_payroll_export(export_id, org_id, xero_tenant, employee, starts, ends, shift_ids, actor_id) then
    return false;
  end if;

  update public.xero_payroll_exports e set review_snapshot = reserve_reviewed_xero_payroll_export.review_snapshot
    where e.id = export_id and e.organisation_id = org_id;
  return true;
end;
$$;

revoke all on function public.reserve_reviewed_xero_payroll_export(uuid, uuid, uuid, uuid, date, date, uuid[], uuid, jsonb)
  from public, anon, authenticated;
grant execute on function public.reserve_reviewed_xero_payroll_export(uuid, uuid, uuid, uuid, date, date, uuid[], uuid, jsonb)
  to service_role;
notify pgrst, 'reload schema';
