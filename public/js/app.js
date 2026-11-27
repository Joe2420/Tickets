import { get, post, setToken, hasToken, setUnauthorizedHandler } from './api.js';
import { esc, icon, avatar, toast } from './ui.js';
import { openModal } from './modal.js';

// Routes: add new screens here (and to NAV when they should appear in the sidebar).
const ROUTES = [
  { re: /^\/dashboard$/, load: () => import('./views/dashboard.js') },
  { re: /^\/tickets\/new$/, load: () => import('./views/ticket-new.js') },
  { re: /^\/tickets\/(?<id>\d+)$/, load: () => import('./views/ticket-detail.js') },
  { re: /^\/tickets$/, load: () => import('./views/tickets.js') },
  { re: /^\/calendar$/, load: () => import('./views/calendar.js') },
  { re: /^\/board$/, load: () => import('./views/board.js') },
  { re: /^\/activity$/, load: () => import('./views/activity.js') },
  { re: /^\/employees$/, load: () => import('./views/employees.js'), managerOnly: true },
];
const NAV = [
  { href: '#/dashboard', match: /^\/dashboard/, label: 'Dashboard', icon: 'dashboard' },
  { href: '#/tickets', match: /^\/tickets/, label: 'Tickets', icon: 'tickets' },
  { href: '#/board', match: /^\/board/, label: 'Board', icon: 'board' },
  { href: '#/calendar', match: /^\/calendar/, label: 'Calendar', icon: 'calendar' },
  { href: '#/activity', match: /^\/activity/, label: 'Activity', icon: 'activity' },
  { href: '#/employees', match: /^\/employees/, label: 'Employees', icon: 'users', managerOnly: true },
];

// Menu badge: how many calendar entries fall within the next 2 days (red when something is due today).
let soonBadge = { n: 0, level: '' };
async function refreshBadge() {
  try {
    const up = await get('/upcoming');
    const days = (d) => Math.round((Date.parse(d) - Date.parse(up.today)) / 864e5);
    const near = [...up.events, ...up.tickets].map((x) => days(x.date)).filter((n) => n >= 0 && n <= 2);
    soonBadge = { n: near.length, level: near.includes(0) ? 'now' : 'soon' };
    paintBadge();
  } catch {}
}
function paintBadge() {
  const a = document.querySelector('#nav a[href="#/calendar"]');
  if (!a) return;
  a.querySelector('.nav-badge')?.remove();
  if (soonBadge.n) {
    a.insertAdjacentHTML('beforeend', `<span class="nav-badge ${soonBadge.level}" aria-label="${soonBadge.n} calendar ${soonBadge.n === 1 ? 'entry' : 'entries'} in the next 2 days">${soonBadge.n}</span>`);
  }
}

function renderNav(path) {
  const link = (n) =>
    `<a href="${n.href}" class="${n.match.test(path) ? 'active' : ''}"${n.match.test(path) ? ' aria-current="page"' : ''}>${icon(n.icon)}${n.label}</a>`;
  const mgr =
    user.role === 'manager'
      ? `<div class="nav-label">Management</div>${NAV.filter((n) => n.managerOnly).map(link).join('')}`
      : '';
  document.getElementById('nav').innerHTML = NAV.filter((n) => !n.managerOnly).map(link).join('') + mgr;
  paintBadge();
  refreshBadge();
}

const app = document.getElementById('app');
let user = null;

export const navigate = (path) => (location.hash = '#' + path);

function themeIsDark() {
  const t = document.documentElement.dataset.theme;
  return t ? t === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
}
function toggleTheme() {
  const next = themeIsDark() ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem('hq_theme', next); } catch {}
  renderShellFooter();
}

function showLogin(message = '') {
  user = null;
  setToken(null);
  app.innerHTML = `
    <div class="login">
      <div class="card login-card">
        <div class="brand"><span class="logo">${icon('tickets')}</span>Company HQ</div>
        <h1>Sign in</h1>
        <p class="muted" style="margin:0">Use your company account.</p>
        <form id="login" novalidate>
          <label class="field"><span>Email</span><input type="email" id="email" autocomplete="username" required autofocus></label>
          <label class="field"><span>Password</span><input type="password" id="password" autocomplete="current-password" required></label>
          <div class="error-msg" id="err" role="alert">${esc(message)}</div>
          <button class="btn primary" type="submit">Sign in</button>
        </form>
      </div>
    </div>`;
  const form = app.querySelector('#login');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = form.querySelector('#err');
    err.textContent = '';
    const btn = form.querySelector('button');
    btn.disabled = true;
    try {
      const r = await post('/login', { email: form.email.value, password: form.password.value });
      setToken(r.token);
      user = r.user;
      startShell();
    } catch (ex) {
      err.textContent = ex.message;
      btn.disabled = false;
    }
  });
}

