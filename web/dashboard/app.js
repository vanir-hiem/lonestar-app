import { api, esc, money, when, toast } from '/shared/api.js';

const $ = s => document.querySelector(s);
const main = $('#main');
let ref = null;           // customers, sites, equipment, technicians, settings
let view = 'review';

const FIELD_NAMES = { customer: 'Customer', site: 'Site', equipment_serial: 'Serial', equipment_description: 'Equipment',
  problem: 'Problem', work_performed: 'Work done', hours: 'Hours' };

function confBar(c) {
  const pct = Math.round((c ?? 0) * 100);
  const color = pct >= 85 ? 'var(--ok)' : pct >= 60 ? '#C98A00' : 'var(--bad)';
  return `<span class="conf" aria-hidden="true"><i style="width:${pct}%;background:${color}"></i></span> <span class="small">${pct}%</span>`;
}
const statusPill = s => `<span class="pill ${({ auto_saved: 'ok', approved: 'ok', sent_to_qbo: 'ok', checked: 'ok', needs_review: 'warn', draft: 'warn', flagged: 'bad', rejected: 'bad' })[s] || ''}">${esc(s.replaceAll('_', ' '))}</span>`;

async function boot() {
  if (!api.token) return showSignin();
  try {
    const me = await api.get('/api/me');
    if (!['office', 'owner'].includes(me.role)) { api.setToken(''); return showSignin(); }
    $('#who').textContent = `Signed in: ${me.name}`;
    ref = await api.get('/api/reference');
    $('#signin').hidden = true; $('#app').hidden = false;
    show(view);
  } catch { api.setToken(''); showSignin(); }
}
function showSignin() { $('#app').hidden = true; $('#signin').hidden = false; }
$('#signinBtn').onclick = () => { api.setToken($('#demoUser').value); boot(); };
$('#signout').onclick = () => { api.setToken(''); showSignin(); };
document.querySelectorAll('nav [data-view]').forEach(b => b.onclick = () => show(b.dataset.view));

async function show(v) {
  view = v;
  document.querySelectorAll('nav [data-view]').forEach(b => b.classList.toggle('on', b.dataset.view === v));
  const q = await api.get('/api/review-queue');
  $('#reviewCount').hidden = !q.length; $('#reviewCount').textContent = q.length;
  try { await VIEWS[v](q); } catch (e) { main.innerHTML = `<div class="card">Could not load: ${esc(e.message)}</div>`; }
}

