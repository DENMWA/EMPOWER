-- Isolated Sydney roster pilot only. All rows are synthetic and rolled back.
begin;
do $test$
declare
  tenant uuid := gen_random_uuid(); other uuid := gen_random_uuid(); worker uuid := gen_random_uuid(); actor uuid := gen_random_uuid();
  client uuid := gen_random_uuid(); unrelated uuid := gen_random_uuid(); agreement uuid := gen_random_uuid(); item uuid := gen_random_uuid();
  allocation uuid; service uuid := gen_random_uuid(); cancelled uuid := gen_random_uuid(); invoice uuid := gen_random_uuid();
  request_id uuid := gen_random_uuid(); doc jsonb; payload jsonb; call_result jsonb;
begin
  insert into public.organisations(id,name) values (tenant,'Synthetic funding provider'),(other,'Synthetic other provider');
  insert into auth.users(id,email) values (actor,'funding-owner+'||actor||'@example.invalid'),(worker,'funding-worker+'||worker||'@example.invalid');
  insert into public.users(id,organisation_id,name,email,role)
    values(actor,tenant,'Synthetic owner','funding-owner+'||actor||'@example.invalid','owner'),
          (worker,tenant,'Synthetic worker','funding-worker+'||worker||'@example.invalid','support_worker');
  insert into public.organisation_memberships(organisation_id,user_id,role) values (tenant,actor,'owner'),(tenant,worker,'support_worker')
    on conflict (organisation_id,user_id) do nothing;
  insert into public.participants_or_clients(id,organisation_id,name) values (client,tenant,'Synthetic participant'),(unrelated,other,'Synthetic unrelated');
  insert into public.service_agreements(id,organisation_id,participant_id,start_date,end_date,invoice_recipient_type,status)
    values (agreement,tenant,client,'2031-01-01','2031-01-31','participant','active');
  insert into public.service_agreement_items(id,organisation_id,service_agreement_id,participant_id,support_item_number,support_item_name,agreed_rate,unit_type)
    values(item,tenant,agreement,client,'SYNTHETIC','Direct support',100,'hour');
  payload:=jsonb_build_object('reference','Synthetic Plan','plan_start','2031-01-01','plan_end','2031-01-31',
    'period_start','2031-01-01','period_end','2031-01-14','agreement_item_id',item,'component','Core','category','Daily activities',
    'amount_cents',30000,'verified',true,'evidence_ref','Synthetic agreement','required_minutes',240,'agreed_minutes',120,
    'interval_days',7,'staffing_ratio','1:1','alert_percent',90,'gap_minutes',60);
  call_result:=public.provider_funding_write(actor,tenant,client,'create',payload);
  allocation:=(call_result->>'id')::uuid;
  if public.provider_funding_write(actor,tenant,client,'create',payload) <> call_result then raise exception 'Create retry duplicated allocation'; end if;
  perform public.provider_funding_write(actor,tenant,client,'create',payload||jsonb_build_object('period_start','2031-01-15','period_end','2031-01-31'));
  payload:=jsonb_build_object('allocation_id',allocation,'request_id',request_id,'amount_cents',1000,'reason','Synthetic adjustment');
  perform public.provider_funding_write(actor,tenant,client,'adjust',payload);
  perform public.provider_funding_write(actor,tenant,client,'adjust',payload);
  begin perform public.provider_funding_read(worker,tenant,client);raise exception 'Worker could read funding';
    exception when insufficient_privilege then null;end;
  begin perform public.provider_funding_read(actor,tenant,unrelated);raise exception 'Cross-org funding readable';
    exception when insufficient_privilege then null;end;
  insert into public.support_shifts(id,organisation_id,participant_id,service_agreement_id,start_time,end_time,status,actual_start_time,actual_end_time,shift_signoff_status)
    values(service,tenant,client,agreement,'2031-01-03 10:00+11','2031-01-03 12:00+11','completed','2031-01-03 10:00+11','2031-01-03 12:00+11','approved'),
          (cancelled,tenant,client,agreement,'2031-01-04 10:00+11','2031-01-04 12:00+11','cancelled',null,null,'not_started');
  perform public.provider_funding_write(actor,tenant,client,'link',jsonb_build_object('allocation_id',allocation,'shift_id',service));
  perform public.provider_funding_write(actor,tenant,client,'link',jsonb_build_object('allocation_id',allocation,'shift_id',cancelled));
  insert into public.native_invoices(id,organisation_id,participant_id,invoice_number,billing_period_start,billing_period_end,invoice_date,status)
    values(invoice,tenant,client,'SYNTHETIC','2031-01-01','2031-01-07','2031-01-08','approved');
  insert into public.native_invoice_lines(organisation_id,invoice_id,shift_id,service_agreement_id,service_agreement_item_id,participant_id,service_date,
    support_item_number,support_item_name,quantity,unit_type,rate,amount,pricing_version_name,agreed_rate_used)
    values(tenant,invoice,service,agreement,item,client,'2031-01-03','SYNTHETIC','Direct support',1,'hour',100,100,'Synthetic',100);
  doc:=public.provider_funding_read(actor,tenant,client);
  if jsonb_array_length(doc->'allocations')<>2 or jsonb_array_length(doc->'shifts')<>2 or jsonb_array_length(doc->'invoices')<>1
    or doc#>>'{invoices,0,amount_cents}'<>'10000' or doc#>>'{allocations,0,adjustments,0,amount_cents}'<>'1000'
    or jsonb_array_length(doc#>'{allocations,0,adjustments}')<>1 then raise exception 'Funding integration mismatch';end if;
  if has_table_privilege('authenticated','public.provider_funding_allocations','select') or
     has_function_privilege('authenticated','public.provider_funding_write(uuid,uuid,uuid,text,jsonb)','execute') then
     raise exception 'Funding accessible through Data API without the server';end if;
end $test$;
select 'two allocations, one verified service, one cancellation, one partial invoice; retries and isolation passed' as result;
rollback;
