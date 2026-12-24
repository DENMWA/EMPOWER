-- Isolated Sydney roster pilot only. All rows are synthetic and rolled back.
begin;
do $test$
declare
  tenant uuid:=gen_random_uuid(); coordinator uuid:=gen_random_uuid(); worker uuid:=gen_random_uuid();
  client uuid:=gen_random_uuid(); shift uuid:=gen_random_uuid(); invite uuid:=gen_random_uuid(); credential uuid:=gen_random_uuid();
  shift_day date; starts timestamptz; ends timestamptz; slot uuid; batch uuid:=gen_random_uuid(); offer uuid; result jsonb;
  manager_mail text:='manager+'||coordinator||'@example.invalid'; worker_mail text:='worker+'||worker||'@example.invalid';
begin
  shift_day:=(now() at time zone 'Australia/Sydney')::date+7;
  while extract(isodow from shift_day)>5 loop shift_day:=shift_day+1;end loop;
  starts:=(shift_day+time '10:00') at time zone 'Australia/Sydney';ends:=starts+interval '2 hours';
  insert into public.organisations(id,name) values(tenant,'Synthetic cover provider');
  insert into auth.users(id,email) values(coordinator,manager_mail),(worker,worker_mail);
  insert into public.users(id,organisation_id,name,email,role) values(coordinator,tenant,'Synthetic coordinator',manager_mail,'owner'),
    (worker,tenant,'Synthetic worker',worker_mail,'support_worker');
  insert into public.organisation_memberships(organisation_id,user_id,role,employment_type) values(tenant,coordinator,'owner','permanent'),(tenant,worker,'support_worker','casual')
    on conflict (organisation_id,user_id) do update set employment_type=excluded.employment_type;
  insert into public.staff_invites(id,organisation_id,email,name,role,invite_status) values(invite,tenant,worker_mail,'Synthetic worker','support_worker','Active');
  insert into public.organisation_invites(organisation_id,staff_invite_id,email,name,role,invited_by,auth_user_id,status)
    values(tenant,invite,worker_mail,'Synthetic worker','support_worker',coordinator,worker,'accepted');
  insert into public.service_locations(organisation_id,id,name,status) values(tenant,'synthetic-pilot-house','Private synthetic site','active');
  insert into public.participants_or_clients(id,organisation_id,name) values(client,tenant,'Synthetic participant');
  insert into public.participant_house_assignments(organisation_id,participant_id,house_id,status,start_date)
    values(tenant,client,'synthetic-pilot-house','active',shift_day-30);
  insert into public.staff_house_assignments(organisation_id,user_id,house_id,status,start_date,assigned_by)
    values(tenant,worker,'synthetic-pilot-house','active',shift_day-30,coordinator);
  insert into public.smart_fill_pilots(organisation_id,house_id,approved_label,enabled)
    values(tenant,'synthetic-pilot-house','Pilot House',true);
  insert into public.smart_fill_workers(organisation_id,user_id,staff_invite_id,max_weekly_minutes,reviewed_until)
    values(tenant,worker,invite,2280,ends+interval '30 days');
  insert into public.staff_availability(organisation_id,staff_invite_id,availability_kind,weekday,start_time,end_time,recurring)
    values(tenant,invite,'available',extract(dow from shift_day),'06:00','18:00',true);
  insert into public.staff_credentials(id,organisation_id,staff_invite_id,credential_type,status,issued_date,expiry_date,created_by)
    values(credential,tenant,invite,'NDIS Worker Screening','current',shift_day-30,shift_day+30,coordinator);
  insert into public.smart_fill_clearances(organisation_id,credential_id,verified_by,verified_at,verified_until)
    values(tenant,credential,coordinator,clock_timestamp(),shift_day+30);
  insert into public.support_shifts(id,organisation_id,participant_id,service_location_id,status,start_time,end_time,staffing_ratio,timezone,support_type)
    values(shift,tenant,client,'synthetic-pilot-house','scheduled',starts,ends,'1:1','Australia/Sydney','Synthetic support');
  update public.support_shifts set title='Ordinary title edit' where id=shift;
  insert into public.smart_fill_shift_rules(organisation_id,shift_id,starts_at,ends_at,participant_id,support_type,staffing_ratio,required_credentials,ordinary_schads_reviewed,reviewed_by)
    values(tenant,shift,starts,ends,client,'Synthetic support','1:1',array['NDIS Worker Screening'],true,coordinator);
  result:=public.smart_fill_command(tenant,coordinator,'open',jsonb_build_object('shiftId',shift));
  if not coalesce((result->>'ok')::boolean,false) then raise exception 'Open rejected: %',result;end if;
  slot:=(result->>'slotId')::uuid;
  result:=public.smart_fill_command(tenant,coordinator,'preview',jsonb_build_object('batchId',batch,'slotIds',array[slot]));
  if (result->>'recipients') is distinct from '1' or exists(select 1 from public.smart_fill_jobs where organisation_id=tenant)
    then raise exception 'Preview did not find one recipient without queuing: %',result;end if;
  result:=public.smart_fill_command(tenant,coordinator,'email',jsonb_build_object('batchId',batch,'slotIds',array[slot],'reviewed',true));
  if not coalesce((result->>'ok')::boolean,false) then raise exception 'Approval rejected: %',result;end if;
  perform public.smart_fill_command(tenant,coordinator,'email',jsonb_build_object('batchId',batch,'slotIds',array[slot],'reviewed',true));
  perform public.smart_fill_command(tenant,null,'tick','{}');
  if (select count(*) from public.smart_fill_jobs where organisation_id=tenant and kind='email')<>1
    then raise exception 'Email is missing or duplicated';end if;
  select id into offer from public.smart_fill_offers where slot_id=slot and worker_id=worker;
  perform public.smart_fill_command(tenant,worker,'staff','{}');
  if exists(select 1 from public.shift_staff where shift_id=shift) then raise exception 'Reading booked a shift';end if;
  result:=public.smart_fill_command(tenant,worker,'accept',jsonb_build_object('offerId',offer));
  if not coalesce((result->>'ok')::boolean,false) or (select count(*) from public.shift_staff where shift_id=shift)<>1 then
    raise exception 'Booking rejected: %',result;end if;
end $test$;
select 'simulated email preview, approval, deduplication and booking passed' as result;
rollback;
