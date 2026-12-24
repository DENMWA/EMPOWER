-- Provider allocations only. Never a balance for the participant's full NDIS plan.
create table if not exists public.provider_funding_plans (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id),
  participant_id uuid not null references public.participants_or_clients(id),
  reference text not null check (length(trim(reference)) between 1 and 100),
  plan_start date not null,
  plan_end date not null check (plan_end >= plan_start),
  unique (organisation_id, participant_id, reference)
);
create table if not exists public.provider_funding_allocations (
  id uuid primary key default gen_random_uuid(),
  plan_id uuid not null references public.provider_funding_plans(id),
  agreement_item_id uuid not null references public.service_agreement_items(id),
  period_start date not null,
  period_end date not null check (period_end >= period_start and period_end - period_start <= 366),
  component text not null check (length(trim(component)) between 1 and 100),
  category text not null check (length(trim(category)) between 1 and 100),
  amount_cents integer not null check (amount_cents between 1 and 100000000),
  verified boolean not null default false,
  evidence_ref text check (length(evidence_ref) <= 150),
  evidence_document_id uuid references public.documents(id) on delete set null,
  forecast_rate_cents integer not null check (forecast_rate_cents between 1 and 10000000),
  required_minutes integer not null check (required_minutes between 0 and 10080),
  agreed_minutes integer not null check (agreed_minutes between 0 and 10080),
  interval_days integer not null check (interval_days in (7,14)),
  staffing_ratio text not null check (staffing_ratio ~ '^[1-9][0-9]?:[1-9][0-9]?$'),
  alert_percent integer not null default 90 check (alert_percent between 1 and 100),
  gap_minutes integer not null default 60 check (gap_minutes between 1 and 10080),
  created_at timestamptz not null default now()
);
create table if not exists public.provider_funding_adjustments (
  id uuid primary key,
  allocation_id uuid not null references public.provider_funding_allocations(id),
  amount_cents integer not null check (amount_cents <> 0),
  reason text not null check (length(trim(reason)) between 1 and 150),
  actor_id uuid not null references auth.users(id),
  created_at timestamptz not null default now()
);
create table if not exists public.provider_funding_shift_links (
  shift_id uuid primary key references public.support_shifts(id),
  allocation_id uuid not null references public.provider_funding_allocations(id),
  linked_at timestamptz not null default now()
);
alter table public.provider_funding_plans enable row level security;
alter table public.provider_funding_allocations enable row level security;
alter table public.provider_funding_adjustments enable row level security;
alter table public.provider_funding_shift_links enable row level security;
revoke all on public.provider_funding_plans, public.provider_funding_allocations,
  public.provider_funding_adjustments, public.provider_funding_shift_links from public, anon, authenticated;
grant select, insert, update on public.provider_funding_plans, public.provider_funding_allocations,
  public.provider_funding_adjustments, public.provider_funding_shift_links to service_role;

alter table public.support_shifts
  add column if not exists source_roster_shift_id text,
  add column if not exists actual_start_time timestamptz,
  add column if not exists actual_end_time timestamptz,
  add column if not exists shift_signoff_status text;

create index if not exists provider_funding_allocation_item_period
  on public.provider_funding_allocations (agreement_item_id, period_start, period_end);
create index if not exists provider_funding_adjustment_allocation
  on public.provider_funding_adjustments (allocation_id);
create index if not exists provider_funding_shift_allocation
  on public.provider_funding_shift_links (allocation_id);
create index if not exists provider_funding_roster_dates
  on public.support_shifts (organisation_id, participant_id, start_time);
create index if not exists provider_funding_invoice_dates
  on public.native_invoice_lines (organisation_id, participant_id, service_date);

create or replace function public.provider_funding_scope(actor uuid, tenant uuid)
returns boolean language sql stable security invoker set search_path = '' as $$
  select exists (
    select 1 from public.organisation_memberships m
    join public.organisations g on g.id = m.organisation_id
    where m.organisation_id = tenant and m.user_id = actor and m.access_status = 'active'
      and m.role::text in ('admin','owner','sole_provider')
      and to_jsonb(g)->>'platform_access_status' = 'active'
  )