const VIEWS = {
  async today() {
    const [jobs, m] = await Promise.all([api.get('/api/jobs'), api.get('/api/metrics')]);
    main.innerHTML = `<h1>Today</h1>
      <div class="card"><h3>Jobs booked from Outlook</h3>
      ${jobs.length ? `<table><tr><th>Time</th><th>Job</th><th>Tech</th><th>Site</th><th>Status</th></tr>
        ${jobs.map(j => `<tr><td>${when(j.scheduled_start)}</td><td>${esc(j.summary)}</td><td>${esc(j.technician || '⚠ no tech matched')}</td>
        <td>${esc(j.site || '⚠ no site matched')}</td><td>${statusPill(j.status)}</td></tr>`).join('')}</table>`
        : '<p class="muted">No jobs today. Book them in Outlook as usual; they show up here.</p>'}</div>
      <div class="row">
        <div class="card"><div class="muted small">Work orders auto-saved</div><div class="kpi">${m.intake.auto_saved_pct ?? 0}%</div><div class="small muted">${m.intake.auto_saved} of ${m.intake.work_orders}</div></div>
        <div class="card"><div class="muted small">Waiting on you</div><div class="kpi">${m.intake.waiting_review}</div></div>
        <div class="card"><div class="muted small">Estimate mistakes caught</div><div class="kpi">${m.checks.mismatches_caught}</div></div>
      </div>`;
  },

  async review(q) {
    main.innerHTML = `<h1>Review queue</h1><p class="muted">Nothing here goes to QuickBooks, a tech or a customer until you approve it.</p>
      ${q.length ? '' : '<div class="card">All clear. Nothing is waiting on you.</div>'}<div id="items" class="stack"></div>`;
    for (const item of q) {
      const div = document.createElement('div'); div.className = 'card stack';
      $('#items').append(div);
      if (item.work_order_id) await renderWorkOrderReview(div, item);
      else div.innerHTML = `<div class="row"><h3>Estimate #${item.estimate_id}</h3>${statusPill('flagged')}</div>
        <div>${esc(item.reason)}: ${item.low_fields.map(f => esc(f.replaceAll('_', ' '))).join(', ')}</div>
        <div><button class="primary" data-open-est="${item.estimate_id}">Open estimate</button></div>`;
    }
    main.querySelectorAll('[data-open-est]').forEach(b => b.onclick = () => openEstimate(+b.dataset.openEst));
  },

  async orders() {
    const rows = await api.get('/api/work-orders');
    main.innerHTML = `<h1>Work orders</h1><div class="card"><table><tr><th>#</th><th>Customer / site</th><th>Problem</th><th>Tech</th><th>Source</th><th>Status</th><th></th></tr>
      ${rows.map(w => `<tr><td>${w.id}</td><td>${esc(w.customer || '?')}<div class="small muted">${esc(w.site || '')}</div></td><td>${esc(w.problem || '')}</td>
      <td>${esc(w.technician || '')}</td><td class="small">${esc(w.source)}${w.created_by_ai ? ' · AI' : ''}</td><td>${statusPill(w.status)}</td>
      <td>${w.estimate_id ? `<button data-est="${w.estimate_id}">Estimate #${w.estimate_id}</button>`
        : ['auto_saved', 'approved'].includes(w.status) ? `<button class="primary" data-mk="${w.id}">Make estimate</button>` : ''}</td></tr>`).join('')}</table></div>`;
    main.querySelectorAll('[data-mk]').forEach(b => b.onclick = async () => {
      const { estimate_id } = await api.post(`/api/work-orders/${b.dataset.mk}/estimate`); openEstimate(estimate_id);
    });
    main.querySelectorAll('[data-est]').forEach(b => b.onclick = () => openEstimate(+b.dataset.est));
  },

  async estimates() {
    const rows = await api.get('/api/estimates');
    main.innerHTML = `<h1>Estimates</h1><div class="card"><table><tr><th>#</th><th>Customer</th><th>Work</th><th>Total</th><th>Status</th><th></th></tr>
      ${rows.map(e => `<tr><td>${e.id}</td><td>${esc(e.customer || '?')}</td><td>${esc(e.problem || '')}</td><td>${money(e.total_cents)}</td>
      <td>${statusPill(e.status)}</td><td><button data-est="${e.id}">Open</button></td></tr>`).join('')}</table></div>`;
    main.querySelectorAll('[data-est]').forEach(b => b.onclick = () => openEstimate(+b.dataset.est));
  },

  async numbers() {
    const m = await api.get('/api/metrics');
    main.innerHTML = `<h1>Numbers</h1><p class="muted">Compare with the baseline week (Dec 16 to 22) in the requirements doc.</p>
      <div class="grid2"><div class="card stack"><h3>Intake</h3>
        <div>Work orders: <b>${m.intake.work_orders}</b></div><div>Auto-saved: <b>${m.intake.auto_saved}</b> (${m.intake.auto_saved_pct ?? 0}%)</div>
        <div>Waiting on review: <b>${m.intake.waiting_review}</b></div></div>
      <div class="card stack"><h3>Estimate check</h3>
        <div>Estimates checked: <b>${m.checks.estimates_checked}</b></div><div>Flagged: <b>${m.checks.estimates_flagged}</b> (${m.checks.flagged_pct ?? 0}%)</div>
        <div>Mistakes caught: <b>${m.checks.mismatches_caught}</b></div></div></div>
      <div class="card"><h3>Catches by checklist rule</h3><table><tr><th>Rule</th><th>Catches</th><th>Runs</th></tr>
      ${m.rules.map(r => `<tr><td>${esc(r.rule.replaceAll('_', ' '))}</td><td>${r.catches}</td><td>${r.runs}</td></tr>`).join('')}</table></div>`;
  },

  async audit() {
    const rows = await api.get('/api/audit?limit=200');
    main.innerHTML = `<h1>Audit log</h1><p class="muted">Every change, who made it, and whether a person, the AI or the system acted. It cannot be edited.</p>
      <div class="card"><table><tr><th>When</th><th>Who</th><th>Kind</th><th>Action</th><th>Record</th></tr>
      ${rows.map(a => `<tr><td class="small">${when(a.at)}</td><td>${esc(a.actor || '-')}</td><td>${statusPill(a.actor_kind === 'ai' ? 'AI' : a.actor_kind)}</td>
      <td>${esc(a.action)}</td><td class="small">${esc(a.table_name)} #${esc(a.record_id || '')}</td></tr>`).join('')}</table></div>`;
  },
};

