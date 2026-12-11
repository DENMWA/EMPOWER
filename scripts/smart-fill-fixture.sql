-- Synthetic schema for an isolated PostgreSQL/PGlite simulator only.
create role anon;
create role authenticated;
create role service_role bypassrls;
create table organisations(id uuid primary key, platform_access_status text not null default 'active');
create table users(id uuid primary key,email text);
create table organisation_memberships(organisation_id uuid,user_id uuid,access_status text,employment_type text default 'casual');
create table staff_invites(id uuid primary key,organisation_id uuid,name text,email text,invite_status text);
create table organisation_invites(organisation_id uuid,staff_invite_id uuid,auth_user_id uuid,email text,status text);
create table participants_or_clients(id uuid primary key,organisation_id uuid,status text);
create table service_locations(organisation_id uuid,id text,name text,status text,primary key(organisation_id,id));
create table participant_house_assignments(organisation_id uuid,participant_id uuid,house_id text,status text,start_date date,end_date date);
create table staff_house_assignments(organisation_id uuid,user_id uuid,house_id text,status text,start_date date,end_date date);
create table staff_credentials(id uuid primary key,organisation_id uuid,staff_invite_id uuid,credential_type text,status text,
  issued_date date,expiry_date date,updated_at timestamptz);
create table staff_availability(organisation_id uuid,staff_invite_id uuid,availability_kind text,weekday smallint,
  specific_date date,recurring boolean,start_time time,end_time time);
create table support_shifts(id uuid primary key,organisation_id uuid,participant_id uuid,service_location_id text,status text,
  start_time timestamptz,end_time timestamptz,actual_start_time timestamptz,actual_end_time timestamptz,staffing_ratio text,support_type text,timezone text);
create table shift_staff(id uuid primary key default gen_random_uuid(),organisation_id uuid,shift_id uuid,staff_user_id uuid,
  staff_invite_id uuid,role text,status text,accepted_at timestamptz);
create table audit_logs(organisation_id uuid,actor_id uuid,action text,entity_type text,entity_id uuid,metadata jsonb);
grant select, insert, update, delete on all tables in schema public to service_role;
