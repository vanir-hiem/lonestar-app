// Desktop app for the office PC.
//
// Two modes:
//  - Live: set LONESTAR_URL to the Lonestar API and the window opens that dashboard, nothing else.
//  - Demo (default, and what the installer ships): everything runs on this PC with fictional
//    data. A built-in stand-in for the API (demo/backend.js) answers the dashboard and the tech
//    phone app, so nothing needs a server, a database or the internet.
const { app, BrowserWindow, shell, protocol, ipcMain, dialog, screen } = require('electron');
const path = require('path');
const fs = require('fs');

const LIVE_URL = process.env.LONESTAR_URL;

if (LIVE_URL) {
  const ORIGIN = new URL(LIVE_URL).origin;
  app.whenReady().then(() => {
    const win = new BrowserWindow({ width: 1360, height: 900, title: 'Lonestar office dashboard',
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
    win.removeMenu();
    // Links to other sites (maps, QuickBooks) open in the normal browser, never inside the app.
    win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
    win.webContents.on('will-navigate', (e, url) => { if (new URL(url).origin !== ORIGIN) { e.preventDefault(); shell.openExternal(url); } });
    win.loadURL(LIVE_URL);
  });
  app.on('window-all-closed', () => app.quit());
} else {
  runDemo();
}

function runDemo() {
  const { Backend, HttpError } = require('./demo/backend');
  const ORIGIN = 'app://lonestar';
  // Packaged builds carry a copy of ../web inside the app; in a checkout use the real folder.
  const WEB = [path.join(__dirname, 'web'), path.join(__dirname, '..', 'web')].find(p => fs.existsSync(path.join(p, 'dashboard')));
  const DEMO = path.join(__dirname, 'demo');
  const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml',
    '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.ico': 'image/x-icon' };

  protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);
  if (!app.requestSingleInstanceLock()) return app.quit();

  let backend, dash, phone, tour, booker, notes;
  const wins = () => [dash, phone, tour, booker, notes].filter(w => w && !w.isDestroyed());

  function json(status, data) { return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } }); }

  async function api(req, url) {
    const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/, '').trim();
    let body = null;
    if (!['GET', 'HEAD'].includes(req.method)) {
      const type = req.headers.get('content-type') || '';
      if (type.includes('multipart/form-data')) {
        const fd = await req.formData();
        body = { text: fd.get('text'), job_id: fd.get('job_id'), work_date: fd.get('work_date'), photos: fd.getAll('photos').length };
      } else {
        const t = await req.text();
        body = t ? JSON.parse(t) : null;
      }
    }
    try {
      const out = backend.handle(req.method, url.pathname, url.searchParams, token, body);
      if (req.method !== 'GET') refreshOthers(req);
      return json(200, out);
    } catch (e) {
      if (e instanceof HttpError) return json(e.status, { detail: e.detail });
      console.error(e);
      return json(500, { detail: 'Something went wrong in the demo: ' + e.message });
    }
  }

  // When the phone sends a work order, the office window updates by itself, and the other way round.
  let pending = null;
  function refreshOthers(req) {
    clearTimeout(pending);
    pending = setTimeout(() => {
      for (const w of [dash, phone]) if (w && !w.isDestroyed()) w.webContents.send('demo:changed');
    }, 300);
  }

  function serveFile(url) {
    let p = decodeURIComponent(url.pathname);
    const root = p.startsWith('/demo/') ? DEMO : WEB;
    if (p.startsWith('/demo/')) p = p.slice(5);
    if (p.endsWith('/')) p += 'index.html';
    const file = path.normalize(path.join(root, p));
    if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return new Response('not found', { status: 404 });
    return new Response(fs.readFileSync(file), { headers: { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' } });
  }

  function lockDown(win) {
    win.removeMenu();
    win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:|^mailto:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
    win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(ORIGIN)) { e.preventDefault(); if (/^https?:|^mailto:/.test(url)) shell.openExternal(url); } });
  }

  function make(opts, page) {
    const win = new BrowserWindow({ show: false, icon: path.join(__dirname, 'build', 'icon.png'), backgroundColor: '#EEEBE4', ...opts,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, preload: path.join(DEMO, 'preload.js') } });
    lockDown(win);
    win.once('ready-to-show', () => win.show());
    win.loadURL(ORIGIN + page);
    return win;
  }

  function layout() {
    const area = screen.getPrimaryDisplay().workArea;
    const phoneW = 410, gap = 8;
    const dashW = Math.max(900, Math.min(1280, area.width - phoneW - gap));
    const sideBySide = dashW + phoneW + gap <= area.width;
    return {
      dash: { x: area.x, y: area.y, width: sideBySide ? dashW : Math.min(1280, area.width), height: area.height },
      phone: { x: sideBySide ? area.x + dashW + gap : area.x + area.width - phoneW, y: area.y, width: phoneW, height: Math.min(860, area.height) },
    };
  }

  function openDash() {
    if (dash && !dash.isDestroyed()) return dash.focus();
    dash = make({ ...layout().dash, title: 'Lonestar office dashboard (demo)', minWidth: 760, minHeight: 560 }, '/dashboard/');
    dash.on('closed', () => { dash = null; app.quit(); });
  }
  function openPhone() {
    if (phone && !phone.isDestroyed()) { phone.show(); return phone.focus(); }
    phone = make({ ...layout().phone, title: 'Tech phone (demo)', minWidth: 340, minHeight: 500 }, '/tech/');
    phone.on('closed', () => { phone = null; });
  }
  function openSmall(kind) {
    const pages = { tour: ['/demo/tour.html', 'Welcome to the Lonestar app demo', 720, 640], book: ['/demo/book.html', 'New appointment (pretend Outlook)', 560, 700],
      notes: ['/demo/feedback.html', 'Your feedback', 620, 720] };
    const [page, title, width, height] = pages[kind];
    const cur = { tour, book: booker, notes }[kind];
    if (cur && !cur.isDestroyed()) return cur.focus();
    const w = make({ width, height, title, parent: dash || undefined, minimizable: false }, page);
    if (kind === 'tour') tour = w; else if (kind === 'book') booker = w; else notes = w;
  }

  async function setPhoneUser(token) {
    if (!phone || phone.isDestroyed()) openPhone();
    const wc = phone.webContents;
    const go = () => wc.executeJavaScript(`localStorage.setItem('lonestar_token', ${JSON.stringify(token)}); location.reload();`);
    if (wc.isLoading()) wc.once('did-finish-load', go); else await go();
  }

  // ---------------------------------------------------------------- feedback notes
  const feedbackFile = () => path.join(app.getPath('userData'), 'feedback.json');
  const desktopFile = () => path.join(app.getPath('desktop'), 'Lonestar app feedback.txt');
  const readNotes = () => { try { return JSON.parse(fs.readFileSync(feedbackFile(), 'utf8')); } catch { return []; } };
  function notesText(list) {
    return `Lonestar app demo: feedback\n${'='.repeat(32)}\n\n` + list.map(n =>
      `${new Date(n.at).toLocaleString('en-US')}  ·  ${n.area}${n.mood ? `  ·  ${n.mood}` : ''}\n${n.text}\n`).join('\n');
  }
  function writeNotes(list) {
    fs.writeFileSync(feedbackFile(), JSON.stringify(list, null, 1));
    try { fs.writeFileSync(desktopFile(), notesText(list)); } catch { /* Desktop not writable: notes still kept in the app */ }
  }

  ipcMain.handle('demo:open', (_e, what) => {
    if (what === 'phone') openPhone();
    else if (what === 'dashboard') openDash();
    else openSmall(what);
  });
  ipcMain.handle('demo:reference', () => {
    const s = backend.s;
    return { technicians: s.technicians.map(t => ({ name: t.name, email: t.email, token: s.users.find(u => u.technician_id === t.id)?.token })),
      sites: s.sites.map(x => ({ name: x.name, address: x.address, customer: s.customers.find(c => c.id === x.customer_id)?.name })) };
  });
  ipcMain.handle('demo:book', async (_e, event) => {
    const out = backend.bookFromEvent({ ...event, id: 'demo-' + Date.now() }, { user: backend.s.users.find(u => u.token === 'demo-office'), kind: 'system' });
    backend.save();
    if (event.techToken) await setPhoneUser(event.techToken);
    if (dash && !dash.isDestroyed()) dash.webContents.send('demo:changed');
    return out;
  });
  ipcMain.handle('demo:notes', () => ({ notes: readNotes(), file: desktopFile() }));
  ipcMain.handle('demo:add-note', (_e, note) => {
    const list = readNotes();
    list.push({ at: new Date().toISOString(), area: String(note.area || 'General').slice(0, 80), mood: String(note.mood || '').slice(0, 40), text: String(note.text || '').slice(0, 5000) });
    writeNotes(list);
    return { notes: list, file: desktopFile() };
  });
  ipcMain.handle('demo:delete-note', (_e, i) => { const list = readNotes(); list.splice(i, 1); writeNotes(list); return { notes: list, file: desktopFile() }; });
  ipcMain.handle('demo:show-notes-file', () => { const list = readNotes(); writeNotes(list); shell.showItemInFolder(desktopFile()); });
  ipcMain.handle('demo:email-notes', (_e, to) => {
    const body = notesText(readNotes());
    const url = `mailto:${encodeURIComponent(to || '')}?subject=${encodeURIComponent('Lonestar app feedback')}&body=${encodeURIComponent(body.slice(0, 1800))}`;
    shell.openExternal(url);
  });
  ipcMain.handle('demo:reset', async (e) => {
    const parent = BrowserWindow.fromWebContents(e.sender);
    const { response } = await dialog.showMessageBox(parent, { type: 'question', buttons: ['Start over', 'Cancel'], defaultId: 1, cancelId: 1,
      title: 'Start the demo over?', message: 'Put the demo back to the start of the day?',
      detail: 'Jobs, work orders and estimates go back to the sample data. Your feedback notes are kept.' });
    if (response !== 0) return false;
    backend.reset();
    for (const w of [dash, phone]) if (w && !w.isDestroyed()) w.webContents.executeJavaScript("localStorage.removeItem('lonestar_token'); location.reload();");
    return true;
  });

  app.on('second-instance', () => { if (dash) { if (dash.isMinimized()) dash.restore(); dash.focus(); } });
  app.whenReady().then(() => {
    backend = new Backend(path.join(app.getPath('userData'), 'demo-data.json'));
    protocol.handle('app', req => {
      const url = new URL(req.url);
      if (url.host !== 'lonestar') return new Response('not found', { status: 404 });
      if (url.pathname === '/' || url.pathname === '') return Response.redirect(ORIGIN + '/dashboard/', 302);
      return url.pathname.startsWith('/api/') ? api(req, url) : serveFile(url);
    });
    openDash();
    openPhone();
    const seen = path.join(app.getPath('userData'), 'tour-seen');
    if (!fs.existsSync(seen) || process.env.LONESTAR_TOUR) {
      dash.once('ready-to-show', () => setTimeout(() => openSmall('tour'), 400));
      fs.writeFileSync(seen, new Date().toISOString());
    }
  });
  app.on('window-all-closed', () => app.quit());
}
