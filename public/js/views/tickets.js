import { get } from '../api.js';
import { esc, icon, person, priorityTag, statusBadge, dueLabel, shortDate, debounce, STATUS_LABEL, PRIORITY_LABEL } from '../ui.js';

const COLS = [
  ['id', 'ID'],
  ['title', 'Title'],
  ['category', 'Category'],
  ['priority', 'Priority'],
  ['status', 'Status'],
  ['assignee', 'Assignee'],
  ['created', 'Created'],
  ['due', 'Due'],
];

const opt = (value, label, cur) => `<option value="${esc(value)}"${value === cur ? ' selected' : ''}>${esc(label)}</option>`;

export async function render(root, { user, query, navigate }) {
  const meta = await get('/meta');
  const users = await get('/users');

  const f = {
    q: query.get('q') || '',
    status: query.get('status') || '',
    priority: query.get('priority') || '',
    category: query.get('category') || '',
    assignee: query.get('assignee') || '',
    overdue: query.get('overdue') === '1',
    sort: query.get('sort') || 'created',
    dir: query.get('dir') || 'desc',
  };

  root.innerHTML = `
    <div class="page-head">
      <div><h1>Tickets</h1><p>${user.role === 'manager' ? 'Every ticket in the company.' : 'Tickets you created or that are assigned to you.'}</p></div>
      <a class="btn primary" href="#/tickets/new">${icon('plus')}New ticket</a>
    </div>
    <div class="toolbar">
      <label class="search">${icon('search')}<span class="sr">Search tickets</span>
        <input type="search" id="q" placeholder="Search title, description or #ID" value="${esc(f.q)}"></label>
      <select id="status" aria-label="Status">
        ${opt('', 'All statuses', f.status)}${opt('active', 'Not completed', f.status)}
        ${meta.statuses.map((s) => opt(s, STATUS_LABEL[s], f.status)).join('')}
      </select>
      <select id="priority" aria-label="Priority">
        ${opt('', 'All priorities', f.priority)}${meta.priorities.map((p) => opt(p, PRIORITY_LABEL[p], f.priority)).join('')}
      </select>
      <select id="category" aria-label="Category">
        ${opt('', 'All categories', f.category)}${meta.categories.map((c) => opt(c, c, f.category)).join('')}
      </select>
      <select id="assignee" aria-label="Assignee">
        ${opt('', 'Anyone', f.assignee)}${opt('me', 'Assigned to me', f.assignee)}${opt('none', 'Unassigned', f.assignee)}
        ${users.filter((u) => u.active && u.id !== user.id).map((u) => opt(String(u.id), u.name, f.assignee)).join('')}
      </select>
      <div class="seg" role="group" aria-label="Overdue filter">
        <button type="button" id="overdue" class="${f.overdue ? 'on' : ''}" aria-pressed="${f.overdue}">Overdue only</button>
      </div>
    </div>
    <p class="result-count" id="count"></p>
    <div class="card table-wrap"><table>
      <thead><tr>${COLS.map(([k, label]) => `<th scope="col" aria-sort="${f.sort === k ? (f.dir === 'asc' ? 'ascending' : 'descending') : 'none'}"><button type="button" data-sort="${k}">${label}${f.sort === k ? `<span class="arr">${icon(f.dir === 'asc' ? 'up' : 'down')}</span>` : ''}</button></th>`).join('')}</tr></thead>
      <tbody id="rows"></tbody>
    </table></div>`;

  const rows = root.querySelector('#rows');
  const count = root.querySelector('#count');

  function syncUrl() {
    const p = new URLSearchParams();
    if (f.q) p.set('q', f.q);
    for (const k of ['status', 'priority', 'category', 'assignee']) if (f[k]) p.set(k, f[k]);
    if (f.overdue) p.set('overdue', '1');
    if (f.sort !== 'created' || f.dir !== 'desc') (p.set('sort', f.sort), p.set('dir', f.dir));
    const qs = p.toString();
    history.replaceState(null, '', '#/tickets' + (qs ? '?' + qs : ''));
  }

  let seq = 0;
  async function load() {
    const mine = ++seq;
    syncUrl();
    const p = new URLSearchParams();
    if (f.q) p.set('q', f.q);
    for (const k of ['status', 'priority', 'category', 'assignee']) if (f[k]) p.set(k, f[k]);
    if (f.overdue) p.set('overdue', '1');
    p.set('sort', f.sort);
    p.set('dir', f.dir);
    let list;
    try {
      list = await get('/tickets?' + p);
    } catch (e) {
      rows.innerHTML = `<tr><td colspan="8" class="empty">${esc(e.message)}</td></tr>`;
      return;
    }
    if (mine !== seq) return; // a newer request superseded this one
    count.textContent = `${list.length} ${list.length === 1 ? 'ticket' : 'tickets'}${list.length === 500 ? ' (showing first 500)' : ''}`;
    rows.innerHTML = list.length
      ? list
          .map(
            (t) => `<tr data-id="${t.id}" tabindex="0">
              <td class="mono faint">#${t.id}</td>
              <td class="title"><div>${esc(t.title)}</div></td>
              <td class="muted">${esc(t.category)}</td>
              <td>${priorityTag(t.priority)}</td>
              <td>${statusBadge(t.status)}</td>
              <td>${person(t.assignee_name)}</td>
              <td class="muted">${esc(shortDate(t.created_at))}</td>
              <td>${dueLabel(t)}</td>
            </tr>`
          )
          .join('')
      : `<tr><td colspan="8" class="empty">No tickets match these filters.</td></tr>`;
  }

  rows.addEventListener('click', (e) => {
    const tr = e.target.closest('tr[data-id]');
    if (tr) navigate(`/tickets/${tr.dataset.id}`);
  });
  rows.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') e.target.closest('tr[data-id]')?.click();
  });
  const search = debounce(() => load());
  root.querySelector('#q').addEventListener('input', (e) => ((f.q = e.target.value.trim()), search()));
  for (const k of ['status', 'priority', 'category', 'assignee']) {
    root.querySelector('#' + k).addEventListener('change', (e) => ((f[k] = e.target.value), load()));
  }
  root.querySelector('#overdue').addEventListener('click', (e) => {
    f.overdue = !f.overdue;
    e.currentTarget.classList.toggle('on', f.overdue);
    e.currentTarget.setAttribute('aria-pressed', f.overdue);
    load();
  });
  root.querySelector('thead').addEventListener('click', (e) => {
    const b = e.target.closest('[data-sort]');
    if (!b) return;
    const k = b.dataset.sort;
    f.dir = f.sort === k && f.dir === 'desc' ? 'asc' : 'desc';
    f.sort = k;
    syncUrl();
    render(root, { user, query: new URLSearchParams(location.hash.split('?')[1] || ''), navigate });
  });

  load();
}
