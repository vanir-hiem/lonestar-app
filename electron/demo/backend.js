// Offline stand-in for the Lonestar API, used by the desktop demo build.
// It mirrors the routes in lonestar/api.py closely enough for the dashboard and the
// tech app to run unchanged, with fictional data kept in one JSON file on this PC.
// Ported pieces: Outlook booking (outlook.py), demo extractor + verify + route
// (extraction.py, intake.py) and the 7-rule estimate check (estimates.py).
'use strict';
// `store` is a file path (desktop app) or an object with load() and save(text) (browser demo).
const fs = typeof require === 'function' ? require('fs') : null;

const REQUIRED = ['customer', 'site', 'equipment_serial', 'problem', 'work_performed', 'hours'];
const LABELS = { customer: 'Customer:', site: 'Site:', equipment_serial: 'Serial:', problem: 'Problem:', work_performed: 'Work done:', hours: 'Hours:' };
// Demo parts catalog: cost in cents, so drafted estimates have real-looking prices.
const PART_COSTS = { 'sk-4471': 5200, 'wt-220': 1800, 'relay': 2400, 'starter relay': 2400 };

class HttpError extends Error { constructor(status, detail) { super(typeof detail === 'string' ? detail : detail.message); this.status = status; this.detail = detail; } }

const iso = d => new Date(d).toISOString();
const atHour = (day, h, m = 0) => { const d = new Date(day); d.setHours(h, m, 0, 0); return d.toISOString(); };
const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const localDay = d => { const x = new Date(d); return `${x.getFullYear()}-${x.getMonth() + 1}-${x.getDate()}`; };

function seed() {
  return {
    version: 1, seq: {}, day: localDay(Date.now()),
    settings: [
      { key: 'confidence_threshold', value: 0.85, note: 'Work orders with every field at or above this auto-save' },
      { key: 'hours_tolerance', value: 0.25, note: 'Allowed difference between billed and logged hours' },
      { key: 'labor_rate_cents', value: 12500, note: 'DEMO labor rate per hour; set the real rate in the dashboard' },
      { key: 'parts_markup_pct', value: 25, note: 'DEMO markup on parts cost' }],
    technicians: [
      { id: 1, name: 'Alex Rivera', email: 'alex@example.com', active: true },
      { id: 2, name: 'Jordan Lee', email: 'jordan@example.com', active: true },
      { id: 3, name: 'Sam Ortiz', email: 'sam@example.com', active: true },
      { id: 4, name: 'Riley Chen', email: 'riley@example.com', active: true }],
    users: [
      { id: 1, name: 'Owner (demo)', role: 'owner', technician_id: null, token: 'demo-owner' },
      { id: 2, name: 'Office (demo)', role: 'office', technician_id: null, token: 'demo-office' },
      { id: 3, name: 'Alex Rivera', role: 'tech', technician_id: 1, token: 'demo-tech-alex' },
      { id: 4, name: 'Jordan Lee', role: 'tech', technician_id: 2, token: 'demo-tech-jordan' },
      { id: 5, name: 'Sam Ortiz', role: 'tech', technician_id: 3, token: 'demo-tech-sam' },
      { id: 6, name: 'Riley Chen', role: 'tech', technician_id: 4, token: 'demo-tech-riley' }],
    customers: [
      { id: 1, name: 'Metro Airport Authority' }, { id: 2, name: 'Riverbend Concrete' }, { id: 3, name: 'Trinity Paving Co.' }],
    sites: [
      { id: 1, customer_id: 1, name: 'Terminal C ramp', address: '100 Airfield Dr', access_notes: 'Badge escort required past gate 4' },
      { id: 2, customer_id: 1, name: 'Fleet maintenance yard', address: '120 Airfield Dr', access_notes: null },
      { id: 3, customer_id: 2, name: 'Batch plant', address: '55 Riverbend Rd', access_notes: 'Hard hat and vest' },
      { id: 4, customer_id: 3, name: 'I-30 widening job site', address: 'Mile marker 42', access_notes: 'Check in with site super' }],
    equipment: [
      { id: 1, site_id: 1, make: 'Caterpillar', model: '950M wheel loader', serial: 'CAT0950MKJ1234', unit_number: 'L-12' },
      { id: 2, site_id: 2, make: 'JLG', model: '600S boom lift', serial: 'JLG0300123456', unit_number: 'BL-3' },
      { id: 3, site_id: 3, make: 'Volvo', model: 'L120H wheel loader', serial: 'VCEL120HX5678', unit_number: 'WL-7' },
      { id: 4, site_id: 4, make: 'Bobcat', model: 'T770 track loader', serial: 'B3BR11111', unit_number: 'TL-2' },
      { id: 5, site_id: 4, make: 'Wirtgen', model: 'W 210 cold milling machine', serial: 'WIR210FI0099', unit_number: 'MM-1' }],
    jobs: [], notifications: [], work_orders: [], time_entries: [], parts_used: [], photos: [],
    estimates: [], estimate_lines: [], check_runs: [], check_results: [], review_items: [], audit: [],
  };
}

