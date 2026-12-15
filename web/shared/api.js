// Tiny API helper shared by the dashboard and the tech app.
export const api = {
  token: localStorage.getItem('lonestar_token') || '',
  async call(method, path, body, isForm) {
    const headers = { Authorization: `Bearer ${this.token}` };
    if (body && !isForm) headers['Content-Type'] = 'application/json';
    const res = await fetch(path, { method, headers, body: isForm ? body : body && JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(typeof data.detail === 'string' ? data.detail : (data.detail?.message || res.statusText)), { data, status: res.status });
    return data;
  },
  get(p) { return this.call('GET', p); },
  post(p, b) { return this.call('POST', p, b); },
  put(p, b) { return this.call('PUT', p, b); },
  form(p, fd) { return this.call('POST', p, fd, true); },
  setToken(t) { this.token = t; localStorage.setItem('lonestar_token', t); },
};
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const money = c => `$${(c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const when = t => t ? new Date(t).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
export function toast(msg) { const d = document.createElement('div'); d.className = 'toast'; d.textContent = msg; document.body.append(d); setTimeout(() => d.remove(), 3000); }
