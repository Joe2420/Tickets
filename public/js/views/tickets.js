import { get, post } from '../api.js';
import { openModal } from '../modal.js';
import { toast, esc, icon, person, priorityTag, statusBadge, dueLabel, shortDate, debounce, STATUS_LABEL, PRIORITY_LABEL } from '../ui.js';

const COLS = [
  ['id', 'ID'],
  ['title', 'Title'],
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
    assignee: query.get('assignee') || '',
    overdue: query.get('overdue') === '1',
    archived: query.get('archived') === '1',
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
      <select id="assignee" aria-label="Assignee">
        ${opt('', 'Anyone', f.assignee)}${opt('me', 'Assigned to me', f.assignee)}${opt('none', 'Unassigned', f.assignee)}
        ${users.filter((u) => u.active && u.id !== user.id).map((u) => opt(String(u.id), u.name, f.assignee)).join('')}
      </select>
      <div class="seg" role="group" aria-label="Overdue filter">
        <button type="button" id="overdue" class="${f.overdue ? 'on' : ''}" aria-pressed="${f.overdue}">Overdue only</button>
      </div>
      <div class="seg" role="group" aria-label="Archived tickets">
        <button type="button" id="archived" class="${f.archived ? 'on' : ''}" aria-pressed="${f.archived}">Show archived</button>
      </div>
      ${user.role === 'manager' ? '<button type="button" class="btn" id="archive-old">Archive old finished…</button>' : ''}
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
    for (const k of ['status', 'priority', 'assignee']) if (f[k]) p.set(k, f[k]);
    if (f.overdue) p.set('overdue', '1');
    if (f.archived) p.set('archived', '1');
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
    for (const k of ['status', 'priority', 'assignee']) if (f[k]) p.set(k, f[k]);
    if (f.overdue) p.set('overdue', '1');
    if (f.archived) p.set('archived', '1');
    p.set('sort', f.sort);
    p.set('dir', f.dir);
    let list;
    try {
      list = await get('/tickets?' + p);
    } catch (e) {
      rows.innerHTML = `<tr><td colspan="7" class="empty">${esc(e.message)}</td></tr>`;
      return;
    }
    if (mine !== seq) return; // a newer request superseded this one
    count.textContent = `${list.length} ${list.length === 1 ? 'ticket' : 'tickets'}${list.length === 500 ? ' (showing first 500)' : ''}${f.archived || f.q ? '' : ' · archived tickets are hidden'}`;
    rows.innerHTML = list.length
      ? list
          .map(
            (t) => `<tr data-id="${t.id}" tabindex="0">
              <td class="mono faint">#${t.id}</td>
              <td class="title"><div>${esc(t.title)}${t.archived ? ' <span class="tag-archived">Archived</span>' : ''}</div></td>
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
  for (const k of ['status', 'priority', 'assignee']) {
    root.querySelector('#' + k).addEventListener('change', (e) => ((f[k] = e.target.value), load()));
  }
  root.querySelector('#archive-old')?.addEventListener('click', () =>
    openModal({
      title: 'Archive finished tickets',
      intro: 'Hides finished tickets from lists, boards and the calendar. Nothing is deleted, and you can show or restore them any time.',
      submitLabel: 'Archive',
      fields: `<label class="field"><span>Finished more than … days ago</span>
        <input type="number" name="days" min="0" max="3650" step="1" value="30" required>
        <div class="hint">Use 0 to archive every finished ticket.</div></label>`,
      onSubmit: async (form) => {
        const r = await post('/tickets/archive-finished', { days: Number(form.days.value) });
        toast(r.archived ? `${r.archived} ${r.archived === 1 ? 'ticket' : 'tickets'} archived` : 'No finished tickets matched');
        load();
      },
    })
  );
  root.querySelector('#archived').addEventListener('click', (e) => {
    f.archived = !f.archived;
    e.currentTarget.classList.toggle('on', f.archived);
    e.currentTarget.setAttribute('aria-pressed', f.archived);
    load();
  });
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