class Backend {
  constructor(store) {
    this.store = typeof store === 'string' ? { load: () => fs.existsSync(store) ? fs.readFileSync(store, 'utf8') : null, save: t => fs.writeFileSync(store, t) } : store;
    this.s = null;
    try { const t = this.store?.load(); this.s = t ? JSON.parse(t) : null; } catch { this.s = null; }
    if (!this.s || this.s.version !== 1) this.reset(); else this.rollForward();
  }

  save() { try { this.store?.save(JSON.stringify(this.s)); } catch { /* storage unavailable: keep going in memory */ } }
  id(table) { this.s.seq[table] = (this.s.seq[table] || 0) + 1; return this.s.seq[table]; }
  insert(table, row, actor) {
    const r = { id: this.id(table), ...row };
    this.s[table].push(r);
    this.log(actor, 'INSERT', table, r.id);
    return r;
  }
  log(actor, action, table, record) {
    if (!actor) return;
    this.s.audit.push({ id: this.id('audit'), at: iso(Date.now()), actor_user: actor.user?.id ?? null, actor_kind: actor.kind,
      action, table_name: table, record_id: record == null ? null : String(record) });
  }
  setting(k) { return Number(this.s.settings.find(x => x.key === k)?.value ?? 0); }

  // Keep the demo day current: if the app is opened on a later day, move every date forward.
  rollForward() {
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const [y, m, d] = this.s.day.split('-').map(Number);
    const days = Math.round((today - new Date(y, m - 1, d)) / 864e5);
    if (days <= 0) return;
    const shift = t => t && iso(new Date(t).getTime() + days * 864e5);
    for (const j of this.s.jobs) { j.scheduled_start = shift(j.scheduled_start); j.scheduled_end = shift(j.scheduled_end); }
    for (const t of ['notifications', 'work_orders', 'estimates', 'check_runs', 'review_items']) for (const r of this.s[t]) r.created_at = shift(r.created_at);
    for (const r of this.s.check_runs) r.run_at = shift(r.run_at);
    for (const a of this.s.audit) a.at = shift(a.at);
    this.s.day = localDay(today);
    this.save();
  }

  // Fill a fresh demo day, same story as scripts/demo_scenario.py.
  reset() {
    this.s = seed();
    const office = this.actor('demo-office'), sys = { user: null, kind: 'system' };
    const today = new Date();
    const book = (eid, email, where, subject, h) => this.bookFromEvent({ id: eid, subject, location: { displayName: where },
      attendees: [{ emailAddress: { address: email } }], start: { dateTime: atHour(today, h) }, end: { dateTime: atHour(today, h + 2) } }, sys);
    book('demo-1', 'alex@example.com', 'Terminal C ramp', 'Loader L-12 hydraulic leak', 8);
    book('demo-2', 'jordan@example.com', 'Batch plant', 'Wheel loader no-start', 9);
    book('demo-3', 'sam@example.com', 'I-30 widening job site', 'Milling machine PM', 10);
    book('demo-4', 'riley@example.com', 'Fleet maintenance yard', 'Boom lift inspection', 13);
    const job = tid => this.s.jobs.find(j => j.technician_id === tid)?.id ?? null;
    const a = this.submitWorkOrder(this.actor('demo-tech-alex'), { job_id: job(1), photos: 2, text:
      'Metro Airport Authority, Terminal C ramp. Unit L-12 serial CAT0950MKJ1234.\nProblem: hydraulic leak at boom cylinder\nFixed: replaced seal kit (SK-4471), topped off fluid\n3.5 hrs' });
    this.submitWorkOrder(this.actor('demo-tech-jordan'), { job_id: job(2), photos: 1, text: 'batch plant loader wont start, swapped starter relay. 2 hrs. plate unreadable' });
    const s = this.submitWorkOrder(this.actor('demo-tech-sam'), { job_id: job(3), text:
      'Trinity Paving Co., I-30 widening job site, MM-1 serial WIR210FI0099.\nProblem: scheduled 500 hr PM\nDid: changed oil and filters, replaced 2 x cutter teeth (WT-220)\n4 hrs' });
    this.intakeEmail(office, { sender: 'office@trinitypaving.example', subject: 'Track loader TL-2 down',
      body: 'Hi, our Bobcat at the I-30 widening job site is throwing a code and won\'t move. Can someone come out tomorrow?' });
    // Alex's estimate with labor keyed as 5 h instead of 3.5: the check catches it.
    const eid = this.draftEstimate(office, a.work_order_id);
    const lines = this.lines(eid).map(l => ({ ...l, qty: l.kind === 'labor' ? 5 : l.qty }));
    this.replaceLines(office, eid, lines);
    this.runCheck(office, eid);
    this.draftEstimate(office, s.work_order_id);
    for (const n of this.s.notifications) if (n.technician_id !== 4) n.read_at = iso(Date.now());
    this.save();
  }

