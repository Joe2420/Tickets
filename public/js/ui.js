// Shared UI helpers: escaping, icons, formatting, badges, toasts.

export const esc = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const ICONS = {
  dashboard: '<rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/>',
  tickets: '<path d="M3 9a2 2 0 0 0 0 6v3a1 1 0 0 0 1 1h16a1 1 0 0 0 1-1v-3a2 2 0 0 1 0-6V6a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1z"/><path d="M14 5v3m0 3v2m0 3v3"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M2 12h2m16 0h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5M21 12H9"/>',
  alert: '<path d="M12 9v4m0 4h.01"/><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  checkCircle: '<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  comment: '<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  swap: '<path d="M7 4 3 8l4 4M3 8h14M17 20l4-4-4-4m4 4H7"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
  up: '<path d="m6 15 6-6 6 6"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  board: '<rect x="3" y="4" width="5" height="16" rx="1.5"/><rect x="10" y="4" width="5" height="10" rx="1.5"/><rect x="17" y="4" width="4" height="13" rx="1.5"/>',
  activity: '<path d="M3 12h4l3-8 4 16 3-8h4"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2 20a7 7 0 0 1 14 0"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 20a7 7 0 0 0-3-5.7"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4m8-4v4"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="m11 12 9-9m-3 3 3 3"/>',
};
export const icon = (name) => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] || ''}</svg>`;

export const STATUS_LABEL = { open: 'Open', in_progress: 'In progress', waiting: 'Waiting', completed: 'Completed' };
export const PRIORITY_LABEL = { urgent: 'Urgent', high: 'High', medium: 'Medium', low: 'Low' };
const PRIORITY_LEVEL = { urgent: 3, high: 3, medium: 2, low: 1 };

export const statusBadge = (s) =>
  `<span class="badge st-${esc(s)}"><span class="dot"></span>${esc(STATUS_LABEL[s] || s)}</span>`;

export const priorityTag = (p) => {
  const n = PRIORITY_LEVEL[p] || 1;
  const bars = [1, 2, 3].map((i) => `<i class="${i <= n ? 'on' : ''}"></i>`).join('');
  return `<span class="prio pr-${esc(p)}"><span class="bars">${bars}</span>${esc(PRIORITY_LABEL[p] || p)}</span>`;
};

export const initials = (name = '') =>
  name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?';
const hue = (name = '') => [...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
export const avatar = (name, size = '') =>
  `<span class="avatar ${size}" style="--h:${hue(name)}" title="${esc(name)}">${esc(initials(name))}</span>`;
export const person = (name, size = 'sm') =>
  name ? `<span class="person">${avatar(name, size)}<span>${esc(name)}</span></span>` : '<span class="faint">Unassigned</span>';

const fmt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const fmtShort = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });
const fmtTime = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export function dateOnly(d) {
  if (!d) return '';
  const [y, m, day] = d.split('-').map(Number);
  return fmt.format(new Date(y, m - 1, day));
}
export const shortDate = (iso) => (iso ? fmtShort.format(new Date(iso)) : '');
export const dateTime = (iso) => (iso ? fmtTime.format(new Date(iso)) : '');

export function ago(iso) {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 604800) return `${Math.floor(s / 86400)} d ago`;
  return fmt.format(new Date(iso));
}

export const dueLabel = (t) =>
  t.due_date
    ? `<span class="${t.overdue ? 'chip-overdue' : ''}">${esc(dateOnly(t.due_date))}${t.overdue ? ' · overdue' : ''}</span>`
    : '<span class="faint">—</span>';

export function toast(message, kind = '') {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = message;
  document.getElementById('toasts').append(el);
  setTimeout(() => el.remove(), 3800);
}

export const debounce = (fn, ms = 220) => {
  let t;
  return (...a) => (clearTimeout(t), (t = setTimeout(() => fn(...a), ms)));
};

// Activity sentence for the feed / history.
export function describeActivity(a) {
  const who = `<b>${esc(a.user_name || 'Someone')}</b>`;
  const d = a.detail || {};
  switch (a.type) {
    case 'ticket_created': return `${who} created this ticket`;
    case 'ticket_assigned': return d.to ? `${who} assigned it to <b>${esc(d.to)}</b>` : `${who} removed the assignee`;
    case 'status_changed': return `${who} moved it from ${esc(STATUS_LABEL[d.from])} to <b>${esc(STATUS_LABEL[d.to])}</b>`;
    case 'comment_added': return `${who} added a comment`;
    case 'ticket_archived': return `${who} archived the ticket`;
    case 'ticket_unarchived': return `${who} restored the ticket from the archive`;
    case 'ticket_completed': return `${who} completed the ticket`;
    case 'ticket_updated': return `${who} changed ${esc(d.field)}${d.to ? ` to <b>${esc(PRIORITY_LABEL[d.to] || d.to)}</b>` : ' (cleared)'}`;
    default: return `${who} updated the ticket`;
  }
}
export const activityIcon = (type) =>
  ({ ticket_created: 'plus', ticket_assigned: 'user', status_changed: 'swap', comment_added: 'comment', ticket_completed: 'check', ticket_updated: 'edit' })[type] || 'edit';

// Foldable sections (<details data-fold="key">): closed by default; the choice is remembered in this browser.
export const foldOpen = (key) => {
  try { return localStorage.getItem('fold:' + key) === '1' ? ' open' : ''; } catch { return ''; }
};
export function bindFolds(root) {
  root.querySelectorAll('details[data-fold]').forEach((d) =>
    d.addEventListener('toggle', () => {
      try { localStorage.setItem('fold:' + d.dataset.fold, d.open ? '1' : '0'); } catch {}
    })
  );
}

// How far away is a calendar date? `today` comes from the server (company time zone). Returns null for past or far-away dates.
export function distance(date, today, time) {
  if (!date || !today) return null;
  const u = (x) => Date.UTC(...x.split('-').map((n, i) => (i === 1 ? Number(n) - 1 : Number(n))));
  const days = Math.round((u(date) - u(today)) / 864e5);
  if (days < 0 || days > 7) return null;
  let label = days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : `in ${days} days`;
  if (days === 0 && time) {
    const [h, m] = time.split(':').map(Number);
    const n = new Date();
    const mins = h * 60 + m - (n.getHours() * 60 + n.getMinutes());
    if (mins > 0) label = mins < 60 ? `in ${mins} min` : `in ${Math.floor(mins / 60)} h`;
  }
  return { days, label, level: days === 0 ? 'now' : days === 1 ? 'soon' : days <= 3 ? 'near' : 'week' };
}
export const distBadge = (date, today, time) => {
  const d = distance(date, today, time);
  return d ? `<span class="dist ${d.level}">${esc(d.label)}</span>` : '';
};

// Short "when" text for the day sheet: "in 4 h", "tomorrow", "in 3 days"; level drives the colour.
export function whenText(date, today, time) {
  const d = distance(date, today, time);
  return d ? `<span class="when ${d.level}">${esc(d.label.toLowerCase())}</span>` : '';
}
// Whole days between two YYYY-MM-DD dates (b - a).
export const daysBetween = (a, b) => {
  const u = (x) => Date.UTC(...x.split('-').map((n, i) => (i === 1 ? Number(n) - 1 : Number(n))));
  return Math.round((u(b) - u(a)) / 864e5);
};