async function renderWorkOrderReview(div, item) {
  const wo = await api.get(`/api/work-orders/${item.work_order_id}`);
  const f = wo.extraction?.fields || {};
  const low = new Set(item.low_fields);
  const sel = (name, list, cur, label) => `<select data-fix="${name}"><option value="">(${label})</option>${list.map(o =>
    `<option value="${o.id}" ${o.id === cur ? 'selected' : ''}>${esc(o.name || `${o.serial} · ${o.unit_number || ''} ${o.make || ''}`)}</option>`).join('')}</select>`;
  div.innerHTML = `
    <div class="row" style="justify-content:space-between"><h3>Work order #${wo.id}</h3>
      <span class="small muted">${[wo.source.replaceAll('_', ' '), item.technician, when(wo.created_at)].filter(Boolean).map(esc).join(' · ')}</span></div>
    <div class="small" style="color:var(--warn)"><b>Why it's here:</b> ${esc(item.reason)}</div>
    <div class="grid2">
      <div class="stack"><div class="small muted">What the tech or customer wrote</div><pre class="src">${esc(wo.raw_text)}</pre>
        ${wo.photos.length ? `<div class="small muted">${wo.photos.length} photo(s) attached</div>` : ''}</div>
      <div><div class="small muted">What the app read (fix anything highlighted)</div>
        ${Object.entries(FIELD_NAMES).map(([k, label]) => `<div class="field ${low.has(k) ? 'low' : ''}"><b class="small">${label}</b>
          <div>${k === 'customer' ? sel('customer_id', ref.customers, wo.customer_id, 'pick customer')
            : k === 'site' ? sel('site_id', ref.sites, wo.site_id, 'pick site')
            : k === 'equipment_serial' ? sel('equipment_id', ref.equipment, wo.equipment_id, 'pick machine')
            : k === 'problem' || k === 'work_performed' ? `<input data-fix="${k}" value="${esc(f[k]?.value || '')}">`
            : k === 'hours' ? `<input data-fix="hours" type="number" step="0.25" min="0" max="24" value="${esc(f.hours?.value || '')}">`
            : esc(f[k]?.value || '')}</div><div>${confBar(f[k]?.confidence)}</div></div>`).join('')}
        ${wo.parts.length ? `<div class="small" style="margin-top:8px"><b>Parts:</b> ${wo.parts.map(p => `${esc(p.qty)} × ${esc(p.description)}${p.part_number ? ` (${esc(p.part_number)})` : ''}`).join(', ')}</div>` : ''}
      </div></div>
    <div class="row"><button class="primary" data-act="approve">Approve work order</button><button class="danger" data-act="reject">Reject</button></div>`;
  div.querySelector('[data-act=approve]').onclick = async () => {
    const fix = {};
    div.querySelectorAll('[data-fix]').forEach(el => {
      if (el.value === '') return;
      fix[el.dataset.fix] = ['customer_id', 'site_id', 'equipment_id'].includes(el.dataset.fix) ? +el.value
        : el.dataset.fix === 'hours' ? +el.value : el.value;
    });
    await api.post(`/api/work-orders/${wo.id}/approve`, fix); toast(`Work order #${wo.id} approved`); show('review');
  };
  div.querySelector('[data-act=reject]').onclick = async () => {
    await api.post(`/api/work-orders/${wo.id}/reject`); toast(`Work order #${wo.id} rejected`); show('review');
  };
}

