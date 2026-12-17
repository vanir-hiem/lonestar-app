// Demo-only helpers. Adds the demo bar to the office dashboard and the tech phone,
// and gives the demo pages (tour, booking, feedback) a small, fixed API.
const { contextBridge, ipcRenderer } = require('electron');

const call = (ch, arg) => ipcRenderer.invoke(ch, arg);
contextBridge.exposeInMainWorld('demo', {
  open: what => call('demo:open', what),
  reference: () => call('demo:reference'),
  book: ev => call('demo:book', ev),
  notes: () => call('demo:notes'),
  addNote: n => call('demo:add-note', n),
  deleteNote: i => call('demo:delete-note', i),
  showNotesFile: () => call('demo:show-notes-file'),
  emailNotes: to => call('demo:email-notes', to),
  reset: () => call('demo:reset'),
});

const page = location.pathname.startsWith('/dashboard') ? 'dashboard' : location.pathname.startsWith('/tech') ? 'tech' : null;

const CSS = `
#demobar{position:fixed;top:0;left:0;right:0;z-index:50;display:flex;gap:8px;align-items:center;flex-wrap:wrap;
  background:#B3261E;color:#fff;padding:6px 12px;font:600 13px Inter,system-ui,sans-serif;box-shadow:0 1px 4px rgba(0,0,0,.2)}
#demobar .tag{background:#fff;color:#B3261E;border-radius:999px;padding:2px 10px;font-size:12px;letter-spacing:.04em}
#demobar button{min-height:32px;padding:0 12px;border-radius:8px;border:1px solid rgba(255,255,255,.5);background:transparent;color:#fff;font:600 13px Inter,system-ui,sans-serif;cursor:pointer}
#demobar button:hover{background:rgba(255,255,255,.15)}
#demobar button.hi{background:#fff;color:#B3261E;border-color:#fff}
#demobar .sp{flex:1}
body.has-demobar{padding-top:var(--demobar-h,46px)}
body.has-demobar header{top:var(--demobar-h,46px)!important}
`;

function bar() {
  const style = document.createElement('style'); style.textContent = CSS; document.head.append(style);
  const b = document.createElement('div'); b.id = 'demobar';
  if (page === 'dashboard') {
    b.innerHTML = `<span class="tag">DEMO</span><span>Sample data only</span><span class="sp"></span>
      <button data-a="tour">How it works</button>
      <button data-a="book" class="hi">Book a job (pretend Outlook)</button>
      <button data-a="phone">Show tech phone</button>
      <button data-a="notes" class="hi">Give feedback</button>
      <button data-a="reset">Start over</button>`;
  } else {
    b.innerHTML = `<span class="tag">DEMO</span><span>Tech's phone</span><span class="sp"></span>
      <button data-a="switch">Switch tech</button><button data-a="notes">Feedback</button>`;
  }
  b.addEventListener('click', e => {
    const a = e.target.closest('button')?.dataset.a;
    if (!a) return;
    if (a === 'reset') call('demo:reset');
    else if (a === 'switch') { localStorage.removeItem('lonestar_token'); location.reload(); }
    else call('demo:open', a);
  });
  document.body.prepend(b);
  document.body.classList.add('has-demobar');
  const fit = () => document.body.style.setProperty('--demobar-h', b.offsetHeight + 'px');
  new ResizeObserver(fit).observe(b); fit();
}

// Another window changed the data: refresh this one, unless someone is typing in it.
ipcRenderer.on('demo:changed', () => {
  const busy = document.activeElement && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName);
  if (page === 'dashboard') {
    if (busy || document.querySelector('#lines, #override')) return;
    document.querySelector('nav [data-view].on')?.click();
  } else if (page === 'tech') {
    if (busy || document.querySelector('#text')) return;
    location.reload();
  }
});

if (page) window.addEventListener('DOMContentLoaded', bar);
