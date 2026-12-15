-- Fictional demo data. No real customers, employees, rates or financial data.
insert into settings (key, value, note) values
  ('confidence_threshold', 0.85, 'Work orders with every field at or above this auto-save'),
  ('labor_rate_cents', 12500, 'DEMO labor rate per hour; set the real rate in the dashboard'),
  ('parts_markup_pct', 25, 'DEMO markup on parts cost'),
  ('hours_tolerance', 0.25, 'Allowed difference between billed and logged hours');

insert into technicians (name, phone, email) values
  ('Alex Rivera', '555-0101', 'alex@example.com'),
  ('Jordan Lee', '555-0102', 'jordan@example.com'),
  ('Sam Ortiz', '555-0103', 'sam@example.com'),
  ('Riley Chen', '555-0104', 'riley@example.com');

insert into app_users (name, role, technician_id, api_token) values
  ('Owner (demo)', 'owner', null, 'demo-owner'),
  ('Office (demo)', 'office', null, 'demo-office'),
  ('Alex Rivera', 'tech', 1, 'demo-tech-alex'),
  ('Jordan Lee', 'tech', 2, 'demo-tech-jordan'),
  ('Sam Ortiz', 'tech', 3, 'demo-tech-sam'),
  ('Riley Chen', 'tech', 4, 'demo-tech-riley');

insert into customers (name, billing_email, phone) values
  ('Metro Airport Authority', 'ap@metro-airport.example', '555-0200'),
  ('Riverbend Concrete', 'billing@riverbend.example', '555-0300'),
  ('Trinity Paving Co.', 'office@trinitypaving.example', '555-0400');

insert into sites (customer_id, name, address, access_notes) values
  (1, 'Terminal C ramp', '100 Airfield Dr', 'Badge escort required past gate 4'),
  (1, 'Fleet maintenance yard', '120 Airfield Dr', null),
  (2, 'Batch plant', '55 Riverbend Rd', 'Hard hat and vest'),
  (3, 'I-30 widening job site', 'Mile marker 42', 'Check in with site super');

insert into equipment (site_id, make, model, serial, unit_number) values
  (1, 'Caterpillar', '950M wheel loader', 'CAT0950MKJ1234', 'L-12'),
  (2, 'JLG', '600S boom lift', 'JLG0300123456', 'BL-3'),
  (3, 'Volvo', 'L120H wheel loader', 'VCEL120HX5678', 'WL-7'),
  (4, 'Bobcat', 'T770 track loader', 'B3BR11111', 'TL-2'),
  (4, 'Wirtgen', 'W 210 cold milling machine', 'WIR210FI0099', 'MM-1');