$$;
revoke all on function public.provider_funding_scope(uuid,uuid) from public, anon, authenticated;
grant execute on function public.provider_funding_scope(uuid,uuid) to service_role;

create or replace function public.provider_funding_write(actor uuid, tenant uuid, client uuid, command text, input jsonb)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  plan public.provider_funding_plans;
  a public.provider_funding_allocations;
  item public.service_agreement_items;
  proposed record;
  change public.provider_funding_adjustments;
  shift_day date;
  existing_link uuid;
  effective_amount bigint;
  audit_record jsonb;
begin
  if not public.provider_funding_scope(actor,tenant) or not exists (
    select 1 from public.participants_or_clients p where p.organisation_id = tenant and p.id = client
  ) then raise exception 'Funding access denied' using errcode = '42501'; end if;

  -- Serialize changes to an individual participant, including overlapping periods.
  perform pg_advisory_xact_lock(hashtextextended(tenant::text || ':' || client::text, 0));
  if command = 'create' then
    select * into proposed from jsonb_to_record(input) as e(
      reference text, plan_start date, plan_end date, period_start date, period_end date,
      agreement_item_id uuid, component text, category text, amount_cents integer, verified boolean,
      evidence_ref text, evidence_document_id uuid, forecast_rate_cents integer,
      required_minutes integer, agreed_minutes integer, interval_days integer,
      staffing_ratio text, alert_percent integer, gap_minutes integer
    );
    if proposed.period_start < proposed.plan_start or proposed.period_end > proposed.plan_end
      or proposed.plan_end < proposed.plan_start
      or (proposed.verified is true and nullif(trim(proposed.evidence_ref),'') is null and proposed.evidence_document_id is null)
      then raise exception 'Invalid funding period or missing verification evidence' using errcode = '22023'; end if;
    if proposed.evidence_document_id is not null and not exists (
      select 1 from public.documents d where d.id = proposed.evidence_document_id
        and d.organisation_id = tenant and d.participant_id = client and d.visibility = 'manager-only'
    ) then raise exception 'Choose a restricted document for this participant' using errcode = '22023'; end if;
    select i.* into item from public.service_agreement_items i
    join public.service_agreements sa on sa.id = i.service_agreement_id
      and sa.organisation_id = i.organisation_id and sa.participant_id = i.participant_id
    where i.id = proposed.agreement_item_id and i.organisation_id = tenant and i.participant_id = client
      and lower(i.unit_type) in ('hour','hours','hourly','hr','hrs')
      and i.status = 'active' and sa.status = 'active'
      and proposed.period_start >= greatest(sa.start_date, coalesce(i.start_date,sa.start_date))
      and proposed.period_end <= least(coalesce(sa.end_date,'infinity'::date),coalesce(i.end_date,'infinity'::date));
    if not found then raise exception 'An active hourly agreement item covering these dates is required' using errcode = '22023'; end if;
    select p.* into plan from public.provider_funding_plans p
    where p.organisation_id = tenant and p.participant_id = client and p.reference = trim(proposed.reference);
    if found then
      if (plan.plan_start,plan.plan_end) is distinct from (proposed.plan_start,proposed.plan_end)
        then raise exception 'Use the original dates for this plan reference' using errcode = '22023'; end if;
    else
      insert into public.provider_funding_plans(organisation_id,participant_id,reference,plan_start,plan_end)
      values(tenant,client,trim(proposed.reference),proposed.plan_start,proposed.plan_end) returning * into plan;
    end if;
    select f.* into a from public.provider_funding_allocations f join public.provider_funding_plans p on p.id = f.plan_id
    where p.organisation_id = tenant and p.participant_id = client and f.agreement_item_id = item.id
      and f.period_start <= proposed.period_end and f.period_end >= proposed.period_start limit 1;
    if found then
      if (a.plan_id,a.period_start,a.period_end,a.component,a.category,a.amount_cents,a.verified,
          a.evidence_ref,a.evidence_document_id,a.forecast_rate_cents,a.required_minutes,a.agreed_minutes,
          a.interval_days,a.staffing_ratio,a.alert_percent,a.gap_minutes) is not distinct from
         (plan.id,proposed.period_start,proposed.period_end,trim(proposed.component),trim(proposed.category),
          proposed.amount_cents,coalesce(proposed.verified,false),nullif(trim(proposed.evidence_ref),''),
          proposed.evidence_document_id,coalesce(proposed.forecast_rate_cents,round(item.agreed_rate * 100)::int),
          proposed.required_minutes,proposed.agreed_minutes,proposed.interval_days,
          proposed.staffing_ratio,proposed.alert_percent,proposed.gap_minutes)
      then return jsonb_build_object('id',a.id); end if;
      raise exception 'This agreement item already has a funding allocation overlapping the selected dates' using errcode = '23505';
    end if;
    insert into public.provider_funding_allocations(plan_id,agreement_item_id,period_start,period_end,component,category,
      amount_cents,verified,evidence_ref,evidence_document_id,forecast_rate_cents,required_minutes,agreed_minutes,
      interval_days,staffing_ratio,alert_percent,gap_minutes)
    values(plan.id,item.id,proposed.period_start,proposed.period_end,trim(proposed.component),trim(proposed.category),
      proposed.amount_cents,coalesce(proposed.verified,false),nullif(trim(proposed.evidence_ref),''),proposed.evidence_document_id,
      coalesce(proposed.forecast_rate_cents,round(item.agreed_rate * 100)::int),proposed.required_minutes,proposed.agreed_minutes,
      proposed.interval_days,proposed.staffing_ratio,proposed.alert_percent,proposed.gap_minutes) returning * into a;
    audit_record := jsonb_build_object('amount_cents',a.amount_cents,'verified',a.verified);
  else
    select f.* into a from public.provider_funding_allocations f join public.provider_funding_plans p on p.id = f.plan_id
    where f.id = (input->>'allocation_id')::uuid and p.organisation_id = tenant and p.participant_id = client;
    if not found then raise exception 'Allocation unavailable' using errcode = '42501'; end if;
    if command = 'adjust' then
      select * into change from public.provider_funding_adjustments where id = (input->>'request_id')::uuid;
      if found then
        if (change.allocation_id,change.amount_cents,change.reason) =
           (a.id,(input->>'amount_cents')::int,trim(input->>'reason')) then return jsonb_build_object('id',a.id); end if;
        raise exception 'This adjustment reference has already been used' using errcode = '23505';
      end if;
      select a.amount_cents + coalesce(sum(t.amount_cents),0) + (input->>'amount_cents')::int into effective_amount
      from public.provider_funding_adjustments t where t.allocation_id = a.id;
      if effective_amount < 0 or effective_amount > 100000000 then
        raise exception 'The resulting allocation must be between $0 and $1,000,000' using errcode = '22023';
      end if;
      insert into public.provider_funding_adjustments(id,allocation_id,amount_cents,reason,actor_id)
        values((input->>'request_id')::uuid,a.id,(input->>'amount_cents')::int,trim(input->>'reason'),actor);
      audit_record := jsonb_build_object('amount_cents',(input->>'amount_cents')::int,'result_cents',effective_amount);
    elsif command = 'verify' then
      if a.verified then return jsonb_build_object('id',a.id); end if;
      if coalesce(length(trim(input->>'evidence_ref')),0) not between 1 and 150 then
        raise exception 'A verification reference is required' using errcode = '22023';
      end if;
      update public.provider_funding_allocations set verified = true, evidence_ref = trim(input->>'evidence_ref')
        where id = a.id;
      audit_record := jsonb_build_object('verified',true);
    elsif command = 'link' then
      select (s.start_time at time zone 'Australia/Sydney')::date into shift_day
      from public.support_shifts s join public.service_agreement_items i on i.id = a.agreement_item_id
      where s.id = (input->>'shift_id')::uuid and s.organisation_id = tenant and s.participant_id = client
        and (s.source_roster_shift_id is null or s.source_roster_shift_id = s.id::text)
        and (s.service_agreement_id is null or s.service_agreement_id = i.service_agreement_id);
      if not found or shift_day not between a.period_start and a.period_end
        then raise exception 'The service does not belong to this allocation period' using errcode = '22023'; end if;
      select l.allocation_id into existing_link from public.provider_funding_shift_links l where l.shift_id = (input->>'shift_id')::uuid;
      if existing_link = a.id then return jsonb_build_object('id',a.id); end if;
      if existing_link is not null then raise exception 'This service already has an allocation' using errcode = '23505'; end if;
      insert into public.provider_funding_shift_links(shift_id,allocation_id) values((input->>'shift_id')::uuid,a.id);
      audit_record := jsonb_build_object('shift_id',input->>'shift_id');
    else
      raise exception 'Unknown funding action' using errcode = '22023';
    end if;
  end if;
  insert into public.audit_logs(organisation_id,actor_id,action,entity_type,entity_id,metadata)
  values(tenant,actor,'provider_funding_' || command,'provider_funding_allocation',a.id,audit_record);
  return jsonb_build_object('id',a.id);
