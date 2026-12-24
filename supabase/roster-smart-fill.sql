-- Apply only to an isolated staging database, after the current roster, membership,
-- service location, availability and credential migrations. No pilot is enabled by this file.
begin;

create table if not exists public.smart_fill_pilots (
  organisation_id uuid primary key references public.organisations(id),
  house_id text not null,
  approved_label text not null check (length(trim(approved_label)) between 1 and 48),
  timezone text not null default 'Australia/Sydney' check (timezone = 'Australia/Sydney'),
  enabled boolean not null default false,
  foreign key (organisation_id, house_id) references public.service_locations(organisation_id, id)
);

-- Concrete handoff windows supplied by the duty roster, not a rotation engine.
create table if not exists public.smart_fill_duty_windows (
  organisation_id uuid not null references public.smart_fill_pilots,
  starts_at timestamptz not null,
  ends_at timestamptz not null check (ends_at > starts_at),
  duty_user uuid not null,
  backup_user uuid not null check (backup_user <> duty_user),
  primary key (organisation_id, starts_at)
);

create table if not exists public.smart_fill_workers (
  organisation_id uuid not null references public.smart_fill_pilots,
  user_id uuid not null,
  staff_invite_id uuid not null references public.staff_invites(id),
  verified_mobile text check (verified_mobile ~ '^\+614[0-9]{8}$'),
  sms_opted_in_at timestamptz,
  max_weekly_minutes integer check (max_weekly_minutes between 120 and 2280),
  reviewed_until timestamptz,
  simulate_sms_failure boolean not null default false,
  simulate_email_failure boolean not null default false,
  primary key (organisation_id, user_id),
  unique (organisation_id, staff_invite_id),
  unique (verified_mobile)
);

-- Positive provider verification, separate from a credential's self-reported status.
create table if not exists public.smart_fill_clearances (
  organisation_id uuid not null references public.smart_fill_pilots,
  credential_id uuid not null references public.staff_credentials(id) on delete cascade,
  verified_by uuid not null references public.users(id),
  verified_at timestamptz not null,
  verified_until date not null,
  primary key (organisation_id, credential_id)
);

create table if not exists public.smart_fill_shift_rules (
  organisation_id uuid not null references public.smart_fill_pilots,
  shift_id uuid primary key references public.support_shifts(id),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  participant_id uuid not null,
  support_type text,
  staffing_ratio text not null,
  required_credentials text[] not null check (cardinality(required_credentials) > 0),
  ordinary_schads_reviewed boolean not null default false,
  reviewed_by uuid not null references public.users(id)
);

create table if not exists public.smart_fill_slots (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.smart_fill_pilots,
  shift_id uuid not null references public.support_shifts(id),
  original_assignment_id uuid unique,
  opened_by uuid not null,
  opened_at timestamptz not null default now(),
  mode text not null default 'open' check (mode in ('open','sms','duty','filled')),
  cutoff timestamptz,
  booked_user uuid,
  booked_via text,
  duty_user uuid,
  backup_user uuid,
  handoff_reason text,
  handoff_at timestamptz,
  backup_at timestamptz,
  acknowledged_at timestamptz
);
create index if not exists smart_fill_shift_slots on public.smart_fill_slots(organisation_id, shift_id);

create table if not exists public.smart_fill_batches (
  id uuid primary key,
  organisation_id uuid not null references public.smart_fill_pilots,
  actor_id uuid not null,
  slot_ids uuid[] not null
);
alter table public.smart_fill_batches
  add column if not exists preview_key text,
  add column if not exists previewed_at timestamptz,
  add column if not exists approved_at timestamptz;
create table if not exists public.smart_fill_offers (
  id uuid primary key default gen_random_uuid(),
  slot_id uuid not null references public.smart_fill_slots,
  worker_id uuid not null,
  channel text not null check (channel in ('sms','email')),
  batch_id uuid references public.smart_fill_batches,
  code text unique,
  expires_at timestamptz not null,
  state text not null default 'open' check (state in ('open','withdrawn','booked','failed')),
  check ((channel = 'sms') = (code is not null)),
  check ((channel = 'email') = (batch_id is not null)),
  unique (batch_id, slot_id, worker_id)
);
create unique index if not exists smart_fill_sms_once on public.smart_fill_offers(slot_id, worker_id) where channel = 'sms';
create index if not exists smart_fill_worker_offers on public.smart_fill_offers(worker_id, channel, expires_at) where state = 'open';

create table if not exists public.smart_fill_jobs (
  id text primary key,
  organisation_id uuid not null references public.smart_fill_pilots,
  worker_id uuid not null,
  kind text not null check (kind in ('sms','email','duty','backup','confirmation')),
  offer_id uuid references public.smart_fill_offers,
  batch_id uuid references public.smart_fill_batches,
  slot_id uuid references public.smart_fill_slots,
  state text not null default 'queued' check (state in ('queued','simulated','failed','withdrawn')),
  simulator_message jsonb,
  created_at timestamptz not null default now()
);
alter table public.smart_fill_jobs
  add column if not exists approved_recipient_key text,
  add column if not exists email_transport text not null default 'simulator',
  add column if not exists send_started_at timestamptz,
  add column if not exists provider_reference text;
alter table public.smart_fill_jobs drop constraint if exists smart_fill_jobs_state_check;
alter table public.smart_fill_jobs add constraint smart_fill_jobs_state_check
  check (state in ('queued','simulated','failed','withdrawn','sending','submitted','uncertain'));
alter table public.smart_fill_jobs drop constraint if exists smart_fill_jobs_email_transport_check;
alter table public.smart_fill_jobs add constraint smart_fill_jobs_email_transport_check check (email_transport in ('simulator','resend'));
create index if not exists smart_fill_queued_jobs on public.smart_fill_jobs(organisation_id, created_at) where state = 'queued';

create table if not exists public.smart_fill_replies (
  organisation_id uuid not null references public.smart_fill_pilots,
  event_id uuid not null,
  result jsonb not null,
  primary key (organisation_id, event_id)
);

do $$
declare name text;
begin
  foreach name in array array['pilots','duty_windows','workers','clearances','shift_rules','slots','batches','offers','jobs','replies'] loop
    execute format('alter table public.smart_fill_%I enable row level security', name);
    execute format('revoke all on public.smart_fill_%I from public, anon, authenticated', name);
    execute format('grant select, insert, update, delete on public.smart_fill_%I to service_role', name);
  end loop;
end $$;

create or replace function public.smart_fill_now()
returns timestamptz language sql volatile security invoker set search_path = public, pg_temp as $$
  select clock_timestamp();
$$;

create or replace function public.smart_fill_valid_worker(tenant uuid, worker uuid)
returns boolean language sql stable security invoker set search_path = public, pg_temp as $$
  select exists (
    select 1 from smart_fill_workers w
    join organisation_memberships m on (m.organisation_id,m.user_id) = (w.organisation_id,w.user_id)
    join staff_invites i on (i.organisation_id,i.id) = (w.organisation_id,w.staff_invite_id)
    join organisation_invites oi on (oi.organisation_id,oi.staff_invite_id,oi.auth_user_id) = (w.organisation_id,w.staff_invite_id,w.user_id)
    join users u on u.id = w.user_id
    where w.organisation_id = tenant and w.user_id = worker and m.access_status = 'active'
      and lower(i.invite_status) = 'active' and oi.status = 'accepted'
      and lower(oi.email) = lower(u.email) and lower(i.email) = lower(u.email)
  );
