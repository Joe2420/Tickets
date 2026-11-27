import { get } from '../api.js';
import { bindFolds, foldOpen, distBadge, dateOnly, esc, icon, avatar, person, priorityTag, statusBadge, ago, dueLabel, describeActivity, activityIcon } from '../ui.js';

const kpi = (href, label, status, n, sub = '') => `
  <a class="card kpi ${status === 'overdue' && n > 0 ? 'alert' : ''}" href="${href}">
    <div class="label"><span class="dot st-${status}"></span>${label}</div>
    <div class="num">${n}</div>
    <div class="sub">${sub}</div>
  </a>`;

function ticketRow(t, showAssignee = true) {
  return `
  <a class="row" href="#/tickets/${t.id}">
    <span class="mono faint">#${t.id}</span>
    <div class="grow">
      <div class="t">${esc(t.title)}</div>
      <div class="m">${[showAssignee ? esc(t.assignee_name || 'Unassigned') : '', t.due_date ? 'due ' + dueLabel(t) : ''].filter(Boolean).join(' · ')}</div>
    </div>
    ${priorityTag(t.priority)}
  </a>`;
}

function comingUp(up) {
  const items = [
    ...up.events.map((e) => ({ date: e.date, time: e.time, href: `#/calendar?date=${e.date}`, label: e.title, sub: e.kind === 'deadline' ? 'Deadline' : 'Reminder', kind: e.kind })),
    ...up.tickets.map((t) => ({ date: t.date, href: `#/tickets/${t.id}`, label: `#${t.id} ${t.title}`, sub: 'Ticket due', kind: 'ticket' })),
  ]
    .filter((i) => i.date <= addDays(up.today, 7))
    .sort((a, b) => a.date.localeCompare(b.date) || (a.time || '').localeCompare(b.time || ''))
    .slice(0, 6);
  if (!items.length) return '';
  return `<section class="card">
    <div class="card-head"><h2>Coming up · next 7 days</h2><a href="#/calendar">Calendar</a></div>
    <div class="card-body">${items
      .map((i) => `<a class="row coming" href="${i.href}"><span class="cal-chip ${i.kind}"><span>${esc(i.sub)}</span></span>
        <div class="grow"><div class="t">${i.time ? `<span class="mono faint">${esc(i.time)}</span> ` : ''}${esc(i.label)}</div>
        <div class="m">${esc(dateOnly(i.date))}</div></div>${distBadge(i.date, up.today, i.time)}</a>`)
      .join('')}</div></section>`;
}
const addDays = (ymd, n) => {
  const [y, m, d] = ymd.split('-').map(Number);
  const x = new Date(Date.UTC(y, m - 1, d + n));
  return x.toISOString().slice(0, 10);
};

function workloadHtml(workload) {
  const people = workload.filter((w) => w.assigned > 0 || w.role === 'employee');
  if (!people.length) return '<div class="empty">No employees yet. Add your team under Employees.</div>';
  const max = Math.max(1, ...people.map((w) => w.open));
  return people
    .map((w) => {
      const active = w.in_progress;
      const rest = w.open - w.in_progress;
      return `
      <div class="load">
        <div class="load-top">
          ${person(w.name)}
          <span class="load-nums"><b>${w.open}</b> open${w.overdue ? ` · <b style="color:var(--s-overdue)">${w.overdue}</b> overdue` : ''}</span>
        </div>
        <div class="meter" role="img" aria-label="${w.open} open tickets, ${active} in progress">
          <i class="a" data-w="${(active / max) * 100}"></i><i class="b" data-w="${(rest / max) * 100}"></i>
        </div>
      </div>`;
    })
    .join('');
}

export async function render(root, { user }) {
  const [d, up] = await Promise.all([get('/dashboard'), get('/upcoming')]);
  const isMgr = d.role === 'manager';
  const c = d.counts;
  const first = user.name.split(' ')[0];

  const banner =
    c.overdue > 0
      ? `<div class="banner">${icon('alert')}<div><b>${c.overdue} overdue ${c.overdue === 1 ? 'ticket needs' : 'tickets need'} attention</b>
           <span class="muted"> — ${esc(d.attention[0].title)}${c.overdue > 1 ? ` and ${c.overdue - 1} more` : ''}</span></div>
           <a href="#/tickets?overdue=1">Review</a></div>`
      : `<div class="banner ok">${icon('checkCircle')}<div><b>Nothing is overdue.</b> <span class="muted">${isMgr ? 'The company is on track.' : 'You are all caught up.'}</span></div></div>`;

  root.innerHTML = `
    <div class="page-head">
      <div>
        <h1>${isMgr ? 'Company overview' : `Hello, ${esc(first)}`}</h1>
        <p>${isMgr ? 'The operational state of the company at a glance.' : 'Your tickets and recent activity.'}</p>
      </div>
      <a class="btn primary" href="#/tickets/new">${icon('plus')}New ticket</a>
    </div>
    ${banner}
    <div class="kpis">
      ${kpi('#/tickets?status=open', 'Open', 'open', c.open, 'Not started')}
      ${kpi('#/tickets?status=in_progress', 'In progress', 'in_progress', c.in_progress, 'Being worked on')}
      ${kpi('#/tickets?status=waiting', 'Waiting', 'waiting', c.waiting, 'Blocked or pending')}
      ${kpi('#/tickets?status=completed&archived=1', 'Completed', 'completed', c.completed, `of ${c.total} total`)}
      ${kpi('#/tickets?overdue=1', 'Overdue', 'overdue', c.overdue, 'Past due date')}
    </div>
    <div class="grid-2">
      <div class="stack">
        <section class="card">
          <div class="card-head"><h2>Recently created</h2><a href="#/tickets">View all</a></div>
          <div class="card-body">${d.recentCreated.length ? d.recentCreated.map((t) => ticketRow(t)).join('') : '<div class="empty">No tickets yet. Create the first one.</div>'}</div>
        </section>
        <section class="card">
          <div class="card-head"><h2>Recently completed</h2><a href="#/tickets?status=completed&archived=1">View all</a></div>
          <div class="card-body">${d.recentCompleted.length ? d.recentCompleted.map((t) => ticketRow(t)).join('') : '<div class="empty">Completed tickets will show up here.</div>'}</div>
        </section>
      </div>
      <div class="stack">
        ${comingUp(up)}
        ${isMgr ? `<section class="card">
          <div class="card-head"><h2>Employee workload</h2></div>
          <div class="card-body">${workloadHtml(d.workload)}</div>
        </section>` : ''}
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