  actor(token) {
    const u = this.s.users.find(x => x.token === token);
    return u ? { user: u, kind: 'person' } : null;
  }

  // ------------------------------------------------------------- Outlook booking
  bookFromEvent(event, actor) {
    const emails = (event.attendees || []).map(a => (a.emailAddress?.address || '').toLowerCase());
    const cats = (event.categories || []).map(c => c.toLowerCase());
    const tech = this.s.technicians.find(t => t.active && ((t.email && emails.includes(t.email.toLowerCase()))
      || cats.includes(t.name.toLowerCase()) || cats.includes(t.name.split(' ')[0].toLowerCase())));
    const text = `${(event.location?.displayName || '').toLowerCase()} ${(event.subject || '').toLowerCase()}`;
    const site = this.s.sites.find(s => text.includes(s.name.toLowerCase()) || (s.address && text.includes(s.address.toLowerCase())));
    if (!event.start?.dateTime) throw new HttpError(422, 'event has no start time');
    const start = iso(event.start.dateTime), end = event.end?.dateTime ? iso(event.end.dateTime) : null;
    const cancelled = !!event.isCancelled;
    let job = this.s.jobs.find(j => j.outlook_event_id === event.id), created = !job;
    const row = { outlook_event_id: event.id, technician_id: tech?.id ?? null, site_id: site?.id ?? null, scheduled_start: start,
      scheduled_end: end, summary: event.subject || '(no subject)', status: cancelled ? 'cancelled' : 'scheduled' };
    if (job) { Object.assign(job, row); this.log(actor, 'UPDATE', 'jobs', job.id); }
    else job = this.insert('jobs', { ...row, created_at: iso(Date.now()) }, actor);
    if (tech) {
      const verb = cancelled ? 'cancelled' : created ? 'New job' : 'Job updated';
      const when = new Date(start).toLocaleString('en-US', { weekday: 'short', month: 'short', day: '2-digit', hour: 'numeric', minute: '2-digit' });
      this.insert('notifications', { technician_id: tech.id, job_id: job.id, message: `${verb}: ${event.subject || ''}, ${when}`,
        created_at: iso(Date.now()), read_at: null }, actor);
    }
    return { job_id: job.id, created, technician_id: tech?.id ?? null, site_id: site?.id ?? null, needs_attention: !tech || !site };
  }

  // ------------------------------------------------------------- intake
  extract(text) {
    const low = text.toLowerCase(), flat = norm(text);
    const found = (value, evidence, conf) => ({ value: value ?? null, confidence: value ? conf : 0, evidence: evidence ?? null });
    const site = this.s.sites.find(s => low.includes(s.name.toLowerCase()));
    let custName = site ? this.s.customers.find(c => c.id === site.customer_id).name : null;
    const cust = this.s.customers.find(c => low.includes(c.name.toLowerCase()));
    if (cust) custName = cust.name;
    const equip = this.s.equipment.find(e => e.serial && flat.includes(norm(e.serial)));
    const hours = [...text.matchAll(/(\d+(?:\.\d+)?)\s*(?:hrs?|hours?)\b/gi)].pop();
    const problem = text.match(/(?:problem|issue|complaint)\s*[:\-]\s*([^\n.]+)/i);
    const work = text.match(/(?:work done|did|fixed|repair(?:ed)?)\s*[:\-]?\s*([^\n.]+)/i);
    const parts = [...text.matchAll(/(?:replaced|installed|part[:\s])\s*(?:(\d+)\s*x\s*)?([^,.;\n]+?)(?:\s*\(([A-Z0-9-]{4,})\))?(?=[,.;\n]|$)/gi)]
      .map(m => ({ description: m[2].trim(), part_number: m[3] || null, qty: Number(m[1] || 1), confidence: m[3] ? 0.9 : 0.7 }));
    return {
      customer: found(custName, cust ? custName : site ? site.name : null, cust ? 0.95 : 0.8),
      site: found(site?.name, site?.name, 0.95),
      equipment_serial: found(equip?.serial, equip?.serial, 0.97),
      equipment_description: found(equip && `${equip.make} ${equip.model}`, equip?.serial, 0.9),
      problem: found(problem?.[1].trim(), problem?.[0], 0.9),
      work_performed: found(work?.[1].trim(), work?.[0], 0.9),
      hours: found(hours?.[1], hours?.[0], 0.95),
      parts,
    };
  }