$$;

create or replace function public.smart_fill_eligible(slot public.smart_fill_slots, worker uuid, manual_review boolean)
returns boolean language plpgsql volatile security invoker set search_path = public, pg_temp as $$
declare
  w smart_fill_workers;
  s support_shifts;
  p smart_fill_pilots;
  r smart_fill_shift_rules;
  local_start timestamp;
  local_end timestamp;
  work_minutes numeric;
  week_start timestamptz;
  at_time timestamptz := smart_fill_now();
  employment text;
begin
  select * into w from smart_fill_workers where organisation_id = slot.organisation_id and user_id = worker;
  if not found or not smart_fill_valid_worker(slot.organisation_id, worker) then return false; end if;
  select * into p from smart_fill_pilots where organisation_id = slot.organisation_id and enabled;
  if not found then return false; end if;
  select * into s from support_shifts where id = slot.shift_id and organisation_id = slot.organisation_id
    and service_location_id = p.house_id and status = 'scheduled' and start_time > at_time;
  if not found then return false; end if;
  select * into r from smart_fill_shift_rules where shift_id = s.id and organisation_id = s.organisation_id
    and starts_at = s.start_time and ends_at = s.end_time and participant_id = s.participant_id
    and support_type is not distinct from s.support_type and staffing_ratio = s.staffing_ratio;
  if not found then return false; end if;
  local_start := s.start_time at time zone p.timezone;
  local_end := s.end_time at time zone p.timezone;
  if not exists (select 1 from service_locations where organisation_id = p.organisation_id and id = p.house_id and status = 'active')
     or not exists (select 1 from participants_or_clients where organisation_id = p.organisation_id and id = s.participant_id and status = 'active')
     or not exists (
       select 1 from participant_house_assignments a where a.organisation_id = p.organisation_id and a.house_id = p.house_id
         and a.participant_id = s.participant_id and a.status in ('active','scheduled')
         and a.start_date <= local_start::date and coalesce(a.end_date, 'infinity') >= local_end::date)
     or not exists (
       select 1 from staff_house_assignments a where a.organisation_id = p.organisation_id and a.house_id = p.house_id
         and a.user_id = worker and a.status in ('active','scheduled')
         and a.start_date <= local_start::date and coalesce(a.end_date, 'infinity') >= local_end::date)
     or exists (select 1 from shift_staff a where a.shift_id = s.id
       and (a.staff_user_id = worker or a.staff_invite_id = w.staff_invite_id))
     or exists (
       select 1 from unnest(r.required_credentials) need
       where not exists (select 1 from staff_credentials c join smart_fill_clearances v
          on (v.organisation_id,v.credential_id) = (c.organisation_id,c.id)
          where c.organisation_id = p.organisation_id and c.staff_invite_id = w.staff_invite_id
            and c.credential_type = need and c.status = 'current'
            and coalesce(c.issued_date, '-infinity') <= local_start::date
            and least(c.expiry_date,v.verified_until) >= local_end::date
            and v.verified_at >= c.updated_at and v.verified_at <= at_time))
  then return false; end if;
  -- Disallow overnight / sleepover, split and uncertain cases for automatic cover.
  -- Ordinary pilot only, not an award or payroll engine.
  if exists (
    select 1 from shift_staff a join support_shifts b on (b.organisation_id,b.id) = (a.organisation_id,a.shift_id)
    where (a.staff_user_id = worker or a.staff_invite_id = w.staff_invite_id)
      and b.status not in ('cancelled','no_show')
      and b.start_time < s.end_time + interval '10 hours'
      and greatest(b.end_time, b.actual_end_time) > s.start_time - interval '10 hours'
  ) then return false; end if;
  if exists (
    select 1 from staff_availability a cross join lateral generate_series(local_start::date, local_end::date, interval '1 day') d
    where a.organisation_id = p.organisation_id and a.staff_invite_id = w.staff_invite_id and a.availability_kind = 'unavailable'
      and (a.specific_date = d::date or (a.recurring and a.weekday = extract(dow from d)))
      and d::date + a.start_time < local_end and d::date + a.end_time > local_start
  ) then return false; end if;
  if not manual_review then
    select m.employment_type into employment from organisation_memberships m
      where m.organisation_id=p.organisation_id and m.user_id=worker and m.access_status='active';
    if not r.ordinary_schads_reviewed or w.reviewed_until is null or w.reviewed_until < s.end_time
      or coalesce(employment,'other') not in ('permanent','casual','part_time')
      or w.max_weekly_minutes is null or local_start::date <> local_end::date or extract(isodow from local_start) > 5
      or local_start::time < time '06:00' or local_end::time > time '20:00'
      or s.end_time - s.start_time not between interval '2 hours' and interval '8 hours'
      or not exists (
         select 1 from staff_availability a where a.organisation_id = p.organisation_id and a.staff_invite_id = w.staff_invite_id
           and a.availability_kind in ('available','preferred')
           and (a.specific_date = local_start::date or (a.recurring and a.weekday = extract(dow from local_start)))
           and a.start_time <= local_start::time and a.end_time >= local_end::time
      ) then return false; end if;
  end if;
  if w.max_weekly_minutes is not null then
    week_start := date_trunc('week',local_start) at time zone p.timezone;
    select coalesce(sum(extract(epoch from (greatest(b.end_time,b.actual_end_time) - least(b.start_time,b.actual_start_time)))/60),0) into work_minutes
      from support_shifts b where b.status not in ('cancelled','no_show')
      and b.start_time < (date_trunc('week',local_start) + interval '7 days') at time zone p.timezone
      and greatest(b.end_time,b.actual_end_time) > week_start
      and exists (select 1 from shift_staff a where a.shift_id = b.id and a.organisation_id = b.organisation_id
         and (a.staff_user_id = worker or a.staff_invite_id = w.staff_invite_id));
    if work_minutes + extract(epoch from (s.end_time-s.start_time))/60 > w.max_weekly_minutes
      then return false; end if;
  end if;
  return true;
end;
$$;

create or replace function public.smart_fill_audit(tenant uuid, actor uuid, action_name text, entity uuid, detail jsonb)
returns void language sql security invoker set search_path = public, pg_temp as $$
  insert into audit_logs(organisation_id,actor_id,action,entity_type,entity_id,metadata)
  values(tenant,(select id from users where id = actor),action_name,'roster_cover',entity,detail);
$$;

