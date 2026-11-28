import { get } from '../api.js';
import { bindFolds, foldOpen, whenText, daysBetween, esc, icon, person, describeActivity, activityIcon, ago } from '../ui.js';

const longDay = new Intl.DateTimeFormat(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
const shortDay = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });
const at = (ymd) => {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(y, m - 1, d);
};
const addDays = (ymd, n) => {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};

// One cell of the status band: a label, a big tabular number, a link to the filtered list.
const cell = (href, label, status, n, extra = '') => `
  <a href="${href}" class="${status === 'overdue' && n > 0 ? 'alert' : ''}">
    <div class="label"><span class="dot st-${status}"></span>${label}</div>
    <div class="n">${n}${extra}</div>
  </a>`;

// The day sheet: overdue tickets first, then each day's reminders and deadlines in a time column.
function daySheet(d, up) {
  const today = up.today;
  const late = d.attention;
  const days = [];
  for (let i = 0; i < 7; i++) {
    const date = addDays(today, i);
    const items = up.events.filter((e) => e.date === date);
    if (items.length || i === 0) days.push({ date, i, items });
  }
  const label = (i, date) => (i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : new Intl.DateTimeFormat(undefined, { weekday: 'long' }).format(at(date)));
  const out = [];
  if (late.length) {
    out.push(`<div class="sheet-day late"><h2>Overdue</h2><span class="count">${d.counts.overdue}</span></div>`);
    for (const t of late) {
      const n = daysBetween(t.due_date, today);
      out.push(`<a class="sheet-row" href="#/tickets/${t.id}"><span class="sheet-time">#${t.id}</span>
        <span class="t">${esc(t.title)}</span><span class="who">${esc(t.assignee_name || 'Unassigned')}</span>
        <span class="when now">${n} ${n === 1 ? 'day' : 'days'} late</span></a>`);
    }
  }
  for (const day of days) {
    out.push(`<div class="sheet-day ${day.i === 0 ? 'today' : ''}"><h2>${label(day.i, day.date)}</h2><span class="date">${esc(shortDay.format(at(day.date)))}</span></div>`);
    if (!day.items.length) out.push('<div class="sheet-empty">Nothing scheduled. Add reminders and deadlines in the calendar.</div>');
    for (const e of day.items) {
      out.push(`<a class="sheet-row" href="#/calendar?date=${e.date}">
        <span class="sheet-time ${e.time ? '' : 'allday'}">${e.time ? esc(e.time) : 'All day'}</span>
        <span class="t">${esc(e.title)}</span><span class="kind ${e.kind}">${e.kind === 'deadline' ? 'Deadline' : 'Reminder'}</span>
        ${whenText(e.date, today, e.time) || '<span class="when"></span>'}</a>`);
    }
  }
  return out.join('');
}

const mini = (t, aux) => `<a class="mini" href="#/tickets/${t.id}"><span class="id">#${t.id}</span><span class="t">${esc(t.title)}</span><span class="aux">${esc(aux)}</span></a>`;

function workloadHtml(workload) {
  const people = workload.filter((w) => w.assigned > 0 || w.role === 'employee');
  if (!people.length) return '<div class="empty">No employees yet. Add your team under Employees.</div>';
  const max = Math.max(1, ...people.map((w) => w.open));
  return people
    .map((w) => {
      const rest = w.open - w.in_progress;
      return `<div class="load">
        <div class="load-top">${person(w.name)}
          <span class="load-nums"><b>${w.open}</b> open${w.overdue ? `, <b class="chip-overdue">${w.overdue}</b> overdue` : ''}</span></div>
        <div class="meter" role="img" aria-label="${w.open} open tickets, ${w.in_progress} in progress">
          <i class="a" data-w="${(w.in_progress / max) * 100}"></i><i class="b" data-w="${(rest / max) * 100}"></i></div>
      </div>`;
    })
    .join('');
}

export async function render(root, { user }) {
  const [d, up] = await Promise.all([get('/dashboard'), get('/upcoming')]);
  const isMgr = d.role === 'manager';
  const c = d.counts;

  root.innerHTML = `
    <div class="page-head">
      <h1>${esc(longDay.format(at(up.today)))}</h1>
      <a class="btn primary" href="#/tickets/new">${icon('plus')}New ticket</a>
    </div>
    <nav class="band" aria-label="Tickets by status">
      ${cell('#/tickets?status=open', 'Open', 'open', c.open)}
      ${cell('#/tickets?status=in_progress', 'In progress', 'in_progress', c.in_progress)}
      ${cell('#/tickets?status=waiting', 'Waiting', 'waiting', c.waiting)}
      ${cell('#/tickets?status=completed&archived=1', 'Completed', 'completed', c.completed, `<span class="of">of ${c.total}</span>`)}
      ${cell('#/tickets?overdue=1', 'Overdue', 'overdue', c.overdue)}
    </nav>
    <div class="grid-2">
      <section class="card" aria-label="Day sheet">${daySheet(d, up)}</section>
      <div class="stack">
        <section class="card">
          <div class="card-head"><h2>Recently created</h2><a href="#/tickets">All tickets</a></div>
          ${d.recentCreated.length ? d.recentCreated.map((t) => mini(t, t.assignee_name || 'Unassigned')).join('') : '<div class="empty">No tickets yet. Create the first one.</div>'}
        </section>
        ${isMgr ? `<section class="card">
          <div class="card-head"><h2>Workload</h2><a href="#/employees">Employees</a></div>
          ${workloadHtml(d.workload)}</section>` : ''}
        <details class="card fold" data-fold="dash-done"${foldOpen('dash-done')}>
          <summary class="card-head"><h2>Recently completed${d.recentCompleted.length ? ` · ${d.recentCompleted.length}` : ''}</h2>${icon('down')}</summary>
          ${d.recentCompleted.length ? d.recentCompleted.map((t) => mini(t, t.assignee_name || '')).join('') : '<div class="empty">Completed tickets will show up here.</div>'}
        </details>
        <details class="card fold" data-fold="dash-activity"${foldOpen('dash-activity')}>
          <summary class="card-head"><h2>Recent activity${d.activity.length ? ` · ${d.activity.length}` : ''}</h2>${icon('down')}</summary>
          <div class="feed">
            ${d.activity.length
              ? d.activity
                  .map(
                    (a) => `<div class="feed-item">
                      <span class="feed-ic ${a.type === 'ticket_created' ? 'created' : a.type === 'ticket_completed' ? 'done' : ''}">${icon(activityIcon(a.type))}</span>
                      <div class="feed-txt">${describeActivity(a)} on <a href="#/tickets/${a.ticket_id}">#${a.ticket_id} ${esc(a.ticket_title)}</a>
                        <div class="feed-time">${ago(a.created_at)}</div></div>
                    </div>`
                  )
                  .join('')
              : '<div class="empty">Activity will appear here as work happens.</div>'}
          </div>
        </details>
      </div>
    </div>`;

  bindFolds(root);
  // Meter widths are set via CSSOM (keeps markup free of dynamic inline styles).
  root.querySelectorAll('.meter i[data-w]').forEach((el) => (el.style.width = el.dataset.w + '%'));
}
