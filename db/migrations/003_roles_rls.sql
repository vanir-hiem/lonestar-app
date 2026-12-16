-- Least privilege. The API connects as lonestar_api and sets, per request:
--   app.user_id, app.role (owner | office | tech), app.tech_id, app.actor_kind
-- Row-level security then decides what each person can see and change.
-- The MCP server connects as lonestar_mcp: read-only, plus one function that
-- can only create a draft that lands in the review queue.
-- (On Supabase the same policies key off auth.uid() and a profiles table.)

do $$ begin
  if not exists (select from pg_roles where rolname = 'lonestar_api') then
    create role lonestar_api login password 'lonestar_api';
  end if;
  if not exists (select from pg_roles where rolname = 'lonestar_mcp') then
    create role lonestar_mcp login password 'lonestar_mcp';
  end if;
end $$;

create or replace function app_role() returns text language sql stable as
  $$ select coalesce(nullif(current_setting('app.role', true), ''), 'none') $$;
create or replace function app_tech_id() returns int language sql stable as
  $$ select nullif(current_setting('app.tech_id', true), '')::int $$;
create or replace function is_office() returns boolean language sql stable as
  $$ select app_role() in ('owner', 'office') $$;

grant usage on schema public to lonestar_api, lonestar_mcp;
grant select, insert, update on all tables in schema public to lonestar_api;
grant usage on all sequences in schema public to lonestar_api;
grant delete on time_entries, estimate_lines to lonestar_api;  -- office corrections only (RLS)
revoke update, delete on audit_log from lonestar_api;
revoke insert on audit_log from lonestar_api;  -- only the audit trigger writes it

-- MCP: read business tables, never pricing internals or users.
grant select on customers, sites, equipment, technicians, jobs, work_orders,
                time_entries, parts_used, estimates, review_items to lonestar_mcp;

alter table customers      enable row level security;
alter table sites          enable row level security;
alter table equipment      enable row level security;
alter table technicians    enable row level security;
alter table settings       enable row level security;
alter table jobs           enable row level security;
alter table notifications  enable row level security;
alter table work_orders    enable row level security;
alter table work_order_photos enable row level security;
alter table time_entries   enable row level security;
alter table parts_used     enable row level security;
alter table estimates      enable row level security;
alter table estimate_lines enable row level security;
alter table check_runs     enable row level security;
alter table check_results  enable row level security;
alter table review_items   enable row level security;
alter table audit_log      enable row level security;
alter table app_users      enable row level security;

-- Office and owner: full access to business tables.
do $$
declare t text;
begin
  foreach t in array array['customers','sites','equipment','technicians','settings','jobs','notifications',
                           'work_orders','work_order_photos','time_entries','parts_used','estimates',
                           'estimate_lines','check_runs','check_results','review_items','app_users'] loop
    execute format('create policy office_all on %I to lonestar_api using (is_office()) with check (is_office())', t);
  end loop;
end $$;

create policy office_read on audit_log for select to lonestar_api using (is_office());

-- Techs: reference data they need on site, read only.
create policy tech_read on customers  for select to lonestar_api using (app_role() = 'tech');
create policy tech_read on sites      for select to lonestar_api using (app_role() = 'tech');
create policy tech_read on equipment  for select to lonestar_api using (app_role() = 'tech');
create policy tech_self on technicians for select to lonestar_api using (id = app_tech_id());
create policy tech_self on app_users   for select to lonestar_api using (technician_id = app_tech_id());

-- Techs: only their own jobs, notifications, work orders, time and parts.
create policy tech_own on jobs for select to lonestar_api using (technician_id = app_tech_id());
create policy tech_own on notifications to lonestar_api
  using (technician_id = app_tech_id()) with check (technician_id = app_tech_id());
create policy tech_own_read on work_orders for select to lonestar_api using (technician_id = app_tech_id());
create policy tech_own_insert on work_orders for insert to lonestar_api
  with check (technician_id = app_tech_id() and status in ('submitted', 'auto_saved', 'needs_review'));
create policy tech_own_update on work_orders for update to lonestar_api
  using (technician_id = app_tech_id() and status in ('submitted', 'needs_review'))
  with check (technician_id = app_tech_id() and status in ('submitted', 'auto_saved', 'needs_review'));
create policy tech_own on work_order_photos to lonestar_api
  using (exists (select 1 from work_orders w where w.id = work_order_id and w.technician_id = app_tech_id()))
  with check (exists (select 1 from work_orders w where w.id = work_order_id and w.technician_id = app_tech_id()));
create policy tech_own on time_entries to lonestar_api
  using (technician_id = app_tech_id()) with check (technician_id = app_tech_id());
create policy tech_own on parts_used to lonestar_api
  using (exists (select 1 from work_orders w where w.id = work_order_id and w.technician_id = app_tech_id()))
  with check (exists (select 1 from work_orders w where w.id = work_order_id and w.technician_id = app_tech_id()));
-- A tech's low-confidence submission must be able to open a review item, but never read or clear one.
create policy tech_open_review on review_items for insert to lonestar_api
  with check (app_role() = 'tech' and status = 'open'
              and exists (select 1 from work_orders w where w.id = work_order_id and w.technician_id = app_tech_id()));
-- Techs get no policy on estimates, estimate lines, settings (rates), checks or the audit log: no access.

-- MCP read policies (lonestar_mcp has SELECT grants only).
do $$
declare t text;
begin
  foreach t in array array['customers','sites','equipment','technicians','jobs','work_orders',
                           'time_entries','parts_used','estimates','review_items'] loop
    execute format('create policy mcp_read on %I for select to lonestar_mcp using (true)', t);
  end loop;
end $$;

-- The only write the AI assistant can make: a draft work order in the review queue.
create or replace function mcp_create_draft_work_order(p_note text, p_customer_id int default null,
                                                       p_site_id int default null)
returns int language plpgsql security definer set search_path = public as $$
declare wo_id int;
begin
  perform set_config('app.actor_kind', 'ai', true);
  insert into work_orders (source, raw_text, customer_id, site_id, status, created_by_ai)
  values ('mcp_draft', p_note, p_customer_id, p_site_id, 'needs_review', true)
  returning id into wo_id;
  insert into review_items (work_order_id, reason)
  values (wo_id, 'Draft created by the AI assistant; a person must review it');
  return wo_id;
end $$;
revoke all on function mcp_create_draft_work_order(text, int, int) from public;
grant execute on function mcp_create_draft_work_order(text, int, int) to lonestar_mcp;

-- Techs read only the confidence threshold from settings, never labor rates.
create policy tech_threshold on settings for select to lonestar_api
  using (app_role() = 'tech' and key = 'confidence_threshold');

-- Token lookup without granting anyone read access to app_users.
create or replace function auth_user_for_token(p_token text)
returns table (id int, name text, role text, technician_id int)
language sql stable security definer set search_path = public as $$
  select id, name, role, technician_id from app_users where api_token = p_token
$$;
revoke all on function auth_user_for_token(text) from public;
grant execute on function auth_user_for_token(text) to lonestar_api;

-- Blocked attempts are audited too (nothing changes, so the row trigger never fires).
create or replace function log_denied(p_action text, p_table text, p_record text)
returns void language sql security definer set search_path = public as $$
  insert into audit_log (actor_user, actor_kind, action, table_name, record_id)
  values (nullif(current_setting('app.user_id', true), '')::int, 'person', 'DENIED ' || p_action, p_table, p_record)
$$;
revoke all on function log_denied(text, text, text) from public;
grant execute on function log_denied(text, text, text) to lonestar_api;