create or replace function public.smart_fill_handoff(target uuid, why text, at_time timestamptz)
returns void language plpgsql security invoker set search_path = public, pg_temp as $$
declare v smart_fill_slots; duty smart_fill_duty_windows; windows integer;
begin
  select * into v from smart_fill_slots where id = target and mode in ('open','sms') for update;
  if not found then return; end if;
  select count(*) into windows from smart_fill_duty_windows
    where organisation_id = v.organisation_id and starts_at <= at_time and ends_at > at_time;
  if windows = 1 then
    select * into duty from smart_fill_duty_windows where organisation_id = v.organisation_id
      and starts_at <= at_time and ends_at > at_time
      and exists (select 1 from organisation_memberships where organisation_id = v.organisation_id and user_id = duty_user and access_status = 'active')
      and exists (select 1 from organisation_memberships where organisation_id = v.organisation_id and user_id = backup_user and access_status = 'active');
  end if;
  update smart_fill_slots set mode = 'duty', cutoff = null, duty_user = duty.duty_user, backup_user = duty.backup_user,
    handoff_reason = case when duty.duty_user is null then why || '; contact the duty coordinator by phone (route unavailable)' else why end,
    handoff_at = at_time where id = target;
  update smart_fill_offers set state = 'withdrawn' where slot_id = target and state = 'open';
  if duty.duty_user is not null then
    insert into smart_fill_jobs(id,organisation_id,worker_id,kind,slot_id)
    values('duty:'||target,v.organisation_id,duty.duty_user,'duty',target) on conflict do nothing;
  end if;
  perform smart_fill_audit(v.organisation_id,null,'smart_fill_handoff',target,jsonb_build_object('reason',why,'routed',duty.duty_user is not null));
end;
$$;

create or replace function public.smart_fill_book(target uuid, worker uuid, actor uuid, via text, offer_id uuid default null, manual_review boolean default false)
returns jsonb language plpgsql security invoker set search_path = public, pg_temp as $$
declare v smart_fill_slots; s support_shifts; w smart_fill_workers; required integer;
begin
  select * into v from smart_fill_slots where id = target for update;
  if not found then return jsonb_build_object('ok',false,'reason','Slot unavailable.'); end if;
  if v.mode = 'filled' then
    return case when v.booked_user = worker and v.booked_via = via and
       (via = 'manual' or exists(select 1 from smart_fill_offers o where o.id = offer_id and o.slot_id = target and o.worker_id = worker and o.state = 'booked'))
       then jsonb_build_object('ok',true,'alreadyBooked',true)
       else jsonb_build_object('ok',false,'reason','This slot is already covered.') end;
  end if;
  if via <> 'manual' and not exists (
    select 1 from smart_fill_offers o where o.id = offer_id and o.slot_id = target and o.worker_id = worker
      and o.channel = via and o.state = 'open' and o.expires_at > smart_fill_now()
      and (via = 'email' and v.mode = 'open' and exists (
        select 1 from smart_fill_jobs j where j.batch_id=o.batch_id and j.worker_id=worker and j.state in ('simulated','submitted'))
        or via = 'sms' and v.mode = 'sms' and v.cutoff > smart_fill_now())
  ) then return jsonb_build_object('ok',false,'reason','This offer is no longer open.'); end if;
  select * into s from support_shifts where id = v.shift_id and organisation_id = v.organisation_id for update nowait;
  -- Keep eligibility inputs stable until booking commits. A concurrent
  -- eligibility edit returns a retryable error rather than a stale booking.
  lock table organisations, users, organisation_memberships, organisation_invites, staff_invites,
    smart_fill_workers, smart_fill_clearances, smart_fill_shift_rules, smart_fill_pilots, service_locations,
    participants_or_clients, staff_house_assignments, participant_house_assignments,
    staff_credentials, staff_availability in share mode nowait;
  if s.id is null or s.start_time <= smart_fill_now() or not smart_fill_eligible(v,worker,via = 'manual' and manual_review) then
    return jsonb_build_object('ok',false,'reason','Eligibility changed or needs coordinator review. No assignment was made.');
  end if;
  required := case when s.staffing_ratio ~ '^[1-9]:[1-9]$' then split_part(s.staffing_ratio,':',1)::integer else null end;
  if required is null or (select count(*) from shift_staff where organisation_id = v.organisation_id and shift_id = s.id) >= required
    then return jsonb_build_object('ok',false,'reason','No unfilled roster position remains.'); end if;
  select * into strict w from smart_fill_workers where organisation_id = v.organisation_id and user_id = worker;
  perform set_config('empower.smart_fill_write','yes',true);
  insert into shift_staff(organisation_id,shift_id,staff_user_id,staff_invite_id,role,status,accepted_at)
  values(v.organisation_id,s.id,w.user_id,w.staff_invite_id,'replacement worker','assigned',smart_fill_now());
  perform set_config('empower.smart_fill_write','no',true);
  update smart_fill_slots set mode = 'filled',booked_user = worker,booked_via = via where id = target;
  update smart_fill_offers o set state = case when o.id = offer_id then 'booked' else 'withdrawn' end
    where o.slot_id = target and o.state = 'open';
  if via = 'sms' then
    insert into smart_fill_jobs(id,organisation_id,worker_id,kind,slot_id)
      values('confirmation:'||target,v.organisation_id,worker,'confirmation',target) on conflict do nothing;
  end if;
  perform smart_fill_audit(v.organisation_id,actor,'smart_fill_booked',target,jsonb_build_object('channel',via,'worker',worker,'manual_review',manual_review));
  return jsonb_build_object('ok',true);
end;
$$;

-- Do not let the older whole-shift editors silently overwrite protected assignments.
-- A pilot roster write and a cover transaction take the same tenant lock.
create or replace function public.smart_fill_guard_roster()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare tenant uuid; target uuid; protected boolean;
begin
  if not exists(select 1 from smart_fill_pilots where enabled) then
    if tg_op = 'DELETE' then return old; else return new; end if;
  end if;
  if tg_op = 'DELETE' then tenant := old.organisation_id; else tenant := new.organisation_id; end if;
  if tg_table_name = 'shift_staff' then
    if tg_op = 'DELETE' then target := old.shift_id; else target := new.shift_id; end if;
  else
    if tg_op = 'DELETE' then target := old.id; else target := new.id; end if;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('smart-fill:roster',0));
  if exists(select 1 from smart_fill_pilots where organisation_id = tenant and enabled)
     or (tg_op = 'UPDATE' and exists(select 1 from smart_fill_pilots where organisation_id = old.organisation_id and enabled)) then
    if tg_op = 'UPDATE' and new.organisation_id <> old.organisation_id then
      raise exception 'A pilot roster record cannot be moved between organisations.' using errcode = '23514';
    end if;
    if current_setting('empower.smart_fill_write',true) = 'yes' and current_setting('role',true) in ('service_role','none') then
      if tg_op = 'DELETE' then return old; else return new; end if;
    end if;
    protected := exists(select 1 from smart_fill_slots where organisation_id = tenant and shift_id = target);
    if tg_table_name = 'shift_staff' and tg_op = 'UPDATE' then
      if new.shift_id <> old.shift_id then
        protected := protected or exists(select 1 from smart_fill_slots where organisation_id = tenant and shift_id = old.shift_id);
      end if;
    end if;
    if protected then
      if tg_table_name = 'shift_staff' and tg_op = 'UPDATE' then
        if (new.id,new.shift_id,new.staff_user_id,new.staff_invite_id) is not distinct from
           (old.id,old.shift_id,old.staff_user_id,old.staff_invite_id) then return new; end if;
      end if;
      if tg_table_name = 'shift_staff' or tg_op = 'DELETE' then
        raise exception 'Manage this assignment from Smart Fill.' using errcode = '23514';
      elsif tg_op = 'UPDATE' and (new.start_time,new.end_time,new.participant_id,new.service_location_id,new.staffing_ratio,
        new.support_type,new.timezone) is distinct from (old.start_time,old.end_time,old.participant_id,old.service_location_id,old.staffing_ratio,
        old.support_type,old.timezone) then
        raise exception 'This shift is managed by Smart Fill. Reconcile cover before changing its details.' using errcode = '23514';
      end if;
    end if;
  end if;
  if tg_op = 'DELETE' then return old; else return new; end if;