  verify(ex, text, hasPhotos) {
    const out = { customer_id: null, site_id: null, equipment_id: null, hours: null, notes: {} };
    const cap = (name, ceiling, why) => { if (ex[name].confidence > ceiling) ex[name].confidence = ceiling; out.notes[name] = why; };
    const inSource = ev => ev ? (ev.trim().toLowerCase() === 'photo' ? hasPhotos : norm(text).includes(norm(ev))) : false;
    for (const n of ['problem', 'work_performed', 'hours', 'customer', 'site'])
      if (ex[n].value && !inSource(ex[n].evidence)) cap(n, 0.5, 'the quoted evidence is not in the original notes');
    if (ex.equipment_serial.value && !inSource(ex.equipment_serial.evidence)) cap('equipment_serial', 0.5, 'the serial is not in the notes or a photo');
    const cust = ex.customer.value && this.s.customers.find(c => c.name.toLowerCase() === ex.customer.value.toLowerCase());
    if (ex.customer.value && !cust) cap('customer', 0.4, 'no customer record with that name');
    out.customer_id = cust?.id ?? null;
    const site = ex.site.value && this.s.sites.find(s => s.name.toLowerCase() === ex.site.value.toLowerCase() && (!cust || s.customer_id === cust.id));
    if (ex.site.value && !site) cap('site', 0.4, 'no site with that name for this customer');
    out.site_id = site?.id ?? null;
    const serial = ex.equipment_serial.value;
    const equip = serial && this.s.equipment.find(e => e.serial && norm(e.serial) === norm(serial));
    if (serial && !equip) cap('equipment_serial', 0.4, 'serial does not match any equipment on file');
    else if (equip && site && equip.site_id !== site.id) cap('equipment_serial', 0.5, 'that serial is on file at a different site');
    out.equipment_id = equip?.id ?? null;
    let hours = ex.hours.value ? Number(ex.hours.value) : null;
    if (ex.hours.value && (Number.isNaN(hours) || !(hours > 0 && hours <= 24))) { cap('hours', 0, 'hours is not a number between 0 and 24'); hours = null; }
    out.hours = hours;
    for (const n of REQUIRED) if (!ex[n].value) { ex[n].confidence = 0; if (!(n in out.notes)) out.notes[n] = 'missing'; }
    return out;
  }

  process(actor, sub) {
    const limit = this.setting('confidence_threshold');
    const ex = this.extract(sub.text);
    const v = this.verify(ex, sub.text, (sub.photos || 0) > 0);
    const scores = REQUIRED.map(n => ex[n].confidence).concat(ex.parts.map(p => p.confidence));
    const minConf = Math.min(...scores);
    const low = REQUIRED.filter(n => ex[n].confidence < limit).concat(ex.parts.filter(p => p.confidence < limit).map(p => `part: ${p.description}`));
    const status = low.length ? 'needs_review' : 'auto_saved';
    const ai = { user: actor.user, kind: 'ai' };
    const wo = this.insert('work_orders', { job_id: sub.job_id ?? null, technician_id: sub.technician_id ?? null, source: sub.source || 'tech_app',
      raw_text: sub.text, customer_id: v.customer_id, site_id: v.site_id, equipment_id: v.equipment_id, problem: ex.problem.value,
      work_performed: ex.work_performed.value, extraction: { fields: ex, verification_notes: v.notes, threshold: limit },
      min_confidence: Math.round(minConf * 1000) / 1000, status, created_by_ai: true, created_at: iso(Date.now()) }, ai);
    if (v.hours && sub.technician_id)
      this.insert('time_entries', { work_order_id: wo.id, technician_id: sub.technician_id, work_date: sub.work_date || iso(Date.now()).slice(0, 10), hours: v.hours }, ai);
    for (const p of ex.parts) {
      const cost = PART_COSTS[(p.part_number || '').toLowerCase()] ?? PART_COSTS[p.description.toLowerCase()] ?? 0;
      this.insert('parts_used', { work_order_id: wo.id, part_number: p.part_number, description: p.description, qty: p.qty, unit_cost_cents: cost }, ai);
    }
    for (let i = 0; i < (sub.photos || 0); i++) this.insert('photos', { work_order_id: wo.id, caption: null }, ai);
    if (status === 'needs_review') {
      const reason = Object.entries(v.notes).map(([k, why]) => `${LABELS[k] || k} ${why}`).join('; ') || 'confidence below threshold';
      this.insert('review_items', { work_order_id: wo.id, estimate_id: null, reason, low_fields: low, status: 'open', created_at: iso(Date.now()) }, ai);
    }
    return { work_order_id: wo.id, status, min_confidence: minConf, low_fields: low, notes: v.notes };
  }

