import { get } from '../api.js';
import { esc, icon, ago, dateTime, describeActivity, activityIcon } from '../ui.js';

const TYPES = [
  ['', 'All activity'],
  ['ticket_created', 'Ticket created'],
  ['ticket_assigned', 'Ticket assigned'],
  ['status_changed', 'Status changed'],
  ['comment_added', 'Comment added'],
  ['ticket_completed', 'Ticket completed'],
];

const dayKey = (iso) => new Date(iso).toDateString();
function dayLabel(iso) {
  const d = new Date(iso);
  const today = new Date();
  const yest = new Date(Date.now() - 864e5);
  if (d.toDateString() === today.toDateString()) return 'Today';
  if (d.toDateString() === yest.toDateString()) return 'Yesterday';
  return new Intl.DateTimeFormat(undefined, { weekday: 'long', day: 'numeric', month: 'long' }).format(d);
}

export async function render(root, { user }) {
  const all = await get('/activity?limit=200');
  let type = '';

  root.innerHTML = `
    <div class="page-head">
      <div><h1>Activity</h1><p>${user.role === 'manager' ? 'Everything happening across the company.' : 'What happened on your tickets.'}</p></div>
      <select id="type" aria-label="Activity type" style="width:auto;min-width:170px">
        ${TYPES.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select>
    </div>
    <div id="feed"></div>`;
  const feed = root.querySelector('#feed');

  function draw() {
    const items = all.filter((a) => !type || a.type === type);
    if (!items.length) {
      feed.innerHTML = '<div class="card empty">No activity to show yet.</div>';
      return;
    }
    const groups = [];
    for (const a of items) {
      const k = dayKey(a.created_at);
      if (!groups.length || groups[groups.length - 1].k !== k) groups.push({ k, label: dayLabel(a.created_at), items: [] });
      groups[groups.length - 1].items.push(a);
    }
    feed.innerHTML =
      groups
        .map(
          (g) => `<h2 class="day">${esc(g.label)}</h2>
          <section class="card feed">${g.items
            .map(
              (a) => `<div class="feed-item">
                <span class="feed-ic ${a.type === 'ticket_created' ? 'created' : a.type === 'ticket_completed' ? 'done' : ''}">${icon(activityIcon(a.type))}</span>
                <div class="feed-txt">${describeActivity(a)} on <a href="#/tickets/${a.ticket_id}">#${a.ticket_id} ${esc(a.ticket_title)}</a>
                  <div class="feed-time" title="${esc(dateTime(a.created_at))}">${esc(ago(a.created_at))}</div></div>
              </div>`
            )
            .join('')}</section>`
        )
        .join('') + (all.length >= 200 ? '<p class="faint" style="text-align:center">Showing the latest 200 events.</p>' : '');
  }

  root.querySelector('#type').addEventListener('change', (e) => ((type = e.target.value), draw()));
  draw();
}