end;
$$;
drop trigger if exists smart_fill_guard_roster_staff on public.shift_staff;
create trigger smart_fill_guard_roster_staff before insert or update or delete on public.shift_staff
for each row execute function public.smart_fill_guard_roster();

create or replace function public.smart_fill_command(tenant uuid, actor uuid, action_name text, payload jsonb)
returns jsonb language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  p smart_fill_pilots;
  v smart_fill_slots;
  s support_shifts;
  b smart_fill_batches;
  job smart_fill_jobs;
  w smart_fill_workers;
  o smart_fill_offers;
  slot_id uuid := nullif(payload->>'slotId','')::uuid;
  worker_id uuid := nullif(payload->>'workerId','')::uuid;
  shift_id uuid := nullif(payload->>'shiftId','')::uuid;
  assignment uuid := nullif(payload->>'assignmentId','')::uuid;
  batch uuid := nullif(payload->>'batchId','')::uuid;
  slots uuid[];
  recipients integer;
  required integer;
  matched integer;
  offer_plan jsonb;
  draft_messages jsonb;
  selected_shifts jsonb;
  review_key text;
  email_message jsonb;
  email_recipient_key text;
  email_address text;
  transport text := coalesce(payload->>'emailTransport','simulator');
  send_status text := payload->>'status';
  at_time timestamptz := smart_fill_now();
  horizon interval := interval '2 hours';
  result jsonb;