end
$$;
revoke all on function public.provider_funding_write(uuid,uuid,uuid,text,jsonb) from public, anon, authenticated;
grant execute on function public.provider_funding_write(uuid,uuid,uuid,text,jsonb) to service_role;

-- Return only fields needed for the participant forecast, never note text or storage paths.
create or replace function public.provider_funding_read(actor uuid, tenant uuid, client uuid default null)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare
  from_day date;
  to_day date;
begin
  if not public.provider_funding_scope(actor,tenant) then
    raise exception 'Funding access denied' using errcode = '42501';
  end if;
  if client is null then
    return jsonb_build_object('clients',coalesce((
      select jsonb_agg(r order by r.name,r.id) from (
        select p.id,p.name from public.participants_or_clients p where p.organisation_id = tenant
      ) r
    ),'[]'));
  end if;
  if not exists(select 1 from public.participants_or_clients p where p.id=client and p.organisation_id=tenant) then
    raise exception 'Participant not found' using errcode = '42501';
  end if;

  select min(a.period_start),max(a.period_end) into from_day,to_day
  from public.provider_funding_allocations a join public.provider_funding_plans p on p.id=a.plan_id
  where p.organisation_id=tenant and p.participant_id=client;

  return jsonb_build_object(
    'allocations',coalesce((
      select jsonb_agg(to_jsonb(a) || jsonb_build_object(
        'reference',p.reference,'plan_start',p.plan_start,'plan_end',p.plan_end,'item_name',i.support_item_name,
        'item_code',i.support_item_number,
        'agreement_active',sa.status='active' and i.status='active',
        'adjustments',coalesce((select jsonb_agg(jsonb_build_object('amount_cents',x.amount_cents,
          'reason',x.reason,'created_at',x.created_at) order by x.created_at,x.id)
          from public.provider_funding_adjustments x where x.allocation_id=a.id),'[]')
      ) order by a.period_start,a.id)
      from public.provider_funding_allocations a join public.provider_funding_plans p on p.id=a.plan_id
      join public.service_agreement_items i on i.id=a.agreement_item_id and i.organisation_id=tenant and i.participant_id=client
      join public.service_agreements sa on sa.id=i.service_agreement_id and sa.organisation_id=tenant and sa.participant_id=client
      where p.organisation_id=tenant and p.participant_id=client
    ),'[]'),
    'items',coalesce((
      select jsonb_agg(jsonb_build_object('id',i.id,'name',i.support_item_name,'code',i.support_item_number,
        'rate_cents',round(i.agreed_rate*100)::int,'start',greatest(sa.start_date,coalesce(i.start_date,sa.start_date)),
        'end',least(sa.end_date,i.end_date)) order by i.support_item_name,i.id)
      from public.service_agreement_items i join public.service_agreements sa on sa.id=i.service_agreement_id
        and sa.organisation_id=tenant and sa.participant_id=client
      where i.organisation_id=tenant and i.participant_id=client and i.status='active' and sa.status='active'
        and lower(i.unit_type) in ('hour','hours','hourly','hr','hrs')
    ),'[]'),
    'documents',coalesce((
      select jsonb_agg(jsonb_build_object('id',d.id,'type',d.document_type,'date',d.created_at::date) order by d.created_at desc,d.id)
      from public.documents d where d.organisation_id=tenant and d.participant_id=client and d.visibility='manager-only'
    ),'[]'),
    'shifts',coalesce((
      select jsonb_agg(jsonb_build_object('id',s.id,'day',(s.start_time at time zone 'Australia/Sydney')::date,
        'start',s.start_time,'end',s.end_time,'status',s.status,'actual_start',s.actual_start_time,'actual_end',s.actual_end_time,
        'verified',coalesce(s.shift_signoff_status='approved',false),'allocation_id',l.allocation_id,
        'title',coalesce(s.title,s.support_type,'Support')) order by s.start_time,s.id)
      from public.support_shifts s left join public.provider_funding_shift_links l on l.shift_id=s.id
      where s.organisation_id=tenant and s.participant_id=client and s.status not in ('draft','archived')
        and (s.source_roster_shift_id is null or s.source_roster_shift_id=s.id::text)
        and s.start_time >= (from_day::timestamp at time zone 'Australia/Sydney')
        and s.start_time < ((to_day+1)::timestamp at time zone 'Australia/Sydney')
        and exists (select 1 from public.provider_funding_allocations a join public.provider_funding_plans p on p.id=a.plan_id
          where p.organisation_id=tenant and p.participant_id=client
            and (s.start_time at time zone 'Australia/Sydney')::date between a.period_start and a.period_end)
    ),'[]'),
    'invoices',coalesce((
      select jsonb_agg(jsonb_build_object('id',i.id,'shift_id',coalesce(nullif(s.source_roster_shift_id,''),s.id::text),
        'agreement_item_id',i.service_agreement_item_id,'service_day',i.service_date,'amount_cents',round(i.amount*100)::bigint) order by i.service_date,i.id)
      from public.native_invoice_lines i join public.native_invoices n on n.id=i.invoice_id
        and n.organisation_id=tenant and n.participant_id=client and n.status in ('approved','sent','paid')
      left join public.support_shifts s on s.id=i.shift_id and s.organisation_id=tenant and s.participant_id=client
      where i.organisation_id=tenant and i.participant_id=client and i.service_date between from_day and to_day
        and exists (select 1 from public.provider_funding_allocations a join public.provider_funding_plans p on p.id=a.plan_id
          where p.organisation_id=tenant and p.participant_id=client and i.service_date between a.period_start and a.period_end)
    ),'[]'),
    'goals',coalesce((
      select jsonb_agg(jsonb_build_object('id',g.id,'goal',g.title,'status',g.status,
        'outcome',e.verified_progress_status,'evidence_date',e.evidence_date) order by g.id)
      from public.participant_goals g
      left join lateral (select v.verified_progress_status,v.evidence_date from public.goal_evidence v
        where v.organisation_id=tenant and v.participant_id=client and v.participant_goal_id=g.id
          and v.verification_status in ('approved','edited') order by evidence_date desc,id desc limit 1) e on true
      where g.organisation_id=tenant and g.participant_id=client and g.status in ('active','achieved')
    ),'[]')
  );
end
$$;
revoke all on function public.provider_funding_read(uuid,uuid,uuid) from public, anon, authenticated;
grant execute on function public.provider_funding_read(uuid,uuid,uuid) to service_role;
