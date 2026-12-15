import { api, esc, when, toast } from '/shared/api.js';

const main = document.getElementById('main');
const TECHS = [['demo-tech-alex', 'Alex'], ['demo-tech-jordan', 'Jordan'], ['demo-tech-sam', 'Sam'], ['demo-tech-riley', 'Riley']];

// ---------- offline outbox (IndexedDB keeps photos as Blobs)
const db = new Promise((ok, fail) => {
  const r = indexedDB.open('lonestar-outbox', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('outbox', { autoIncrement: true });
  r.onsuccess = () => ok(r.result); r.onerror = () => fail(r.error);
});
async function store(mode) { return (await db).transaction('outbox', mode).objectStore('outbox'); }
async function queue(item) { const s = await store('readwrite'); s.add(item); }
async function pending() {
  const s = await store('readonly');
  return new Promise(ok => { const out = []; s.openCursor().onsuccess = e => { const c = e.target.result; if (c) { out.push([c.key, c.value]); c.continue(); } else ok(out); }; });
}
async function drop(key) { (await store('readwrite')).delete(key); }

function toForm(item) {
  const fd = new FormData();
  fd.append('text', item.text);
  if (item.job_id) fd.append('job_id', item.job_id);
  fd.append('work_date', item.work_date);
  for (const f of item.photos) fd.append('photos', f, f.name || 'photo.jpg');
  return fd;
}
async function flush() {
  if (!navigator.onLine) return;
  for (const [key, item] of await pending()) {
    try { const r = await api.form('/api/work-orders', toForm(item)); await drop(key); toast(resultText(r)); }
    catch (e) { if (e.status) { await drop(key); toast(`Work order rejected: ${e.message}`); } else break; }
  }
}
const resultText = r => r.status === 'auto_saved' ? `Work order #${r.work_order_id} saved` : `Work order #${r.work_order_id} sent to the office to confirm`;
const setOffline = () => { document.getElementById('offline').hidden = navigator.onLine; };
addEventListener('online', () => { setOffline(); flush(); }); addEventListener('offline', setOffline);

// ---------- screens
async function boot() {
  setOffline();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/tech/sw.js').catch(() => {});
  if (!api.token) return signin();
  try {
    const me = await api.get('/api/me');
    if (me.role !== 'tech') throw new Error('not a tech');
    document.getElementById('who').textContent = me.name;
    localStorage.setItem('lonestar_me', JSON.stringify(me));
  } catch (e) {
    if (e.status) { api.setToken(''); return signin(); }
  }
  flush(); today();
}

function signin() {
  main.innerHTML = `<h1>Sign in</h1><label>Who are you? (demo)<select id="t">${TECHS.map(([t, n]) => `<option value="${t}">${n}</option>`).join('')}</select></label>
    <button class="primary big" id="go">Sign in</button>`;
  document.getElementById('go').onclick = () => { api.setToken(document.getElementById('t').value); boot(); };
}

async function today() {
  let jobs = [], notes = [];
  try {
    [jobs, notes] = await Promise.all([api.get('/api/my/jobs'), api.get('/api/my/notifications')]);
    localStorage.setItem('lonestar_jobs', JSON.stringify(jobs));
  } catch { jobs = JSON.parse(localStorage.getItem('lonestar_jobs') || '[]'); }
  const waiting = (await pending()).length;
  main.innerHTML = `
    ${notes.map(n => `<div class="banner" data-n="${n.id}">${esc(n.message)}</div>`).join('')}
    ${waiting ? `<div class="banner">${waiting} work order(s) waiting for signal</div>` : ''}
    <h1>Today</h1>
    ${jobs.length ? jobs.map(j => `<div class="card job"><div class="time">${when(j.scheduled_start)}</div>
      <div><b>${esc(j.customer || '')}</b> · ${esc(j.site || 'Site not set')}</div><div>${esc(j.summary)}</div>
      ${j.address ? `<a href="https://maps.google.com/?q=${encodeURIComponent(j.address)}">${esc(j.address)}</a>` : ''}
      ${j.access_notes ? `<div class="small muted">Site notes: ${esc(j.access_notes)}</div>` : ''}
      <button class="primary big" data-job="${j.id}">Finish job: write work order</button></div>`).join('')
      : '<div class="card">No jobs on your schedule today.</div>'}
    <button class="big" id="other">Work order for a job not listed</button>`;
  main.querySelectorAll('[data-n]').forEach(b => b.onclick = async () => { await api.post(`/api/my/notifications/${b.dataset.n}/read`); b.remove(); });
  main.querySelectorAll('[data-job]').forEach(b => b.onclick = () => form(jobs.find(j => j.id === +b.dataset.job)));
  document.getElementById('other').onclick = () => form(null);
}

function form(job) {
  main.innerHTML = `<h1>Work order</h1>
    ${job ? `<div class="muted">${esc(job.customer || '')} · ${esc(job.site || '')}<br>${esc(job.summary)}</div>` : ''}
    <label>What was wrong, what you did, parts used. Talk-to-text is fine.
      <textarea id="text" rows="8" placeholder="Problem: hydraulic leak at boom cylinder&#10;Fixed: replaced seal kit SK-4471&#10;Serial CAT0950MKJ1234">${job ? '' : ''}</textarea></label>
    <label>Hours on site<input id="hours" type="number" inputmode="decimal" step="0.25" min="0" max="24"></label>
    <label>Photos (nameplate, damage, finished work)<input id="photos" type="file" accept="image/*" capture="environment" multiple></label>
    <button class="primary big" id="send">Send work order</button><button class="big" id="back">Back</button>`;
  document.getElementById('back').onclick = today;
  document.getElementById('send').onclick = async () => {
    const text = document.getElementById('text').value.trim(), hours = document.getElementById('hours').value;
    if (text.length < 3) return toast('Write what you did first');
    const item = { text: hours ? `${text}\n${hours} hrs` : text, job_id: job?.id || null,
      work_date: new Date().toLocaleDateString('en-CA'), photos: [...document.getElementById('photos').files] };
    document.getElementById('send').disabled = true;
    if (!navigator.onLine) { await queue(item); toast('Saved on this phone. It sends when you have signal.'); return today(); }
    try { const r = await api.form('/api/work-orders', toForm(item)); toast(resultText(r)); today(); }
    catch (e) {
      if (!e.status) { await queue(item); toast('No connection. Saved on this phone.'); return today(); }
      toast(e.message); document.getElementById('send').disabled = false;
    }
  };
}

boot();
