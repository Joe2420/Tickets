import { get, patch } from '../api.js';
import { esc, icon, avatar, priorityTag, dueLabel, toast, STATUS_LABEL } from '../ui.js';

const COLS = ['open', 'in_progress', 'waiting', 'completed'];
const COMPLETED_LIMIT = 20;
const RANK = { urgent: 4, high: 3, medium: 2, low: 1 };

const store = {
  get: () => { try { return localStorage.getItem('board:view'); } catch { return null; } },
  set: (v) => { try { localStorage.setItem('board:view', v); } catch {} },
};

export async function render(root, { user, query }) {
  const isMgr = user.role === 'manager';
  const settings = await get('/settings');
  // Personal board: tickets I created or am assigned to. Team board: everyone's tickets, if the manager shares it.
  let teamOpen = isMgr || settings.team_board_visible_to === 'everyone';
  let view = (query.get('view') || store.get()) === 'team' && teamOpen ? 'team' : 'personal';
  let tickets = await get('/board?view=' + view);
  const canMove = (t) => isMgr || t.assignee_id === user.id;

  root.innerHTML = `
    <div class="page-head">
      <div><h1 id="title"></h1>
        <p id="hint"></p></div>
      <div class="board-tools">
        ${teamOpen ? `<div class="seg" role="group" aria-label="Board">
          <button type="button" data-view="personal">Personal</button>
          <button type="button" data-view="team">Team</button>
        </div>` : ''}
        ${isMgr ? `<label class="share"><span>Team board visible to</span>
          <select id="share" aria-label="Who can see the team board">
            <option value="managers"${settings.team_board_visible_to === 'managers' ? ' selected' : ''}>Only managers</option>
            <option value="everyone"${settings.team_board_visible_to === 'everyone' ? ' selected' : ''}>Everyone</option>
          </select></label>` : ''}
        <a class="btn primary" href="#/tickets/new">${icon('plus')}New ticket</a>
      </div>
    </div>
    <div class="board" id="board"></div>
    <div class="sr" id="live" aria-live="polite"></div>`;

  const board = root.querySelector('#board');
  const live = root.querySelector('#live');

  const visible = () => tickets;
  function head() {
    root.querySelector('#title').textContent = view === 'team' ? 'Team board' : 'Personal board';
    root.querySelector('#hint').innerHTML =
      (view === 'team' ? 'Every ticket in the company. ' : 'Tickets you created or that are assigned to you. ') +
      (isMgr ? 'Drag cards between columns to change their status.' : 'You can move the tickets assigned to you.') +
      ' <span class="faint">Keyboard: focus a card and press Alt + ← / →.</span>';
    root.querySelectorAll('[data-view]').forEach((b) => {
      b.classList.toggle('on', b.dataset.view === view);
      b.setAttribute('aria-pressed', b.dataset.view === view);
    });
  }

  function card(t) {
    const movable = canMove(t);
    return `<article class="kcard${t.overdue ? ' is-overdue' : ''}" data-id="${t.id}" draggable="${movable}" tabindex="0"
        aria-label="#${t.id} ${esc(t.title)}, ${esc(STATUS_LABEL[t.status])}">
      ${t.can_open ? `<a href="#/tickets/${t.id}" draggable="false" class="kt">${esc(t.title)}</a>` : `<span class="kt">${esc(t.title)}</span>`}
      <div class="km"><span class="mono faint">#${t.id}</span></div>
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
      return `<section class="kcol st-${s}" data-status="${s}" aria-label="${esc(STATUS_LABEL[s])}">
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

  async function show(next) {
    try {
      const list = await get('/board?view=' + next);
      view = next;
      tickets = list;
      store.set(view);
      head();
      draw();
    } catch (e) {
      toast(e.message, 'err');
    }
  }
  root.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => b.dataset.view !== view && show(b.dataset.view)));
  root.querySelector('#share')?.addEventListener('change', async (e) => {
    try {
      const r = await patch('/settings', { team_board_visible_to: e.target.value });
      toast(r.team_board_visible_to === 'everyone' ? 'The team board is now visible to everyone' : 'The team board is now visible to managers only');
    } catch (ex) {
      toast(ex.message, 'err');
      e.target.value = settings.team_board_visible_to;
    }
  });

  head();
  draw();
}
