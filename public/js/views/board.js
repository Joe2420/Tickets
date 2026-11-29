import { get, patch } from '../api.js';
import { esc, icon, avatar, priorityTag, toast, STATUS_LABEL } from '../ui.js';
import { enableDrag, landFx, liftThenGo } from './board-drag.js';
import { enableLight } from './board-light.js';

const COLS = ['open', 'in_progress', 'waiting', 'completed'];
const COMPLETED_LIMIT = 20;
const RANK = { urgent: 4, high: 3, medium: 2, low: 1 };

const shortDate = (ymd) => {
  const [y, m, d] = ymd.slice(0, 10).split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(y !== new Date().getFullYear() ? { year: 'numeric' } : {}) });
};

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
    return `<article class="kcard${t.overdue ? ' is-overdue' : ''}${movable ? ' movable' : ''}" data-id="${t.id}" data-p="${esc(t.priority)}" data-s="${esc(t.status)}" style="--rz:${(((t.id * 37) % 11) - 5) / 12}deg" tabindex="0"
        aria-label="#${t.id} ${esc(t.title)}, ${esc(STATUS_LABEL[t.status])}${t.overdue ? ', overdue' : ''}">
      <div class="kface">
        ${t.status === 'completed' ? '<span class="kstamp">Done</span>' : ''}
        ${t.can_open ? `<a href="#/tickets/${t.id}" draggable="false" class="kt">${esc(t.title)}</a>` : `<span class="kt">${esc(t.title)}</span>`}
        <div class="km"><span class="mono">#${t.id}</span></div>
        <div class="kf">
          ${priorityTag(t.priority)}
          <span class="kdue${t.overdue ? ' late' : ''}">${t.due_date ? esc(shortDate(t.due_date)) : ''}</span>
          ${t.assignee_name ? avatar(t.assignee_name, 'sm') : '<span class="faint" style="font-size:12px">Unassigned</span>'}
        </div>
      </div>
    </article>`;
  }

  // Same ordering the columns use, so the drop slot opens exactly where the ticket will appear.
  const cmp = (s) => (s === 'completed'
    ? (a, b) => (b.completed_at || '').localeCompare(a.completed_at || '')
    : (a, b) => b.overdue - a.overdue || RANK[b.priority] - RANK[a.priority] || a.id - b.id);
  function beforeId(id, status) {
    const t = tickets.find((x) => x.id === id);
    const probe = status === 'completed' ? { ...t, completed_at: new Date().toISOString() } : { ...t, status };
    const f = cmp(status);
    const shown = tickets.filter((x) => x.status === status && x.id !== id).sort(f)
      .slice(0, status === 'completed' ? COMPLETED_LIMIT : Infinity);
    const next = shown.find((x) => f(probe, x) < 0);
    return next ? next.id : null;
  }

  let stale = false;
  let drag = null;
  function draw(focusId, opts = {}) {
    // Never rebuild the board under a ticket that is being held; do it as soon as it is put down.
    if (drag?.busy()) { stale = true; return; }
    const list = visible();
    const before = opts.flip ? new Map([...board.querySelectorAll('.kcard')].map((c) => [c.dataset.id, c.getBoundingClientRect()])) : null;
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
    if (focusId) board.querySelector(`.kcard[data-id="${focusId}"]`)?.focus({ preventScroll: true });
    if (before) {
      board.querySelectorAll('.kcard').forEach((c) => {
        const a = before.get(c.dataset.id);
        if (!a || c.dataset.id === String(opts.land)) return;
        const b = c.getBoundingClientRect();
        const dx = a.left - b.left, dy = a.top - b.top;
        if (Math.abs(dx) + Math.abs(dy) > 1) c.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: 260, easing: 'cubic-bezier(.2,.85,.25,1.05)' });
      });
    }
    if (opts.land) {
      const el = board.querySelector(`.kcard[data-id="${opts.land}"]`);
      landFx(el);
      // the stamp comes down just after the ticket has landed
      const stamp = el?.querySelector('.kstamp');
      if (stamp) { stamp.style.visibility = 'hidden'; setTimeout(() => { stamp.style.visibility = ''; stamp.classList.add('press'); }, 260); }
    }
  }

  async function move(id, status, focus = false, fromDrag = false) {
    const t = tickets.find((x) => x.id === id);
    if (!t || t.status === status) return draw();
    if (!canMove(t)) {
      toast('You can only move tickets assigned to you', 'err');
      return draw();
    }
    const prev = { status: t.status, completed_at: t.completed_at };
    t.status = status;
    if (status === 'completed') t.completed_at = new Date().toISOString();
    draw(focus ? id : null, { flip: true, land: id });
    try {
      const fresh = await patch(`/tickets/${id}`, { status });
      const changed = fresh.status !== status || !!fresh.overdue !== !!t.overdue;
      Object.assign(t, fresh);
      if (changed) draw(focus ? id : null, { flip: true });
      live.textContent = `Ticket ${id} moved to ${STATUS_LABEL[status]}`;
    } catch (e) {
      Object.assign(t, prev);
      draw(focus ? id : null, { flip: true, land: id });
      toast(e.message, 'err');
    }
  }

  drag = enableDrag({ board, onIdle: (force) => { if (stale || force) { stale = false; draw(null, { force: true }); } }, canMove: (id) => { const t = tickets.find((x) => x.id === id); return !!t && canMove(t); }, beforeId, onDrop: (id, status) => move(id, status) });

  // Opening a ticket lifts it toward you first. A press that travelled is a drag attempt, never a click.
  let downAt = null;
  board.addEventListener('pointerdown', (e) => { downAt = { x: e.clientX, y: e.clientY }; }, true);
  board.addEventListener('click', (e) => {
    const a = e.target.closest?.('a.kt');
    if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.button) return;
    e.preventDefault();
    if (downAt && Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) > 6) return;
    liftThenGo(a.closest('.kcard'), a.getAttribute('href'));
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
  enableLight(board);
}
