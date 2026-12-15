-- Lonestar Equip Pros: core relational model.
-- Plain Postgres 16, compatible with Supabase. Each table maps 1:1 to a
-- Quickbase table (see docs/quickbase-mapping.md).

create table app_users (
  id            serial primary key,
  name          text not null,
  role          text not null check (role in ('owner', 'office', 'tech')),
  technician_id int,
  api_token     text unique not null           -- v1 demo auth; Supabase Auth replaces this
);

create table technicians (
  id     serial primary key,
  name   text not null,
  phone  text,
  email  text,
  active boolean not null default true
);
alter table app_users add foreign key (technician_id) references technicians(id);

create table customers (
  id            serial primary key,
  name          text not null unique,
  billing_email text,
  phone         text,
  qbo_customer_id text
);

create table sites (
  id           serial primary key,
  customer_id  int not null references customers(id),
  name         text not null,
  address      text,
  access_notes text,                            -- gate codes, badging, escort rules
  unique (customer_id, name)
);

create table equipment (
  id          serial primary key,
  site_id     int not null references sites(id),
  make        text,
  model       text,
  serial      text,
  unit_number text
);
create unique index equipment_serial_uq on equipment (upper(serial)) where serial is not null;

-- Rate card: labor rates and parts markup live in data, not code.
create table settings (
  key   text primary key,
  value numeric not null,
  note  text
);

create table jobs (
  id               serial primary key,
  site_id          int references sites(id),
  technician_id    int references technicians(id),
  outlook_event_id text unique,                -- booked in the office Outlook calendar
  scheduled_start  timestamptz not null,
  scheduled_end    timestamptz,
  summary          text not null,
  status           text not null default 'scheduled'
                   check (status in ('scheduled', 'in_progress', 'done', 'cancelled'))
);

create table notifications (
  id            serial primary key,
  technician_id int not null references technicians(id),
  job_id        int references jobs(id),
  message       text not null,
  created_at    timestamptz not null default now(),
  read_at       timestamptz
);

create table work_orders (
  id             serial primary key,
  job_id         int references jobs(id),
  technician_id  int references technicians(id),
  source         text not null check (source in ('tech_app', 'email', 'mcp_draft', 'office')),
  raw_text       text not null,                -- primary source, kept verbatim
  customer_id    int references customers(id),
  site_id        int references sites(id),
  equipment_id   int references equipment(id),
  problem        text,
  work_performed text,
  extraction     jsonb,                        -- every field with value, confidence, evidence
  min_confidence numeric(4,3),
  status         text not null default 'submitted'
                 check (status in ('submitted', 'auto_saved', 'needs_review', 'approved', 'rejected')),
  created_by_ai  boolean not null default false,
  created_at     timestamptz not null default now()
);

create table work_order_photos (
  id            serial primary key,
  work_order_id int not null references work_orders(id),
  file_path     text not null,
  caption       text
);

create table time_entries (
  id            serial primary key,
  work_order_id int not null references work_orders(id),
  technician_id int not null references technicians(id),
  work_date     date not null,
  hours         numeric(5,2) not null check (hours > 0 and hours <= 24)
);

create table parts_used (
  id               serial primary key,
  work_order_id    int not null references work_orders(id),
  part_number      text,
  description      text not null,
  qty              numeric(8,2) not null check (qty > 0),
  unit_cost_cents  int
);

create table estimates (
  id              serial primary key,
  work_order_id   int not null references work_orders(id),
  status          text not null default 'draft'
                  check (status in ('draft', 'checked', 'flagged', 'approved', 'sent_to_qbo')),
  qbo_estimate_id text,
  approved_by     int references app_users(id),
  approved_at     timestamptz,
  created_at      timestamptz not null default now()
);

create table estimate_lines (
  id               serial primary key,
  estimate_id      int not null references estimates(id) on delete cascade,
  kind             text not null check (kind in ('labor', 'part', 'fee')),
  description      text not null,
  part_number      text,
  qty              numeric(8,2) not null,
  unit_price_cents int not null
);

-- Every run of the estimate check, and every rule result: the catch rate comes from here.
create table check_runs (
  id          serial primary key,
  estimate_id int not null references estimates(id),
  run_at      timestamptz not null default now(),
  passed      boolean not null
);

create table check_results (
  id           serial primary key,
  check_run_id int not null references check_runs(id),
  rule         text not null,
  ok           boolean not null,
  detail       text
);

create table review_items (
  id            serial primary key,
  work_order_id int references work_orders(id),
  estimate_id   int references estimates(id),
  reason        text not null,
  low_fields    text[] not null default '{}',
  status        text not null default 'open' check (status in ('open', 'cleared', 'rejected')),
  cleared_by    int references app_users(id),
  cleared_at    timestamptz,
  created_at    timestamptz not null default now(),
  check (work_order_id is not null or estimate_id is not null)
);
