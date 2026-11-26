import { get, patch } from '../api.js';
import { esc, icon, avatar, priorityTag, dueLabel, toast, STATUS_LABEL } from '../ui.js';

const COLS = ['open', 'in_progress', 'waiting', 'completed'];
const COMPLETED_LIMIT = 20;
const RANK = { urgent: 4, high: 3, medium: 2, low: 1 };

export async function render(root, { user }) {
  let tickets = await get('/tickets?sort=priority&dir=desc');
  let scope = 'all';
  const isMgr = user.role === 'manager';
  const canMove = (t) => isMgr || t.assignee_id === user.id;

  root.innerHTML = `
    <div class="page-head">
      <div><h1>Board</h1>
        <p id="hint">${isMgr ? 'Drag cards between columns to change their status.' : 'Drag your assigned tickets between columns to update their status.'}
          <span class="faint">Keyboard: focus a card and press Alt + ← / →.</span></p></div>
      <div style="display:flex;gap:10px;align-items:center">
        <div class="seg" role="group" aria-label="Scope">
          <button type="button" data-scope="all" class="on" aria-pressed="true">All</button>
          <button type="button" data-scope="mine" aria-pressed="false">Mine</button>
        </div>
        <a class="btn primary" href="#/tickets/new">${icon('plus')}New ticket</a>
      </div>
    </div>
    <div class="board" id="board"></div>
    <div class="sr" id="live" aria-live="polite"></div>`;

  const board = root.querySelector('#board');
  const live = root.querySelector('#live');

  const visible = () => (scope === 'mine' ? tickets.filter((t) => t.assignee_id === user.id) : tickets);

  function card(t) {
    const movable = canMove(t);
    return `<article class="kcard${t.overdue ? ' is-overdue' : ''}" data-id="${t.id}" draggable="${movable}" tabindex="0"
        aria-label="#${t.id} ${esc(t.title)}, ${esc(STATUS_LABEL[t.status])}">
      <a href="#/tickets/${t.id}" draggable="false" class="kt">${esc(t.title)}</a>
      <div class="km"><span class="mono faint">#${t.id}</span><span class="muted">${esc(t.category)}</span></div>
      <div class="kf">
        ${priorityTag(t.priority)}
        <span class="kdue">${t.due_date ? dueLabel(t) : ''}</span>
        ${t.assignee_name ? avatar(t.assignee_name, 'sm') : '<span class="faint" style="font-size:12px">Unassigned</span>'}
      </div>
    </article>`;
  }

  function draw(focusId) {
    const list = visible();
    board.innerHTML = COLS.map((s) => {
      let items = list.filter((t) => t.status === s);
      const total = items.length;
      if (s === 'completed') {
        items = items.sort((a, b) => (b.completed_at || '').localeCompare(a.completed_at || '')).slice(0, COMPLETED_LIMIT);
      } else {
        items = items.sort((a, b) => b.overdue - a.overdue || RANK[b.priority] - RANK[a.priority] || a.id - b.id);
      }
      return `<section class="kcol" data-status="${s}" aria-label="${esc(STATUS_LABEL[s])}">
        <header><span class="dot st-${s}"></span><b>${esc(STATUS_LABEL[s])}</b><span class="kcount">${total}</span></header>
        <div class="klist">${items.length ? items.map(card).join('') : '<div class="kempty">No tickets</div>'}</div>
        ${total > items.length ? `<a class="kmore" href="#/tickets?status=completed">View all ${total} completed</a>` : ''}
      </section>`;
    }).join('');
    if (focusId) board.querySelector(`.kcard[data-id="${focusId}"]`)?.focus();
  }

  async function move(id, status, focus = false) {
    const t = tickets.find((x) => x.id === id);
    if (!t || t.status === status) return;
    if (!canMove(t)) {
      toast('You can only move tickets assigned to you', 'err');
      return;
    }
    const prev = { status: t.status, completed_at: t.completed_at };
    t.status = status;
    if (status === 'completed') t.completed_at = new Date().toISOString();
    draw(focus ? id : null);
    try {
      const fresh = await patch(`/tickets/${id}`, { status });
      Object.assign(t, fresh);
      draw(focus ? id : null);
      live.textContent = `Ticket ${id} moved to ${STATUS_LABEL[status]}`;
    } catch (e) {
      Object.assign(t, prev);
      draw(focus ? id : null);
      toast(e.message, 'err');
    }
  }

  let dragId = null;
  board.addEventListener('dragstart', (e) => {
    const c = e.target.closest?.('.kcard');
    if (!c) return;
    dragId = Number(c.dataset.id);
    e.dataTransfer.setData('text/plain', String(dragId));
    e.dataTransfer.effectAllowed = 'move';
    requestAnimationFrame(() => c.classList.add('dragging'));
  });
  board.addEventListener('dragend', () => {
    dragId = null;
    board.querySelectorAll('.dragging, .over').forEach((el) => el.classList.remove('dragging', 'over'));
  });
  board.addEventListener('dragover', (e) => {
    const col = e.target.closest('.kcol');
    if (!col || dragId == null) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    board.querySelectorAll('.over').forEach((el) => el !== col && el.classList.remove('over'));
    col.classList.add('over');
  });
  board.addEventListener('drop', (e) => {
    const col = e.target.closest('.kcol');
    if (!col || dragId == null) return;
    e.preventDefault();
    const id = dragId;
    dragId = null;
    move(id, col.dataset.status);
  });
  board.addEventListener('keydown', (e) => {
    const c = e.target.closest?.('.kcard');
    if (!c || !e.altKey || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
    e.preventDefault();
    const t = tickets.find((x) => x.id === Number(c.dataset.id));
    const i = COLS.indexOf(t.status) + (e.key === 'ArrowRight' ? 1 : -1);
    if (i >= 0 && i < COLS.length) move(t.id, COLS[i], true);
  });

  root.querySelector('.seg').addEventListener('click', (e) => {
    const b = e.target.closest('[data-scope]');
    if (!b) return;
    scope = b.dataset.scope;
    root.querySelectorAll('.seg button').forEach((x) => {
      x.classList.toggle('on', x === b);
      x.setAttribute('aria-pressed', x === b);
    });
    draw();
  });

  draw();
}