function startShell() {
  app.innerHTML = `
    <div class="shell">
      <aside class="sidebar" id="sidebar">
        <div class="brand"><span class="logo">${icon('tickets')}</span><div>Company HQ<small>Operations</small></div></div>
        <div class="nav-label">Workspace</div>
        <nav class="nav" id="nav" aria-label="Main"></nav>
        <div class="side-foot" id="foot"></div>
      </aside>
      <div class="main">
        <div class="topbar"><button class="btn ghost menu-btn" id="menu" aria-label="Open menu">${icon('menu')}</button></div>
        <main class="content" id="view" tabindex="-1"></main>
      </div>
    </div>`;
  renderShellFooter();
  app.querySelector('#menu').addEventListener('click', () => toggleSidebar());
  route();
}

function renderShellFooter() {
  const foot = document.getElementById('foot');
  if (!foot) return;
  foot.innerHTML = `
    <button class="side-btn" id="theme">${icon(themeIsDark() ? 'sun' : 'moon')}${themeIsDark() ? 'Light mode' : 'Dark mode'}</button>
    <div class="me">${avatar(user.name, 'lg')}<div class="who"><b>${esc(user.name)}</b><span>${esc(user.role)}</span></div></div>
    <button class="side-btn" id="pw">${icon('key')}Change password</button>
    <button class="side-btn" id="logout">${icon('logout')}Sign out</button>`;
  foot.querySelector('#theme').addEventListener('click', toggleTheme);
  foot.querySelector('#pw').addEventListener('click', () =>
    openModal({
      title: 'Change password',
      fields: `<div class="form-grid">
        <label class="field full"><span>Current password</span><input type="password" name="current" autocomplete="current-password" required></label>
        <label class="field full"><span>New password</span><input type="password" name="password" minlength="8" autocomplete="new-password" required>
          <div class="hint">At least 8 characters. Other devices will be signed out.</div></label>
        <label class="field full"><span>Repeat new password</span><input type="password" name="again" autocomplete="new-password" required></label></div>`,
      onSubmit: async (f) => {
        if (f.password.value !== f.again.value) throw new Error('The new passwords do not match');
        await post('/me/password', { current: f.current.value, password: f.password.value });
        toast('Password changed');
      },
    })
  );
  foot.querySelector('#logout').addEventListener('click', async () => {
    try { await post('/logout'); } catch {}
    showLogin();
  });
}

function toggleSidebar(force) {
  const sb = document.getElementById('sidebar');
  const open = force ?? !sb.classList.contains('open');
  sb.classList.toggle('open', open);
  document.querySelector('.scrim')?.remove();
  if (open) {
    const s = document.createElement('div');
    s.className = 'scrim';
    s.addEventListener('click', () => toggleSidebar(false));
    document.body.append(s);
  }
}

let renderToken = 0;
async function route() {
  if (!user) return;
  const raw = location.hash.slice(1) || '/dashboard';
  const [path, qs = ''] = raw.split('?');
  const view = document.getElementById('view');
  if (!view) return;
  const mine = ++renderToken;

  renderNav(path);
  toggleSidebar(false);

  const match = ROUTES.map((r) => [r, r.re.exec(path)]).find(([, m]) => m);
  if (!match) {
    view.innerHTML = `<div class="empty"><h1>Page not found</h1><p><a href="#/dashboard" class="btn" style="margin-top:12px">Back to dashboard</a></p></div>`;
    return;
  }
  const [r, m] = match;
  if (r.managerOnly && user.role !== 'manager') {
    view.innerHTML = `<div class="empty"><h1>No access</h1><p>This page is for managers.</p><a href="#/dashboard" class="btn" style="margin-top:12px">Back to dashboard</a></div>`;
    return;
  }
  view.innerHTML = '<div class="loading">Loading…</div>';
  try {
    const mod = await r.load();
    const body = document.createElement('div');
    await mod.render(body, { user, params: m.groups || {}, query: new URLSearchParams(qs), navigate });
    if (mine !== renderToken) return;
    view.replaceChildren(body);
    window.scrollTo(0, 0);
  } catch (e) {
    if (mine !== renderToken) return;
    if (e.status === 401) return;
    view.innerHTML = `<div class="empty"><h1>${e.status === 404 ? 'Not found' : e.status === 403 ? 'No access' : 'Something went wrong'}</h1><p>${esc(e.message)}</p>
      <a href="#/dashboard" class="btn" style="margin-top:12px">Back to dashboard</a></div>`;
  }
}

setUnauthorizedHandler(() => showLogin('Your session has expired. Please sign in again.'));
window.addEventListener('hashchange', route);

(async function boot() {
  if (!hasToken()) return showLogin();
  try {
    user = (await get('/me')).user;
    startShell();
  } catch {
    showLogin();
  }
})();