begin
  select * into p from smart_fill_pilots where organisation_id = tenant and enabled;
  if not found then return jsonb_build_object('enabled',false); end if;
  if not exists(select 1 from organisations g where g.id = tenant and g.platform_access_status = 'active') or
     not exists(select 1 from service_locations h where (h.organisation_id,h.id) = (tenant,p.house_id) and h.status = 'active')
     then return jsonb_build_object('enabled',false); end if;
  if transport not in ('simulator','resend') then return jsonb_build_object('ok',false,'reason','Invalid email transport.'); end if;
  if action_name not in ('tick','sms_reply','claim_email','finish_email') and not exists (
    select 1 from organisation_memberships m where (m.organisation_id,m.user_id) = (tenant,actor) and m.access_status = 'active'
  ) then return jsonb_build_object('ok',false,'reason','Workspace access required.'); end if;
  if action_name = 'staff' then
    return jsonb_build_object('enabled',true,
      'offers',coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'start',h.start_time,'end',h.end_time,'house',p.approved_label) order by h.start_time)
        from smart_fill_offers a join smart_fill_slots x on x.id = a.slot_id join support_shifts h on h.id = x.shift_id
        where x.organisation_id = tenant and a.worker_id = actor and a.channel = 'email' and a.state = 'open'
          and x.mode = 'open' and a.expires_at > at_time and h.start_time > at_time + horizon
          and exists(select 1 from smart_fill_jobs j where j.batch_id=a.batch_id and j.worker_id=actor
            and (j.email_transport,j.state) in ((transport,'simulated'),(transport,'submitted')))
          and smart_fill_eligible(x,actor,false)), '[]'::jsonb),
      'alerts',coalesce((select jsonb_agg(jsonb_build_object('id',x.id,'start',h.start_time,'end',h.end_time,'house',p.approved_label,
        'acknowledged',x.acknowledged_at is not null,'kind',j.kind) order by h.start_time)
        from smart_fill_jobs j join smart_fill_slots x on x.id = j.slot_id join support_shifts h on h.id = x.shift_id
        where x.organisation_id = tenant and x.mode = 'duty' and j.worker_id = actor and j.kind in ('duty','backup')
          and j.state = 'simulated' and h.status = 'scheduled' and h.end_time > at_time),'[]'::jsonb));
  end if;
  if action_name = 'admin' then
    return jsonb_build_object('enabled',true,'houseId',p.house_id,'house',p.approved_label,
      'workers',coalesce((select jsonb_agg(jsonb_build_object('id',a.user_id,'name',i.name) order by i.name)
        from smart_fill_workers a join staff_invites i on i.id = a.staff_invite_id
        where a.organisation_id = tenant and smart_fill_valid_worker(tenant,a.user_id)),'[]'::jsonb),
      'slots',coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'shiftId',a.shift_id,'mode',a.mode,'start',h.start_time,'end',h.end_time,
        'emailEligible',a.mode = 'open' and h.start_time > at_time + horizon,
        'urgentEligible',a.mode = 'open' and h.start_time <= at_time + horizon,'reason',a.handoff_reason,'cutoff',a.cutoff,
        'acknowledged',a.acknowledged_at is not null,'backup',a.backup_at is not null,
        'failures',(select count(*) from smart_fill_offers f where f.slot_id = a.id and f.state = 'failed'))
        order by h.start_time) from smart_fill_slots a join support_shifts h on h.id = a.shift_id
        where a.organisation_id = tenant and h.status = 'scheduled' and h.end_time > at_time
          and (h.start_time > at_time or a.mode in ('sms','duty'))),'[]'::jsonb),
      'assignments',coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'shiftId',a.shift_id,'workerId',coalesce(a.staff_invite_id,a.staff_user_id)))
        from shift_staff a join support_shifts h on h.id = a.shift_id and h.organisation_id = a.organisation_id
        where a.organisation_id = tenant and h.service_location_id = p.house_id and h.status = 'scheduled' and h.start_time > at_time),'[]'::jsonb),
      'failedEmails',(select count(*) from smart_fill_jobs j where j.organisation_id=tenant and j.kind='email' and j.state='failed'),
      'withdrawnEmails',(select count(*) from smart_fill_jobs j where j.organisation_id=tenant and j.kind='email' and j.state='withdrawn'),
      'pendingEmails',(select count(*) from smart_fill_jobs j where j.organisation_id=tenant and j.kind='email' and j.email_transport='resend' and j.state in ('queued','sending')),
      'submittedEmails',(select count(*) from smart_fill_jobs j where j.organisation_id=tenant and j.kind='email' and j.email_transport='resend' and j.state='submitted'),
      'uncertainEmails',(select count(*) from smart_fill_jobs j where j.organisation_id=tenant and j.kind='email' and j.email_transport='resend' and j.state='uncertain'));
  end if;

  perform pg_advisory_xact_lock(hashtextextended('smart-fill:roster',0));
  at_time := smart_fill_now();
  if slot_id is not null then select * into v from smart_fill_slots a where a.id = slot_id and a.organisation_id = tenant; end if;
  if action_name = 'open' then
    select * into s from support_shifts h where h.id = shift_id and h.organisation_id = tenant
      and h.service_location_id = p.house_id and h.status = 'scheduled' and h.start_time > at_time for update nowait;
    if not found then return jsonb_build_object('ok',false,'reason','Choose an upcoming pilot-house shift.'); end if;
    if assignment is not null then
      select * into v from smart_fill_slots a where a.original_assignment_id = assignment and a.organisation_id = tenant and a.shift_id = s.id;
      if found then return jsonb_build_object('ok',true,'slotId',v.id); end if;
      perform 1 from shift_staff a where a.id = assignment and a.shift_id = s.id and a.organisation_id = tenant and a.status = 'assigned' for update nowait;
      if not found
        then return jsonb_build_object('ok',false,'reason','The selected worker slot is no longer assigned.'); end if;
      perform set_config('empower.smart_fill_write','yes',true);
      delete from shift_staff a where a.id = assignment and a.shift_id = s.id and a.organisation_id = tenant;
      perform set_config('empower.smart_fill_write','no',true);
    else
      select * into v from smart_fill_slots a where a.shift_id = s.id and a.organisation_id = tenant and a.mode <> 'filled' and a.original_assignment_id is null;
      if found then return jsonb_build_object('ok',true,'slotId',v.id); end if;
    end if;
    required := case when s.staffing_ratio ~ '^[1-9]:[1-9]$' then split_part(s.staffing_ratio,':',1)::integer else null end;
    if required is null or
      (select count(*) from shift_staff a where a.organisation_id=tenant and a.shift_id=s.id) +
      (select count(*) from smart_fill_slots a where a.organisation_id=tenant and a.shift_id=s.id and a.mode <> 'filled') >= required
      then raise exception 'No unreserved slot remains.' using errcode = '23514'; end if;
    insert into smart_fill_slots(organisation_id,shift_id,original_assignment_id,opened_by)
      values(tenant,s.id,assignment,actor) returning * into v;
    perform smart_fill_audit(tenant,actor,'smart_fill_opened',v.id,jsonb_build_object('shift',s.id,'assignment',assignment));
    return jsonb_build_object('ok',true,'slotId',v.id);
  elsif action_name = 'manual' and v.id is not null then
    return smart_fill_book(v.id,worker_id,actor,'manual',null,coalesce((payload->>'reviewed')::boolean,false));
  elsif action_name = 'accept' then
    select a.* into o from smart_fill_offers a join smart_fill_slots x on x.id = a.slot_id
      where a.id = (payload->>'offerId')::uuid and x.organisation_id = tenant and a.worker_id = actor and a.channel = 'email'
        and exists(select 1 from smart_fill_jobs j where j.batch_id=a.batch_id and j.worker_id=actor and j.email_transport=transport);
    if not found then return jsonb_build_object('ok',false,'reason','This offer is no longer open.'); end if;
    return smart_fill_book(o.slot_id,actor,actor,'email',o.id);
  elsif action_name = 'ack' and v.id is not null and v.mode = 'duty' and actor in (v.duty_user,v.backup_user)
    and exists(select 1 from smart_fill_jobs j where j.slot_id=v.id and j.worker_id=actor and j.kind in ('duty','backup') and j.state='simulated') then
    update smart_fill_slots set acknowledged_at = at_time where id = v.id and acknowledged_at is null;
    if found then perform smart_fill_audit(tenant,actor,'smart_fill_acknowledged',v.id,'{}'); end if;
    return jsonb_build_object('ok',true);
  elsif action_name in ('preview','email') then
    select array_agg(distinct value::uuid order by value::uuid) into slots from jsonb_array_elements_text(payload->'slotIds');
    if coalesce(cardinality(slots),0) not between 1 and 15 then
      return jsonb_build_object('ok',false,'reason','Select 1 to 15 open non-urgent slots.'); end if;
    if batch is null then return jsonb_build_object('ok',false,'reason','Review the cover list first.'); end if;
    select * into b from smart_fill_batches where id = batch;
    if b.id is not null and (b.organisation_id,b.actor_id,b.slot_ids) is distinct from (tenant,actor,slots) then
      return jsonb_build_object('ok',false,'reason','This batch cannot be reused.');
    end if;
    if action_name = 'email' and (payload->'reviewed') is distinct from 'true'::jsonb then
      return jsonb_build_object('ok',false,'reason','Confirm that you reviewed the cover list and pay implications.');
    end if;
    if b.approved_at is not null or exists(select 1 from smart_fill_jobs j where j.batch_id=batch) then
      if action_name='email' then
        return jsonb_build_object('ok',true,'recipients',(select count(*) from smart_fill_jobs j where j.batch_id=batch));
      end if;
      return jsonb_build_object('ok',false,'reason','This cover list was already approved.');
    end if;
    if action_name='email' and (b.previewed_at is null or b.previewed_at <= at_time-interval '5 minutes') then
      return jsonb_build_object('ok',false,'reason','Review the current cover list before approving.');
    end if;
    lock table organisations, users, organisation_memberships, organisation_invites, staff_invites,
      smart_fill_workers, smart_fill_clearances, smart_fill_shift_rules, smart_fill_pilots, service_locations,
      participants_or_clients, staff_house_assignments, participant_house_assignments,
      staff_credentials, staff_availability in share mode nowait;
    select q.* into p from smart_fill_pilots q where q.organisation_id=tenant and q.enabled;
    if not found then return jsonb_build_object('ok',false,'reason','Smart Fill is no longer enabled.'); end if;
    if not exists(select 1 from organisation_memberships m where (m.organisation_id,m.user_id)=(tenant,actor) and m.access_status='active') then
      return jsonb_build_object('ok',false,'reason','Workspace access required.');
    end if;
    if (select count(*) from smart_fill_slots a join support_shifts h on h.id=a.shift_id
        where a.id=any(slots) and a.organisation_id=tenant and a.mode='open' and h.status='scheduled'
          and h.service_location_id=p.house_id and h.start_time > at_time+horizon) <> cardinality(slots)
      then return jsonb_build_object('ok',false,'reason','A selected slot is urgent or no longer open. Refresh and select again.'); end if;
    select coalesce(jsonb_agg(jsonb_build_object('slot',a.id,'worker',k.user_id,'email',i.email,
      'name',i.name,'when',smart_fill_local_range(h.start_time,h.end_time,p.timezone))
      order by k.user_id,h.start_time,a.id),'[]'::jsonb) into offer_plan
    from smart_fill_slots a join support_shifts h on h.id=a.shift_id
    cross join smart_fill_workers k join staff_invites i on (i.organisation_id,i.id)=(k.organisation_id,k.staff_invite_id)
    where a.id=any(slots) and k.organisation_id=tenant and smart_fill_eligible(a,k.user_id,false)
      and not exists (select 1 from smart_fill_offers f where f.slot_id=a.id and f.worker_id=k.user_id and f.channel='email');
    select count(*),coalesce(jsonb_agg(jsonb_build_object('workerId', worker,'name',name,'shifts',shifts) order by name,worker),'[]'::jsonb)
      into recipients,draft_messages
    from (select item->>'worker' worker,item->>'name' name,
        jsonb_agg(jsonb_build_object('slotId',item->>'slot','when',item->>'when') order by ordinal) shifts
      from jsonb_array_elements(offer_plan) with ordinality as plan(item,ordinal) group by 1,2) grouped;
    select jsonb_agg(jsonb_build_object('slotId',a.id,'when',smart_fill_local_range(h.start_time,h.end_time,p.timezone),
      'recipients',(select count(*) from jsonb_array_elements(offer_plan) item where item->>'slot'=a.id::text))
      order by h.start_time,a.id) into selected_shifts from smart_fill_slots a join support_shifts h on h.id=a.shift_id
      where a.id=any(slots);
    review_key := encode(sha256(convert_to(jsonb_build_array(transport,p.approved_label,selected_shifts,offer_plan)::text,'UTF8')),'hex');
    if action_name = 'preview' then
      insert into smart_fill_batches(id,organisation_id,actor_id,slot_ids,preview_key,previewed_at)
      values(batch,tenant,actor,slots,review_key,at_time)
      on conflict(id) do update set preview_key=excluded.preview_key,previewed_at=excluded.previewed_at;
      return jsonb_build_object('ok',true,'recipients',recipients,'messages',draft_messages,'shifts',selected_shifts,'house',p.approved_label,
        'expiresAt',at_time+interval '5 minutes');
    end if;
    if b.preview_key is distinct from review_key then
      return jsonb_build_object('ok',false,'reason','The shifts or recipients changed. Preview the updated cover list.');
    end if;
    if recipients = 0 then return jsonb_build_object('ok',false,'reason','No eligible new recipients. Use coordinator review.'); end if;
    update smart_fill_batches set approved_at=at_time where id=batch;
    insert into smart_fill_offers(slot_id,worker_id,channel,batch_id,expires_at)
      select a.id,(item->>'worker')::uuid,'email',batch,least(h.start_time-horizon,at_time+interval '48 hours')
      from jsonb_array_elements(offer_plan) item join smart_fill_slots a on a.id=(item->>'slot')::uuid
      join support_shifts h on h.id=a.shift_id;
    insert into smart_fill_jobs(id,organisation_id,worker_id,kind,batch_id,simulator_message,approved_recipient_key,email_transport)
      select 'email:'||batch||':'||(message->>'workerId'),tenant,(message->>'workerId')::uuid,'email',batch,
        jsonb_build_object('name',message->>'name','link','/my-roster?cover=1',
          'shifts',(select jsonb_agg(jsonb_build_object('house',p.approved_label,'when',shift->>'when') order by position)
            from jsonb_array_elements(message->'shifts') with ordinality as lines(shift,position))),
        (select encode(sha256(convert_to(item->>'email','UTF8')),'hex')
          from jsonb_array_elements(offer_plan) item where item->>'worker'=message->>'workerId' limit 1),transport
      from jsonb_array_elements(draft_messages) message;
    perform smart_fill_audit(tenant,actor,'smart_fill_batch_approved',batch,jsonb_build_object('slots',cardinality(slots),'recipients',recipients));
    return jsonb_build_object('ok',true,'recipients',recipients);
  elsif action_name = 'urgent' and v.id is not null then
    if v.mode <> 'open' then return jsonb_build_object('ok',v.mode in ('sms','duty'),'mode',v.mode,'reason','This slot is already covered.'); end if;
    select * into s from support_shifts h where h.id=v.shift_id and h.organisation_id=tenant and h.status='scheduled';
    if not found then return jsonb_build_object('ok',false,'reason','The shift is no longer scheduled.'); end if;
    if s.start_time > at_time+horizon then return jsonb_build_object('ok',false,'reason','SMS is reserved for shifts within two hours.'); end if;
    update smart_fill_offers a set state='withdrawn' where a.slot_id=v.id and a.channel='email' and a.state='open';
    if s.start_time <= at_time+interval '15 minutes' then
      perform smart_fill_handoff(v.id,'Too close to shift start',at_time);
      return jsonb_build_object('ok',true,'mode','duty');
    end if;
    update smart_fill_slots set mode='sms',cutoff=least(s.start_time-interval '10 minutes',at_time+interval '8 minutes') where id=v.id returning * into v;
    insert into smart_fill_offers(slot_id,worker_id,channel,code,expires_at)
      select v.id,k.user_id,'sms',upper(substr(replace(gen_random_uuid()::text,'-',''),1,12)),v.cutoff
      from smart_fill_workers k where k.organisation_id=tenant and k.verified_mobile is not null and k.sms_opted_in_at <= at_time
        and smart_fill_eligible(v,k.user_id,false) order by k.user_id limit 3;
    insert into smart_fill_jobs(id,organisation_id,worker_id,kind,offer_id,slot_id)
      select 'sms:'||a.id,tenant,a.worker_id,'sms',a.id,v.id from smart_fill_offers a where a.slot_id=v.id and a.channel='sms';
    get diagnostics recipients = row_count;
    if recipients = 0 then
      perform smart_fill_handoff(v.id,'No eligible SMS recipients',at_time);
      return jsonb_build_object('ok',true,'mode','duty');
    end if;
    perform smart_fill_audit(tenant,actor,'smart_fill_sms_queued',v.id,jsonb_build_object('recipients',recipients));
    return jsonb_build_object('ok',true,'mode','sms','recipients',recipients);
  elsif action_name = 'sms_reply' then
    select q.result into result from smart_fill_replies q where q.organisation_id=tenant and q.event_id=(payload->>'eventId')::uuid;
    if found then return result; end if;
    lock table smart_fill_workers in share mode nowait;
    select * into w from smart_fill_workers k where k.organisation_id=tenant and k.verified_mobile=payload->>'from' and k.sms_opted_in_at <= at_time;
    result := jsonb_build_object('ok',false,'reason','No live SMS offer matches this reply.');
    if found and upper(trim(payload->>'body')) ~ '^YES( [0-9A-F]{12})?$' then
      select count(*) into matched from smart_fill_offers a join smart_fill_slots x on x.id=a.slot_id
        where x.organisation_id=tenant and x.mode='sms' and a.worker_id=w.user_id and a.channel='sms' and a.state='open' and a.expires_at>at_time
          and exists(select 1 from smart_fill_jobs j where j.offer_id=a.id and j.state='simulated')
          and (upper(trim(payload->>'body')) = 'YES' or a.code=split_part(upper(trim(payload->>'body')),' ',2));
      if matched = 1 then
        select a.* into o from smart_fill_offers a join smart_fill_slots x on x.id=a.slot_id
          where x.organisation_id=tenant and x.mode='sms' and a.worker_id=w.user_id and a.channel='sms' and a.state='open' and a.expires_at>at_time
            and exists(select 1 from smart_fill_jobs j where j.offer_id=a.id and j.state='simulated')
            and (upper(trim(payload->>'body')) = 'YES' or a.code=split_part(upper(trim(payload->>'body')),' ',2));
        result := smart_fill_book(o.slot_id,w.user_id,w.user_id,'sms',o.id);
      elsif matched > 1 then result := jsonb_build_object('ok',false,'reason','Reply YES followed by the offer code.'); end if;
    end if;
    insert into smart_fill_replies values(tenant,(payload->>'eventId')::uuid,result);
    return result;
  elsif action_name = 'claim_email' and transport='resend' and actor is null then
    lock table organisations, users, organisation_memberships, organisation_invites, staff_invites,
      smart_fill_workers, smart_fill_clearances, smart_fill_shift_rules, smart_fill_pilots, service_locations,
      participants_or_clients, staff_house_assignments, participant_house_assignments, staff_credentials, staff_availability in share mode nowait;
    select q.* into p from smart_fill_pilots q where q.organisation_id=tenant and q.enabled;
    if not found or not exists(select 1 from organisations g where g.id=tenant and g.platform_access_status='active') then
      return jsonb_build_object('ok',false);
    end if;
    select j.* into job from smart_fill_jobs j join smart_fill_batches q on q.id=j.batch_id and q.organisation_id=j.organisation_id
      where j.organisation_id=tenant and j.kind='email' and j.email_transport='resend' and j.state='queued'
        and q.approved_at>at_time-interval '15 minutes' and (batch is null or j.batch_id=batch)
      order by j.created_at,j.id limit 1 for update of j;
    if not found then return jsonb_build_object('ok',true); end if;
    select min(i.email),jsonb_build_object('name',min(i.name),'link','/my-roster?cover=1',
      'shifts',jsonb_agg(jsonb_build_object('house',p.approved_label,'when',smart_fill_local_range(h.start_time,h.end_time,p.timezone)) order by h.start_time,x.id))
    into email_address,email_message
    from smart_fill_offers a join smart_fill_slots x on x.id=a.slot_id join support_shifts h on h.id=x.shift_id
    join smart_fill_workers k on k.organisation_id=x.organisation_id and k.user_id=a.worker_id
    join staff_invites i on (i.organisation_id,i.id)=(k.organisation_id,k.staff_invite_id)
    where x.organisation_id=tenant and a.batch_id=job.batch_id and a.worker_id=job.worker_id and a.state='open'
      and x.mode='open' and a.expires_at>at_time and smart_fill_eligible(x,a.worker_id,false) having count(*)>0;
    email_recipient_key := encode(sha256(convert_to(email_address,'UTF8')),'hex');
    if email_message is null or email_recipient_key is distinct from job.approved_recipient_key
      or (email_message->>'name') is distinct from (job.simulator_message->>'name')
      or not coalesce((job.simulator_message->'shifts') @> (email_message->'shifts'),false) then
      update smart_fill_jobs set state='withdrawn' where id=job.id;
      update smart_fill_offers f set state='withdrawn' where f.batch_id=job.batch_id and f.worker_id=job.worker_id and f.state='open';
      perform smart_fill_audit(tenant,null,'smart_fill_email_approval_stale',job.batch_id,'{}');
      return jsonb_build_object('ok',true,'skipped',true);
    end if;
    update smart_fill_offers f set state='withdrawn' from smart_fill_slots x
      where f.batch_id=job.batch_id and f.worker_id=job.worker_id and f.state='open' and f.slot_id=x.id
        and (x.mode<>'open' or f.expires_at<=at_time or not smart_fill_eligible(x,f.worker_id,false));
    update smart_fill_jobs set state='sending',send_started_at=at_time,simulator_message=email_message where id=job.id;
    return jsonb_build_object('ok',true,'job',jsonb_build_object('id',job.id,'to',email_address,'message',email_message));
  elsif action_name = 'finish_email' and transport='resend' and actor is null then
    if send_status is null or send_status not in ('submitted','failed','uncertain')
       or (send_status='submitted' and coalesce(payload->>'reference','') !~ '^[0-9a-fA-F-]{36}$')
      then return jsonb_build_object('ok',false); end if;
    update smart_fill_jobs j set state=send_status,provider_reference=case when send_status='submitted' then payload->>'reference' end
      where j.organisation_id=tenant and j.id=(payload->>'jobId') and j.kind='email' and j.email_transport='resend' and j.state='sending'
      returning * into job;
    if found then
      if send_status <> 'submitted' then
        update smart_fill_offers f set state=case when send_status='failed' then 'failed' else 'withdrawn' end
          where f.batch_id=job.batch_id and f.worker_id=job.worker_id and f.state='open';
      end if;
      perform smart_fill_audit(tenant,null,'smart_fill_email_'||send_status,job.batch_id,jsonb_build_object('job',job.id));
    end if;
    return jsonb_build_object('ok',true);
  elsif action_name = 'tick' then
    -- The simulator never claims or sends a live job.
    update smart_fill_jobs j set state='uncertain'
      where j.organisation_id=tenant and j.kind='email' and j.email_transport='resend'
        and j.state='sending' and j.send_started_at <= at_time-interval '2 minutes';
    update smart_fill_jobs j set state='withdrawn' from smart_fill_batches q
      where j.organisation_id=tenant and q.organisation_id=tenant and q.id=j.batch_id and j.kind='email'
        and j.email_transport='resend' and j.state='queued' and q.approved_at<=at_time-interval '15 minutes';
    update smart_fill_offers f set state='withdrawn' from smart_fill_jobs j
      where j.organisation_id=tenant and f.batch_id=j.batch_id and f.worker_id=j.worker_id
        and j.kind='email' and j.email_transport='resend' and j.state in ('uncertain','withdrawn') and f.state='open';
    delete from smart_fill_batches draft where draft.organisation_id=tenant and draft.approved_at is null
      and draft.previewed_at < at_time-interval '1 day';
    update smart_fill_offers f set state='withdrawn' from smart_fill_slots a, support_shifts h
      where f.slot_id=a.id and a.shift_id=h.id and a.organisation_id=tenant and f.state='open'
        and (h.status<>'scheduled' or h.start_time<=at_time);
    for job in select * from smart_fill_jobs j where j.organisation_id=tenant and j.state='queued'
      and (j.kind<>'email' or j.email_transport='simulator') order by j.created_at,j.id limit 200 loop
      if job.kind='sms' then
        select k.* into w from smart_fill_workers k where k.organisation_id=tenant and k.user_id=job.worker_id;
        select a.* into o from smart_fill_offers a where a.id=job.offer_id;
        select a.* into v from smart_fill_slots a where a.id=o.slot_id;
        select h.* into s from support_shifts h where h.id=v.shift_id;
        if o.state <> 'open' or o.expires_at <= at_time or w.sms_opted_in_at is null or w.verified_mobile is null
          or not smart_fill_eligible(v,job.worker_id,false) then
          update smart_fill_jobs set state='withdrawn' where id=job.id;
          update smart_fill_offers set state='withdrawn' where id=o.id and state='open';
        elsif w.simulate_sms_failure then
          update smart_fill_jobs set state='failed' where id=job.id;
          update smart_fill_offers set state='failed' where id=o.id and state='open';
          perform smart_fill_audit(tenant,null,'smart_fill_simulated_sms_failure',o.slot_id,jsonb_build_object('offer',o.id));
        else
          update smart_fill_jobs set state='simulated',simulator_message=jsonb_build_object('house',p.approved_label,
            'when',smart_fill_local_range(s.start_time,s.end_time,p.timezone),
            'expires',to_char(o.expires_at at time zone p.timezone,'HH24:MI'),
            'instruction','Reply YES '||o.code) where id=job.id;
        end if;
      elsif job.kind='email' then
        if exists(select 1 from smart_fill_workers k where k.organisation_id=tenant and k.user_id=job.worker_id and k.simulate_email_failure) then
          update smart_fill_jobs set state='failed' where id=job.id;
          update smart_fill_offers set state='failed' where batch_id=job.batch_id and smart_fill_offers.worker_id=job.worker_id and state='open';
          perform smart_fill_audit(tenant,null,'smart_fill_simulated_email_failure',job.batch_id,'{}');
          continue;
        end if;
        select jsonb_build_object('name',min(i.name),'link','/my-roster?cover=1',
            'shifts',jsonb_agg(jsonb_build_object('house',p.approved_label,'when',smart_fill_local_range(h.start_time,h.end_time,p.timezone)) order by h.start_time,x.id)),
          encode(sha256(convert_to(min(i.email),'UTF8')),'hex')
          into email_message,email_recipient_key
          from smart_fill_offers a join smart_fill_slots x on x.id=a.slot_id join support_shifts h on h.id=x.shift_id
          join smart_fill_workers k on k.organisation_id=x.organisation_id and k.user_id=a.worker_id
          join staff_invites i on i.id=k.staff_invite_id
          where a.batch_id=job.batch_id and a.worker_id=job.worker_id and a.state='open' and x.mode='open'
            and a.expires_at>at_time and smart_fill_eligible(x,a.worker_id,false) having count(*)>0;
        if email_message is not null and email_recipient_key=job.approved_recipient_key
          and (email_message->>'name')=(job.simulator_message->>'name')
          and (job.simulator_message->'shifts') @> (email_message->'shifts') then
          update smart_fill_jobs set state='simulated',simulator_message=email_message where id=job.id;
          update smart_fill_offers f set state='withdrawn' from smart_fill_slots x
            where f.batch_id=job.batch_id and f.worker_id=job.worker_id and f.state='open' and f.slot_id=x.id
              and (x.mode<>'open' or f.expires_at<=at_time or not smart_fill_eligible(x,f.worker_id,false));
        else
          update smart_fill_jobs set state='withdrawn' where id=job.id;
          update smart_fill_offers set state='withdrawn' where batch_id=job.batch_id and smart_fill_offers.worker_id=job.worker_id and state='open';
          perform smart_fill_audit(tenant,null,'smart_fill_email_approval_stale',job.batch_id,'{}');
        end if;
      elsif job.kind='confirmation' then
        select h.* into s from smart_fill_slots a join support_shifts h on h.id=a.shift_id where a.id=job.slot_id;
        if s.status='scheduled' and s.start_time>at_time then
          update smart_fill_jobs set state='simulated',
            simulator_message=jsonb_build_object('house',p.approved_label,'when',smart_fill_local_range(s.start_time,s.end_time,p.timezone),
              'instruction','Confirmed. Your shift is booked.') where id=job.id;
        else update smart_fill_jobs set state='withdrawn' where id=job.id; end if;
      end if;
    end loop;
    for v in select a.* from smart_fill_slots a join support_shifts h on h.id=a.shift_id
      where a.organisation_id=tenant and a.mode='sms' and h.status='scheduled' and h.end_time>at_time loop
      if v.cutoff <= at_time then perform smart_fill_handoff(v.id,'No acceptance before SMS cutoff',at_time);
      elsif not exists(select 1 from smart_fill_offers a where a.slot_id=v.id and a.channel='sms' and a.state='open') then
        perform smart_fill_handoff(v.id,'SMS wave failed or eligibility changed',at_time);
      end if;
    end loop;
    for v in select a.* from smart_fill_slots a join support_shifts h on h.id=a.shift_id
      where a.organisation_id=tenant and a.mode='duty' and a.backup_at is null and h.status='scheduled' and h.end_time>at_time
      and a.acknowledged_at is null and a.backup_user is not null and a.handoff_at <= at_time-interval '3 minutes' loop
      update smart_fill_slots set backup_at=at_time where id=v.id;
      insert into smart_fill_jobs(id,organisation_id,worker_id,kind,slot_id)
        values('backup:'||v.id,tenant,v.backup_user,'backup',v.id) on conflict do nothing;
      perform smart_fill_audit(tenant,null,'smart_fill_backup_escalated',v.id,'{}');
    end loop;
    update smart_fill_jobs j set state='simulated' where j.organisation_id=tenant and j.state='queued' and j.kind in ('duty','backup')
      and exists (select 1 from smart_fill_slots a join support_shifts h on h.id=a.shift_id where a.id=j.slot_id
        and a.mode='duty' and a.acknowledged_at is null and h.status='scheduled' and h.end_time>at_time);
    return jsonb_build_object('ok',true);
  end if;
  return jsonb_build_object('ok',false,'reason','This action is not available.');