  submitWorkOrder(actor, { text, job_id, work_date, photos }) {
    if (!text || text.length < 3) throw new HttpError(422, 'text is required');
    return this.process(actor, { text, job_id: job_id ? Number(job_id) : null, technician_id: actor.user.technician_id, work_date, photos });
  }

  intakeEmail(actor, msg) {
    const text = `From: ${msg.sender}\nSubject: ${msg.subject || ''}\n\n${msg.body}`;
    const r = this.process(actor, { text, source: 'email' });
    if (r.status === 'auto_saved') {
      this.s.work_orders.find(w => w.id === r.work_order_id).status = 'needs_review';
      this.insert('review_items', { work_order_id: r.work_order_id, estimate_id: null, reason: 'Customer email: confirm before scheduling', low_fields: [], status: 'open', created_at: iso(Date.now()) }, actor);
      r.status = 'needs_review';
    }
    return r;
  }

  // ------------------------------------------------------------- estimates
  lines(eid) { return this.s.estimate_lines.filter(l => l.estimate_id === eid).sort((a, b) => a.id - b.id); }
  total(lines) { return Math.round(lines.reduce((t, l) => t + Number(l.qty) * l.unit_price_cents, 0)); }

  draftEstimate(actor, woId) {
    const wo = this.s.work_orders.find(w => w.id === woId);
    if (!wo) throw new HttpError(404, 'not found');
    const rate = this.setting('labor_rate_cents'), markup = this.setting('parts_markup_pct') / 100;
    const est = this.insert('estimates', { work_order_id: woId, status: 'draft', qbo_estimate_id: null, created_at: iso(Date.now()) }, actor);
    const hours = this.s.time_entries.filter(t => t.work_order_id === woId).reduce((h, t) => h + Number(t.hours), 0);
    if (hours) this.insert('estimate_lines', { estimate_id: est.id, kind: 'labor', description: 'Field service labor', part_number: null, qty: hours, unit_price_cents: rate }, actor);
    for (const p of this.s.parts_used.filter(p => p.work_order_id === woId))
      this.insert('estimate_lines', { estimate_id: est.id, kind: 'part', description: p.description, part_number: p.part_number, qty: p.qty, unit_price_cents: Math.floor((p.unit_cost_cents || 0) * (1 + markup)) }, actor);
    return est.id;
  }

  replaceLines(actor, eid, lines) {
    const e = this.s.estimates.find(x => x.id === eid);
    if (!e) throw new HttpError(404, 'not found');
    if (['approved', 'sent_to_qbo'].includes(e.status)) throw new HttpError(409, 'estimate already approved');
    this.s.estimate_lines = this.s.estimate_lines.filter(l => l.estimate_id !== eid);
    this.log(actor, 'DELETE', 'estimate_lines', `estimate ${eid}`);
    for (const l of lines) this.insert('estimate_lines', { estimate_id: eid, kind: l.kind, description: l.description, part_number: l.part_number || null, qty: Number(l.qty), unit_price_cents: Math.round(l.unit_price_cents) }, actor);
    e.status = 'draft'; this.log(actor, 'UPDATE', 'estimates', eid);
  }