async function openEstimate(id) {
  const e = await api.get(`/api/estimates/${id}`);
  const locked = ['approved', 'sent_to_qbo'].includes(e.status);
  const lineRow = l => `<tr><td><select data-k="kind" ${locked ? 'disabled' : ''}>${['labor', 'part', 'fee'].map(k => `<option ${k === l.kind ? 'selected' : ''}>${k}</option>`).join('')}</select></td>
    <td><input data-k="description" value="${esc(l.description)}" ${locked ? 'disabled' : ''}></td><td><input data-k="part_number" value="${esc(l.part_number || '')}" ${locked ? 'disabled' : ''}></td>
    <td><input data-k="qty" type="number" step="0.25" value="${l.qty}" ${locked ? 'disabled' : ''}></td>
    <td><input data-k="unit_price" type="number" step="0.01" value="${(l.unit_price_cents / 100).toFixed(2)}" ${locked ? 'disabled' : ''}></td></tr>`;
  main.innerHTML = `<div class="row" style="justify-content:space-between"><h1>Estimate #${e.id}</h1>${statusPill(e.status)}</div>
    <div class="card stack"><table id="lines"><tr><th>Kind</th><th>Description</th><th>Part #</th><th>Qty</th><th>Unit price $</th></tr>${e.lines.map(lineRow).join('')}</table>
      <div class="row" style="justify-content:space-between">${locked ? '' : '<button id="addLine">Add line</button>'}<b>Total ${money(e.total_cents)}</b></div></div>
    <div class="card stack"><h3>Estimate check</h3><div id="check">${e.last_check ? renderCheck(e.last_check) : '<span class="muted">Not run yet.</span>'}</div></div>
    ${locked ? `<div class="card">Sent to QuickBooks as estimate <b>${esc(e.qbo_estimate_id || '')}</b>. Convert it to an invoice in QuickBooks as usual.</div>`
      : `<div class="row"><button id="save">Save lines</button><button id="run">Run check</button><button class="primary" id="approve">Approve and send to QuickBooks</button></div>`}`;
  if (locked) return;
  const collect = () => [...main.querySelectorAll('#lines tr')].slice(1).map(tr => {
    const v = k => tr.querySelector(`[data-k=${k}]`).value;
    return { kind: v('kind'), description: v('description'), part_number: v('part_number') || null, qty: +v('qty'), unit_price_cents: Math.round(+v('unit_price') * 100) };
  }).filter(l => l.description && l.qty > 0);
  $('#addLine').onclick = () => main.querySelector('#lines').insertAdjacentHTML('beforeend', lineRow({ kind: 'part', description: '', qty: 1, unit_price_cents: 0 }));
  $('#save').onclick = async () => { await api.put(`/api/estimates/${id}/lines`, collect()); toast('Saved'); openEstimate(id); };
  $('#run').onclick = async () => { await api.put(`/api/estimates/${id}/lines`, collect()); await api.post(`/api/estimates/${id}/check`); openEstimate(id); };
  $('#approve').onclick = async () => {
    await api.put(`/api/estimates/${id}/lines`, collect());
    try { const r = await api.post(`/api/estimates/${id}/approve`); toast(`Sent to QuickBooks: ${r.qbo_estimate_id}`); openEstimate(id); }
    catch (err) {
      if (err.status !== 409) throw err;
      const failed = err.data.detail.failed || [err.message];
      main.insertAdjacentHTML('beforeend', `<div class="card stack" id="override" style="border-color:var(--bad)">
        <b>The check found problems:</b><ul>${failed.map(f => `<li>${esc(f)}</li>`).join('')}</ul>
        <label>To send it anyway, write the reason. It is saved in the audit log.<textarea id="why" rows="2"></textarea></label>
        <div class="row"><button class="danger" id="sendAnyway">Send anyway</button><button id="cancelOverride">Go back and fix</button></div></div>`);
      $('#cancelOverride').onclick = () => $('#override').remove();
      $('#sendAnyway').onclick = async () => {
        const why = $('#why').value.trim();
        if (!why) return toast('Write a reason first');
        const r = await api.post(`/api/estimates/${id}/approve?override_reason=${encodeURIComponent(why)}`);
        toast(`Sent: ${r.qbo_estimate_id}`); openEstimate(id);
      };
    }
  };
}

function renderCheck(run) {
  return `<div class="small muted">${when(run.run_at)} · ${run.passed ? 'passed' : 'found problems'}</div>
    <table>${run.results.map(r => `<tr><td>${r.ok ? '<span class="pill ok">OK</span>' : '<span class="pill bad">Check</span>'}</td>
    <td>${esc(r.rule.replaceAll('_', ' '))}</td><td class="small">${esc(r.detail)}</td></tr>`).join('')}</table>`;
}

boot();