end;
$$;

create or replace function public.smart_fill_local_range(starts timestamptz, ends timestamptz, zone text)
returns text language sql stable security invoker set search_path = public, pg_temp as $$
  select to_char(starts at time zone zone,'Dy DD Mon YYYY HH24:MI') || ' - ' ||
    case when (starts at time zone zone)::date = (ends at time zone zone)::date then to_char(ends at time zone zone,'HH24:MI')
      else to_char(ends at time zone zone,'Dy DD Mon YYYY HH24:MI') end || ' Sydney time';
$$;

revoke all on function public.smart_fill_guard_roster() from public,anon,authenticated;
revoke all on function public.smart_fill_command(uuid,uuid,text,jsonb), public.smart_fill_book(uuid,uuid,uuid,text,uuid,boolean),
  public.smart_fill_valid_worker(uuid,uuid), public.smart_fill_eligible(public.smart_fill_slots,uuid,boolean),
  public.smart_fill_handoff(uuid,text,timestamptz), public.smart_fill_audit(uuid,uuid,text,uuid,jsonb),
  public.smart_fill_local_range(timestamptz,timestamptz,text),public.smart_fill_now() from public,anon,authenticated;
grant execute on function public.smart_fill_command(uuid,uuid,text,jsonb), public.smart_fill_book(uuid,uuid,uuid,text,uuid,boolean),
  public.smart_fill_valid_worker(uuid,uuid), public.smart_fill_eligible(public.smart_fill_slots,uuid,boolean),
  public.smart_fill_handoff(uuid,text,timestamptz), public.smart_fill_audit(uuid,uuid,text,uuid,jsonb),
  public.smart_fill_local_range(timestamptz,timestamptz,text),public.smart_fill_now() to service_role;
drop trigger if exists smart_fill_guard_roster_shift on public.support_shifts;
create trigger smart_fill_guard_roster_shift before update or delete on public.support_shifts
for each row execute function public.smart_fill_guard_roster();


select pg_notify('pgrst','reload schema');
commit;