  runCheck(actor, eid) {
    const e = this.s.estimates.find(x => x.id === eid);
    if (!e) throw new HttpError(404, `estimate ${eid} not found`);
    const lines = this.lines(eid), wo = this.s.work_orders.find(w => w.id === e.work_order_id);
    const time = this.s.time_entries.filter(t => t.work_order_id === wo.id), parts = this.s.parts_used.filter(p => p.work_order_id === wo.id);
    const key = (d, pn) => String(pn || d || '').trim().toLowerCase();
    const rate = this.setting('labor_rate_cents'), tol = this.setting('hours_tolerance') || 0.25;
    const logged = time.reduce((h, t) => h + Number(t.hours), 0), billed = lines.filter(l => l.kind === 'labor').reduce((h, l) => h + Number(l.qty), 0);
    const wrongRate = lines.filter(l => l.kind === 'labor' && l.unit_price_cents !== rate);
    const billedParts = {}; for (const l of lines) if (l.kind === 'part') billedParts[key(l.description, l.part_number)] = Number(l.qty);
    const missing = parts.filter(p => (billedParts[key(p.description, p.part_number)] || 0) < Number(p.qty)).map(p => p.description);
    const used = new Set(parts.map(p => key(p.description, p.part_number)));
    const extra = lines.filter(l => l.kind === 'part' && !used.has(key(l.description, l.part_number))).map(l => l.description);
    const okLines = lines.length > 0 && lines.every(l => l.qty > 0 && l.unit_price_cents >= 0);
    const fmt = n => String(Number(n.toFixed(2)));
    const results = [
      { rule: 'work_order_cleared', ok: ['auto_saved', 'approved'].includes(wo.status), detail: ['auto_saved', 'approved'].includes(wo.status) ? 'work order is cleared' : `work order is still '${wo.status}'` },
      { rule: 'customer_and_site_set', ok: wo.customer_id != null && wo.site_id != null, detail: wo.customer_id != null && wo.site_id != null ? 'customer and site set' : 'customer or site missing' },
      { rule: 'lines_present_and_positive', ok: okLines, detail: okLines ? 'lines look valid' : 'empty or negative lines' },
      { rule: 'labor_hours_match_time', ok: Math.abs(billed - logged) <= tol && logged > 0, detail: `billed ${fmt(billed)} h, logged ${fmt(logged)} h` },
      { rule: 'labor_rate_matches_rate_card', ok: !wrongRate.length, detail: wrongRate.length ? `${wrongRate.length} labor line(s) not at $${(rate / 100).toFixed(2)}/h` : 'labor billed at the rate card' },
      { rule: 'every_used_part_billed', ok: !missing.length, detail: missing.length ? 'not billed: ' + missing.join(', ') : 'every part used is billed' },
      { rule: 'no_part_billed_that_was_not_used', ok: !extra.length, detail: extra.length ? 'billed but not logged as used: ' + extra.join(', ') : 'no extra parts' },
    ];
    const passed = results.every(r => r.ok);
    const run = this.insert('check_runs', { estimate_id: eid, passed, run_at: iso(Date.now()), created_at: iso(Date.now()) }, { user: actor.user, kind: 'system' });
    for (const r of results) this.insert('check_results', { check_run_id: run.id, ...r }, null);
    if (['draft', 'checked', 'flagged'].includes(e.status)) e.status = passed ? 'checked' : 'flagged';
    if (!passed) this.insert('review_items', { work_order_id: null, estimate_id: eid, reason: 'Estimate check found mismatches', low_fields: results.filter(r => !r.ok).map(r => r.rule), status: 'open', created_at: iso(Date.now()) }, { user: actor.user, kind: 'system' });
    return { passed, results };
  }

  approveEstimate(actor, eid, override) {
    const { passed, results } = this.runCheck(actor, eid);
    if (!passed && !override) throw new HttpError(409, { message: 'estimate check failed', failed: results.filter(r => !r.ok).map(r => r.detail) });
    const e = this.s.estimates.find(x => x.id === eid);
    if (e.status === 'sent_to_qbo') throw new HttpError(409, 'already sent to QuickBooks');
    const wo = this.s.work_orders.find(w => w.id === e.work_order_id);
    if (!wo.customer_id) throw new HttpError(409, 'work order has no customer');
    if (override) this.insert('review_items', { work_order_id: null, estimate_id: eid, reason: 'Approved over failed check: ' + override, low_fields: [], status: 'cleared', created_at: iso(Date.now()) }, actor);
    Object.assign(e, { status: 'sent_to_qbo', approved_by: actor.user.id, approved_at: iso(Date.now()), qbo_estimate_id: `DEMO-${eid}` });
    this.log(actor, 'UPDATE', 'estimates', eid);
    this.clearReview(actor, r => r.estimate_id === eid, 'cleared');
    return { ok: true, qbo_estimate_id: e.qbo_estimate_id };
  }

  clearReview(actor, match, status) {
    for (const r of this.s.review_items) if (r.status === 'open' && match(r)) { r.status = status; r.cleared_by = actor.user.id; r.cleared_at = iso(Date.now()); this.log(actor, 'UPDATE', 'review_items', r.id); }
  }

  metrics() {
    const wos = this.s.work_orders.filter(w => w.source !== 'mcp_draft'), th = this.setting('confidence_threshold');
    const auto = wos.filter(w => w.status === 'auto_saved' || (w.status === 'approved' && w.min_confidence >= th)).length;
    const checked = new Set(this.s.check_runs.map(r => r.estimate_id)), flagged = new Set(this.s.check_runs.filter(r => !r.passed).map(r => r.estimate_id));
    const pct = (a, b) => b ? Math.round(1000 * a / b) / 10 : null;
    const rules = {};
    for (const r of this.s.check_results) { rules[r.rule] ??= { rule: r.rule, catches: 0, runs: 0 }; rules[r.rule].runs++; if (!r.ok) rules[r.rule].catches++; }
    return {
      intake: { work_orders: wos.length, auto_saved: auto, waiting_review: wos.filter(w => w.status === 'needs_review').length, auto_saved_pct: pct(auto, wos.length) },
      checks: { estimates_checked: checked.size, estimates_flagged: flagged.size, mismatches_caught: this.s.check_results.filter(r => !r.ok).length, flagged_pct: pct(flagged.size, checked.size) },
      rules: Object.values(rules).sort((a, b) => b.catches - a.catches),
    };
  }

