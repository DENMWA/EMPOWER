begin;
alter table public.support_shifts add column if not exists roster_series_id uuid;
create index if not exists support_shifts_roster_series_idx
  on public.support_shifts (organisation_id, roster_series_id, start_time)
  where roster_series_id is not null;

create or replace function public.save_roster_series_batch(
  org uuid, actor uuid, series uuid, target uuid, edit_future boolean,
  dates timestamptz[], ends timestamptz[], details jsonb, assignments jsonb,
  expected_ids uuid[]
) returns integer
language plpgsql
set search_path = ''
as $$
declare
  shift public.support_shifts%rowtype;
  affected uuid[];
  excluded uuid[];
  ids uuid[] := '{}';
  i integer;
  worker jsonb;
  first_start timestamptz;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(org::text, 0));
  for worker in select value from pg_catalog.jsonb_array_elements(assignments)
  loop
    if (worker->>'staff_user_id' is null and worker->>'staff_invite_id' is null)
      or (worker->>'staff_user_id' is not null and not exists (
        select 1 from public.users u where u.organisation_id = org and u.id = (worker->>'staff_user_id')::uuid
      ))
      or (worker->>'staff_invite_id' is not null and not exists (
        select 1 from public.staff_invites a where a.organisation_id = org and a.id = (worker->>'staff_invite_id')::uuid
          and lower(a.invite_status::text) not in ('suspended','resigned','terminated','on leave')
      )) then
      raise exception 'A staff assignment is no longer available.';
    end if;
  end loop;

  if target is null then
    if cardinality(dates) < 2 or cardinality(dates) > 104 or cardinality(dates) <> cardinality(ends) then
      raise exception 'Invalid series dates.';
    end if;
    if exists (select 1 from public.support_shifts s where s.organisation_id = org and s.roster_series_id = series) then
      raise exception 'This series already exists. Refresh the roster.';
    end if;
    affected := '{}';
    excluded := '{}';
  else
    select * into shift from public.support_shifts s
    where s.id = target and s.organisation_id = org and s.roster_series_id = series for update;
    if not found or shift.status::text <> 'scheduled' or shift.actual_start_time is not null
      or shift.actual_end_time is not null or shift.shift_approved_at is not null
      or coalesce(shift.shift_signoff_status::text, 'not_started') <> 'not_started'
      or shift.start_time <= now() then
      raise exception 'This shift has started or can no longer be edited.';
    end if;
    first_start := shift.start_time;
    select coalesce(array_agg(s.id order by s.start_time,s.id), '{}'), coalesce(array_agg(s.start_time order by s.start_time,s.id), '{}')
      into affected, dates
      from (select * from public.support_shifts r where r.organisation_id = org and r.roster_series_id = series
        and (r.id = target or (edit_future and r.start_time >= first_start))
        and r.start_time > now() and r.status::text = 'scheduled'
        and r.actual_start_time is null and r.actual_end_time is null and r.shift_approved_at is null
        and coalesce(r.shift_signoff_status::text, 'not_started') = 'not_started' for update) s;
    if affected is distinct from expected_ids then
      raise exception 'The series changed. Refresh the preview before saving.';
    end if;
    select array_agg((((d at time zone 'Australia/Sydney')::date + (details->>'start_time')::time) at time zone 'Australia/Sydney') order by ord),
           array_agg((((d at time zone 'Australia/Sydney')::date + (details->>'end_time')::time) at time zone 'Australia/Sydney') order by ord)
      into dates, ends from unnest(dates) with ordinality as t(d,ord);
    excluded := affected;
  end if;

  for i in 1..cardinality(dates)
  loop
    if dates[i] <= now() or ends[i] <= dates[i] then raise exception 'Choose future shifts with a valid start and finish.'; end if;
    if exists (
      select 1 from public.support_shifts s
      where s.organisation_id = org and not (s.id = any(excluded))
        and s.status::text not in ('cancelled','no_show')
        and s.participant_id = (details->>'participant_id')::uuid
        and s.start_time = dates[i] and s.end_time = ends[i]
        and s.support_type = (details->>'support_type')
        and s.location = (details->>'location')
    ) then raise exception 'A matching shift already exists.'; end if;
    if exists (
      select 1 from public.support_shifts s join public.shift_staff a on a.shift_id = s.id and a.organisation_id = org
      cross join lateral pg_catalog.jsonb_array_elements(assignments) w
      where s.organisation_id = org and not (s.id = any(excluded))
        and s.status::text not in ('cancelled','no_show')
        and s.start_time < ends[i] and s.end_time > dates[i]
        and (a.staff_user_id = (w->>'staff_user_id')::uuid or a.staff_invite_id = (w->>'staff_invite_id')::uuid)
    ) then raise exception 'An assigned worker already has an overlapping shift.'; end if;
    if i > 1 and dates[i] < ends[i-1] then raise exception 'The requested shifts overlap.'; end if;
  end loop;

  for i in 1..cardinality(dates)
  loop
    if target is null then
      insert into public.support_shifts (organisation_id,participant_id,title,support_type,location,
        service_location_id,start_time,end_time,timezone,status,roster_series_id,shift_instructions,
        staffing_ratio,note_required,note_completed,created_by,updated_by)
      values (org,(details->>'participant_id')::uuid,details->>'title',details->>'support_type',details->>'location',
        details->>'service_location_id',dates[i],ends[i],'Australia/Sydney','scheduled',series,
        details->>'instructions',details->>'ratio',true,false,actor,actor) returning id into shift.id;
    else
      update public.support_shifts s set participant_id = (details->>'participant_id')::uuid,
        title = details->>'title', support_type = details->>'support_type', location = details->>'location',
        service_location_id = details->>'service_location_id', start_time = dates[i], end_time = ends[i],
        shift_instructions = details->>'instructions', staffing_ratio = details->>'ratio',
        updated_by = actor, updated_at = now()
        where s.organisation_id = org and s.id = affected[i] returning id into shift.id;
    end if;
    delete from public.shift_staff a where a.organisation_id = org and a.shift_id = shift.id
      and not exists (select 1 from pg_catalog.jsonb_array_elements(assignments) w where
        a.staff_user_id is not distinct from (w->>'staff_user_id')::uuid and
        a.staff_invite_id is not distinct from (w->>'staff_invite_id')::uuid);
    for worker in select distinct value from pg_catalog.jsonb_array_elements(assignments)
    loop
      if not exists (select 1 from public.shift_staff a where a.organisation_id = org and a.shift_id = shift.id
        and a.staff_user_id is not distinct from (worker->>'staff_user_id')::uuid
        and a.staff_invite_id is not distinct from (worker->>'staff_invite_id')::uuid) then
        insert into public.shift_staff (organisation_id,shift_id,staff_user_id,staff_invite_id,role,status)
          values (org,shift.id,(worker->>'staff_user_id')::uuid,(worker->>'staff_invite_id')::uuid,'assigned worker','assigned');
      end if;
    end loop;
    ids := array_append(ids,shift.id);
  end loop;
  return cardinality(ids);
end;
$$;

revoke all on function public.save_roster_series_batch(uuid,uuid,uuid,uuid,boolean,timestamptz[],timestamptz[],jsonb,jsonb,uuid[]) from public, anon, authenticated;
grant execute on function public.save_roster_series_batch(uuid,uuid,uuid,uuid,boolean,timestamptz[],timestamptz[],jsonb,jsonb,uuid[]) to service_role;
commit;
