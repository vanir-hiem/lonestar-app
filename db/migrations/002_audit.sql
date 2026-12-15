-- Append-only audit log. Every insert, update and delete on a business table
-- is written here with who did it and whether a person, the AI or the system acted.

create table audit_log (
  id          bigserial primary key,
  at          timestamptz not null default now(),
  actor_user  int,
  actor_kind  text not null check (actor_kind in ('person', 'ai', 'system')),
  action      text not null,                 -- INSERT / UPDATE / DELETE
  table_name  text not null,
  record_id   text,
  old_row     jsonb,
  new_row     jsonb
);

create or replace function audit_row() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  uid  int  := nullif(current_setting('app.user_id', true), '')::int;
  kind text := coalesce(nullif(current_setting('app.actor_kind', true), ''), 'system');
begin
  insert into audit_log (actor_user, actor_kind, action, table_name, record_id, old_row, new_row)
  values (uid, kind, tg_op, tg_table_name,
          coalesce((case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end) ->> 'id', null),
          case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) end,
          case when tg_op in ('INSERT', 'UPDATE') then to_jsonb(new) end);
  return coalesce(new, old);
end $$;

create or replace function audit_log_is_append_only() returns trigger
language plpgsql as $$
begin
  raise exception 'audit_log is append-only';
end $$;

create trigger audit_log_no_update before update or delete on audit_log
  for each row execute function audit_log_is_append_only();

do $$
declare t text;
begin
  foreach t in array array['customers','sites','equipment','technicians','settings','jobs',
                           'work_orders','work_order_photos','time_entries','parts_used',
                           'estimates','estimate_lines','review_items','app_users'] loop
    execute format('create trigger %I_audit after insert or update or delete on %I
                    for each row execute function audit_row()', t, t);
  end loop;
end $$;