  // ------------------------------------------------------------- HTTP-style router
  handle(method, path, query, token, body) {
    const out = this.route(method, path, query, token, body);
    if (method !== 'GET') this.save();
    return out;
  }

  route(method, path, q, token, body) {
    const actor = this.actor(token);
    if (!actor) throw new HttpError(401, 'sign in required');
    const u = actor.user, isOffice = ['office', 'owner'].includes(u.role);
    const office = () => { if (!isOffice) throw new HttpError(403, 'office or owner only'); };
    const tech = () => { if (u.role !== 'tech') throw new HttpError(403, 'technicians only'); };
    const s = this.s, name = (t, id) => s[t].find(x => x.id === id)?.name ?? null;
    const isToday = t => t && localDay(t) === localDay(Date.now());
    let m;

    if (method === 'GET' && path === '/api/me') return { id: u.id, name: u.name, role: u.role, technician_id: u.technician_id, is_office: isOffice };

    if (method === 'GET' && path === '/api/my/jobs') {
      tech();
      return s.jobs.filter(j => j.technician_id === u.technician_id && isToday(j.scheduled_start) && j.status !== 'cancelled')
        .sort((a, b) => a.scheduled_start.localeCompare(b.scheduled_start)).map(j => {
          const site = s.sites.find(x => x.id === j.site_id);
          return { id: j.id, summary: j.summary, status: j.status, scheduled_start: j.scheduled_start, scheduled_end: j.scheduled_end,
            site: site?.name ?? null, address: site?.address ?? null, access_notes: site?.access_notes ?? null, customer: site ? name('customers', site.customer_id) : null };
        });
    }
    if (method === 'GET' && path === '/api/my/notifications') {
      tech();
      return s.notifications.filter(n => n.technician_id === u.technician_id && !n.read_at).sort((a, b) => b.id - a.id);
    }
    if (method === 'POST' && (m = path.match(/^\/api\/my\/notifications\/(\d+)\/read$/))) {
      tech();
      const n = s.notifications.find(x => x.id === +m[1] && x.technician_id === u.technician_id);
      if (n) { n.read_at = iso(Date.now()); this.log(actor, 'UPDATE', 'notifications', n.id); }
      return { ok: true };
    }
    if (method === 'POST' && path === '/api/work-orders') { tech(); return this.submitWorkOrder(actor, body); }

    if (method === 'GET' && path === '/api/review-queue') {
      office();
      return s.review_items.filter(r => r.status === 'open').map(r => {
        const w = s.work_orders.find(x => x.id === r.work_order_id);
        return { ...r, source: w?.source ?? null, problem: w?.problem ?? null, min_confidence: w?.min_confidence ?? null, raw_text: w?.raw_text ?? null,
          technician: w ? name('technicians', w.technician_id) : null, customer: w ? name('customers', w.customer_id) : null };
      });
    }
    if (method === 'GET' && path === '/api/work-orders') {
      office();
      return s.work_orders.slice().sort((a, b) => b.id - a.id).map(w => ({ id: w.id, status: w.status, source: w.source, problem: w.problem,
        min_confidence: w.min_confidence, created_at: w.created_at, created_by_ai: w.created_by_ai, customer: name('customers', w.customer_id),
        site: name('sites', w.site_id), technician: name('technicians', w.technician_id),
        estimate_id: s.estimates.filter(e => e.work_order_id === w.id).map(e => e.id).sort((a, b) => b - a)[0] ?? null }));
    }
    if (method === 'GET' && (m = path.match(/^\/api\/work-orders\/(\d+)$/))) {
      const w = s.work_orders.find(x => x.id === +m[1]);
      if (!w || (!isOffice && w.technician_id !== u.technician_id)) throw new HttpError(404, 'not found');
      return { ...w, time_entries: s.time_entries.filter(t => t.work_order_id === w.id), parts: s.parts_used.filter(p => p.work_order_id === w.id),
        photos: s.photos.filter(p => p.work_order_id === w.id).map(p => ({ id: p.id, caption: p.caption })) };
    }
    if (method === 'POST' && (m = path.match(/^\/api\/work-orders\/(\d+)\/approve$/))) {
      if (!isOffice) { this.log({ user: u, kind: 'person' }, 'DENIED APPROVE', 'work_orders', m[1]); this.save(); throw new HttpError(403, `${u.role} cannot approve`); }
      const w = s.work_orders.find(x => x.id === +m[1]);
      if (!w) throw new HttpError(404, 'not found');
      const fix = body || {};
      for (const k of ['customer_id', 'site_id', 'equipment_id', 'problem', 'work_performed']) if (fix[k] != null) w[k] = fix[k];
      if (fix.hours != null) {
        s.time_entries = s.time_entries.filter(t => t.work_order_id !== w.id);
        if (w.technician_id) this.insert('time_entries', { work_order_id: w.id, technician_id: w.technician_id, work_date: iso(Date.now()).slice(0, 10), hours: Number(fix.hours) }, actor);
      }
      w.status = 'approved'; this.log(actor, 'UPDATE', 'work_orders', w.id);
      this.clearReview(actor, r => r.work_order_id === w.id, 'cleared');
      return { ok: true, status: 'approved' };
    }
    if (method === 'POST' && (m = path.match(/^\/api\/work-orders\/(\d+)\/reject$/))) {
      office();
      const w = s.work_orders.find(x => x.id === +m[1]);
      if (w) { w.status = 'rejected'; this.log(actor, 'UPDATE', 'work_orders', w.id); }
      this.clearReview(actor, r => r.work_order_id === +m[1], 'rejected');
      return { ok: true };
    }
    if (method === 'POST' && (m = path.match(/^\/api\/work-orders\/(\d+)\/estimate$/))) { office(); return { estimate_id: this.draftEstimate(actor, +m[1]) }; }

    if (method === 'GET' && path === '/api/estimates') {
      office();
      return s.estimates.slice().sort((a, b) => b.id - a.id).map(e => {
        const w = s.work_orders.find(x => x.id === e.work_order_id);
        return { ...e, customer: name('customers', w?.customer_id), problem: w?.problem ?? null, total_cents: this.total(this.lines(e.id)) };
      });
    }
    if (method === 'GET' && (m = path.match(/^\/api\/estimates\/(\d+)$/))) {
      const e = s.estimates.find(x => x.id === +m[1]);
      if (!e) throw new HttpError(404, 'not found');
      const lines = this.lines(e.id), run = s.check_runs.filter(r => r.estimate_id === e.id).sort((a, b) => b.id - a.id)[0];
      return { ...e, lines, total_cents: this.total(lines),
        last_check: run ? { ...run, results: s.check_results.filter(r => r.check_run_id === run.id).map(({ rule, ok, detail }) => ({ rule, ok, detail })) } : null };
    }
    if (method === 'PUT' && (m = path.match(/^\/api\/estimates\/(\d+)\/lines$/))) { office(); this.replaceLines(actor, +m[1], body || []); return { ok: true }; }
    if (method === 'POST' && (m = path.match(/^\/api\/estimates\/(\d+)\/check$/))) { office(); return this.runCheck(actor, +m[1]); }
    if (method === 'POST' && (m = path.match(/^\/api\/estimates\/(\d+)\/approve$/))) {
      if (!isOffice) { this.log(actor, 'DENIED APPROVE', 'estimates', m[1]); this.save(); throw new HttpError(403, `${u.role} cannot approve`); }
      return this.approveEstimate(actor, +m[1], q.get('override_reason'));
    }

    if (method === 'GET' && path === '/api/audit') {
      office();
      const limit = Math.min(Number(q.get('limit') || 100), 1000);
      return s.audit.slice().sort((a, b) => b.id - a.id).slice(0, limit).map(a => ({ ...a, actor: a.actor_user ? s.users.find(x => x.id === a.actor_user)?.name : null }));
    }
    if (method === 'GET' && path === '/api/metrics') { office(); return this.metrics(); }
    if (method === 'GET' && path === '/api/reference') {
      office();
      const byName = (a, b) => a.name.localeCompare(b.name);
      return { customers: s.customers.map(({ id, name }) => ({ id, name })).sort(byName),
        sites: s.sites.map(({ id, customer_id, name }) => ({ id, customer_id, name })).sort(byName),
        equipment: s.equipment, technicians: s.technicians.filter(t => t.active).map(({ id, name }) => ({ id, name })).sort(byName), settings: s.settings };
    }
    if (method === 'GET' && path === '/api/jobs') {
      office();
      return s.jobs.filter(j => isToday(j.scheduled_start)).sort((a, b) => a.scheduled_start.localeCompare(b.scheduled_start))
        .map(j => ({ ...j, technician: name('technicians', j.technician_id), site: name('sites', j.site_id) }));
    }
    if (method === 'POST' && path === '/api/intake/email') { office(); return this.intakeEmail(actor, body); }
    if (method === 'POST' && path === '/api/outlook/demo-event') { office(); return this.bookFromEvent(body, { user: u, kind: 'system' }); }
    throw new HttpError(404, 'not found');
  }
}

if (typeof module !== 'undefined') module.exports = { Backend, HttpError };
else Object.assign(globalThis, { Backend, HttpError });
