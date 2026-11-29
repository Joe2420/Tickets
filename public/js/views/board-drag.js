// Pointer-driven drag & drop for the board, with spring physics.
//
// What is physical here, and why:
//  - the held ticket follows the pointer through a damped spring, so it has mass and lags a little;
//  - its tilt comes from its own velocity (it leans into the movement), and it rises toward the viewer
//    (scale + a deeper contact shadow) while held;
//  - tickets near the held one are nudged away and tilt, as if the desk were crowded;
//  - a recessed slot opens where the ticket will land, and the tickets around it slide with FLIP animations;
//  - on release it falls into the slot, lands with a small bounce, and the tickets next to it dip slightly.
// Nothing here writes data: the board passes onDrop(id, status), which saves the change.
// The module never mutates anything except the DOM.

import { createHand, prepareHand } from './board-hand.js';

const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
// Weak hardware: keep the held ticket's physics, skip the per-frame reaction of neighbours.
const lite = reduce || (navigator.hardwareConcurrency || 4) <= 2;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const EASE = 'cubic-bezier(.2,.85,.25,1.05)';
const PERSPECTIVE = 900;

export function enableDrag({ board, canMove, beforeId, onDrop, onIdle }) {
  let pending = null;
  let st = null;
  let hover = null;
  (window.requestIdleCallback || setTimeout)(prepareHand);

  // ---------- hover depth (mouse only): the ticket tilts toward the pointer and catches the light ----------
  const resetHover = () => {
    if (!hover) return;
    for (const p of ['--rx', '--ry']) hover.style.removeProperty(p);
    hover = null;
  };
  board.addEventListener('pointermove', (e) => {
    if (st || pending || e.pointerType !== 'mouse' || reduce) return;
    const c = e.target.closest?.('.kcard');
    if (hover && hover !== c) resetHover();
    if (!c) return;
    hover = c;
    const r = c.getBoundingClientRect();
    const px = clamp((e.clientX - r.left) / r.width, 0, 1);
    const py = clamp((e.clientY - r.top) / r.height, 0, 1);
    c.style.setProperty('--ry', ((px - 0.5) * 7).toFixed(2) + 'deg');
    c.style.setProperty('--rx', ((0.5 - py) * 5).toFixed(2) + 'deg');
  });
  board.addEventListener('pointerleave', resetHover);
  board.addEventListener('dragstart', (e) => e.preventDefault());

  // ---------- starting a drag ----------
  board.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || pending) return;
    // Grabbing a ticket while the previous one is still settling: let the previous one land now.
    if (st) { if (st.settling) land(); else return; }
    const card = e.target.closest?.('.kcard.movable');
    if (!card) return;
    resetHover();
    pending = { card, pid: e.pointerId, x: e.clientX, y: e.clientY, cx: e.clientX, cy: e.clientY, touch: e.pointerType !== 'mouse', timer: 0 };
    // On touch a drag starts after a short press, so the board can still be scrolled with a swipe.
    if (pending.touch) pending.timer = setTimeout(() => pending && begin(pending.cx, pending.cy), 260);
    window.addEventListener('pointermove', onMove, { passive: false });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKey);
  });

  function removeListeners() {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onCancel);
    window.removeEventListener('keydown', onKey);
  }

  function onMove(e) {
    // A mouse button released outside the window (dragging up or left past the edge) never reaches the page as
    // "pointerup". A move with no button pressed means the drag is over.
    if (e.pointerType === 'mouse' && e.buttons === 0 && (st || pending)) {
      if (pending) return onUp();
      if (!st.settling) release();
      return;
    }
    if (pending) {
      pending.cx = e.clientX;
      pending.cy = e.clientY;
      const moved = Math.hypot(e.clientX - pending.x, e.clientY - pending.y);
      if (pending.touch) {
        if (moved > 10) { clearTimeout(pending.timer); pending = null; removeListeners(); } // it is a scroll, not a drag
      } else if (moved > 4) begin(e.clientX, e.clientY);
      return;
    }
    if (!st) return;
    e.preventDefault();
    st.px = e.clientX;
    st.py = e.clientY;
    st.tx = st.px - st.ox;
    st.ty = st.py - st.oy;
  }

  const onUp = () => {
    if (pending) { clearTimeout(pending.timer); pending = null; removeListeners(); return; }
    if (st && !st.settling) release();
  };
  const onCancel = () => {
    if (pending) { clearTimeout(pending.timer); pending = null; removeListeners(); return; }
    if (st && !st.settling) { st.col = null; release(); }
  };
  const onLost = () => { if (st && !st.settling) { st.col = null; release(); } };
  const onHidden = () => {
    if (!document.hidden || !st) return;
    // Animation frames stop in a hidden tab, so finish the drag right away.
    if (!st.settling) { st.col = null; release(); }
    land();
  };
  // Any new press while a ticket is still held means something was missed: put it down first.
  const onStrayDown = () => { if (st && !st.settling) { st.col = null; release(); } };
  const onKey = (e) => {
    if (e.key === 'Escape' && st && !st.settling) { st.col = null; release(); }
  };

  function begin(px, py) {
    const card = pending.card;
    const pid = pending.pid;
    clearTimeout(pending.timer);
    pending = null;
    if (!card.isConnected || !card.parentElement) { removeListeners(); return; }
    const r = card.getBoundingClientRect();
    const rz0 = parseFloat(card.style.getPropertyValue('--rz')) || 0;
    const ph = document.createElement('div');
    ph.className = 'kslot';
    ph.style.height = r.height + 'px';
    card.before(ph);
    const home = card.closest('.kcol').dataset.status;
    st = {
      card, ph, pid, id: Number(card.dataset.id), home, col: null, w: r.width, h: r.height,
      ox: px - r.left, oy: py - r.top, x: r.left, y: r.top, vx: 0, vy: 0, tx: r.left, ty: r.top, px, py,
      lift: 0, rx: 0, ry: 0, rz: rz0, rz0, last: performance.now(), settling: false, settleAt: 0, raf: 0,
      homeNext: card.nextElementSibling, cols: [], reacts: new WeakMap(), others: [], dirty: true,
    };
    // A running animation (a slide after a previous drop, the landing dip) would override the transform below and
    // draw the held ticket in the corner of the screen, so it has to be stopped first.
    card.getAnimations().forEach((a) => a.cancel());
    card.classList.remove('landing');
    card.classList.add('held');
    card.style.width = r.width + 'px';
    card.style.transform = `perspective(${PERSPECTIVE}px) translate3d(${r.left}px, ${r.top}px, 0)`;
    document.body.append(card);
    board.classList.add('is-dragging');
    st.hand = createHand();
    document.body.classList.add('carrying');
    // Keep receiving the pointer even when it leaves the window.
    try { document.documentElement.setPointerCapture(st.pid); } catch {}
    window.addEventListener('lostpointercapture', onLost);
    window.addEventListener('blur', onLost);
    document.addEventListener('visibilitychange', onHidden);
    window.addEventListener('pointerdown', onStrayDown, true);
    st.cols = [...board.querySelectorAll('.kcol')].map((el) => ({ el, status: el.dataset.status, list: el.querySelector('.klist') }));
    board.addEventListener('scroll', markDirty, { passive: true });
    window.addEventListener('scroll', markDirty, { passive: true });
    setTarget(st.cols.find((c) => c.status === home));
    st.raf = requestAnimationFrame(frame);
  }

  const markDirty = () => { if (st) st.dirty = true; };

  // ---------- where would it land? ----------
  function colAt(px, py) {
    const b = board.getBoundingClientRect();
    if (py < b.top - 50 || py > b.bottom + 50 || px < b.left - 30 || px > b.right + 30) return null;
    let best = null, bd = Infinity;
    for (const c of st.cols) {
      const r = c.el.getBoundingClientRect();
      const d = px < r.left ? r.left - px : px > r.right ? px - r.right : 0;
      if (d < bd) { bd = d; best = c; }
    }
    return best;
  }

  // Moves the recessed slot into `col`, sliding the tickets around it (FLIP).
  function setTarget(col) {
    if (st.col === col && st.ph.isConnected) return;
    const prev = st.col;
    st.col = col;
    const cards = [...board.querySelectorAll('.kcard:not(.held)')];
    const before = new Map(cards.map((c) => [c, c.getBoundingClientRect()]));
    board.querySelectorAll('.kcol.over').forEach((c) => c.classList.remove('over'));
    // Dropping into its own column, or outside the board, means "put it back where it was".
    if (!col || col.status === st.home) {
      const home = st.cols.find((c) => c.status === st.home).list;
      if (st.homeNext && st.homeNext.isConnected) st.homeNext.before(st.ph);
      else home.append(st.ph);
      if (col) col.el.classList.add('over');
    } else {
      const bid = beforeId(st.id, col.status);
      const ref = bid != null ? col.list.querySelector(`.kcard[data-id="${bid}"]`) : null;
      col.list.querySelector('.kempty')?.classList.add('hide');
      if (ref) ref.before(st.ph);
      else col.list.append(st.ph);
      col.el.classList.add('over');
    }
    st.ph.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160 });
    for (const c of cards) {
      const a = before.get(c), b = c.getBoundingClientRect();
      const dx = a.left - b.left, dy = a.top - b.top;
      if (Math.abs(dx) + Math.abs(dy) < 1) continue;
      c.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: reduce ? 1 : 260, easing: EASE });
    }
    st.dirty = true;
    void prev;
  }

  // ---------- the physics loop ----------
  function frame(now) {
    if (!st) return;
    try { step(now); } catch (err) { console.error(err); if (st) { st.col = null; st.settling = true; land(); } }
  }

  function step(now) {
    const dt = clamp((now - st.last) / 1000, 0.001, 0.032);
    st.last = now;

    if (st.settling) {
      const r = st.ph.getBoundingClientRect();
      st.tx = r.left;
      st.ty = r.top;
    } else {
      // Scroll the board sideways when the pointer is held near its edge.
      const b = board.getBoundingClientRect();
      const edge = 70;
      if (board.scrollWidth > board.clientWidth) {
        if (st.px > b.right - edge) board.scrollLeft += clamp((st.px - (b.right - edge)) / 4, 0, 18);
        else if (st.px < b.left + edge) board.scrollLeft -= clamp((b.left + edge - st.px) / 4, 0, 18);
      }
    }

    // Damped spring toward the target (slightly under-damped, so it overshoots a touch and settles).
    const k = 420, c = 2 * Math.sqrt(k) * 0.8;
    if (reduce) { st.x = st.tx; st.y = st.ty; st.vx = st.vy = 0; }
    else {
      st.vx += (k * (st.tx - st.x) - c * st.vx) * dt;
      st.vy += (k * (st.ty - st.y) - c * st.vy) * dt;
      st.x += st.vx * dt;
      st.y += st.vy * dt;
    }
    const ease = (rate) => 1 - Math.exp(-dt * rate);
    st.lift += ((st.settling ? 0 : 1) - st.lift) * ease(14);
    // It leans into the direction it is moving, and its top edge comes toward the viewer while held.
    const trz = reduce ? st.rz0 : st.rz0 + clamp(st.vx / 60, -9, 9);
    const try_ = reduce ? 0 : clamp(st.vx / 85, -9, 9);
    const trx = reduce ? 0 : clamp(-st.vy / 95, -7, 7) - 4 * st.lift;
    st.rz += (trz - st.rz) * ease(12);
    st.ry += (try_ - st.ry) * ease(12);
    st.rx += (trx - st.rx) * ease(12);
    const s = 1 + 0.05 * st.lift;
    const el = st.card;
    el.style.transform = `perspective(${PERSPECTIVE}px) translate3d(${st.x.toFixed(2)}px, ${st.y.toFixed(2)}px, 0) rotateX(${st.rx.toFixed(2)}deg) rotateY(${st.ry.toFixed(2)}deg) rotateZ(${st.rz.toFixed(2)}deg) scale(${s.toFixed(4)})`;
    el.style.setProperty('--lift', st.lift.toFixed(3));
    // The side that turns away from the light darkens, like paper bending under the hand.
    el.style.setProperty('--bl', clamp(-st.ry / 9, 0, 1).toFixed(2));
    el.style.setProperty('--br', clamp(st.ry / 9, 0, 1).toFixed(2));

    if (st.hand) {
      // the pinch point: the right edge of the ticket, where it was grabbed, turned with the ticket
      const ly = clamp(st.oy, st.h * 0.22, st.h * 0.78) - st.h / 2, lx = st.w / 2;
      const a = (st.rz * Math.PI) / 180, c = Math.cos(a), sn = Math.sin(a);
      st.hand.follow(st.x + st.w / 2 + (lx * c - ly * sn) * s, st.y + st.h / 2 + (lx * sn + ly * c) * s, st.rz, st.lift);
    }
    if (!st.settling) {
      const col = colAt(st.px, st.py);
      if (col !== st.col) setTarget(col);
    }
    if (!lite) react(dt);

    if (st.settling) {
      const err = Math.hypot(st.tx - st.x, st.ty - st.y);
      const speed = Math.hypot(st.vx, st.vy);
      if ((err < 1.2 && speed < 25 && st.lift < 0.04) || now > st.settleAt) return land();
    }
    st.raf = requestAnimationFrame(frame);
  }

  // Tickets near the held one are pushed away and lean, then ease back.
  function react(dt) {
    if (st.dirty) {
      st.others = [...board.querySelectorAll('.kcard:not(.held)')].map((el) => {
        const r = el.getBoundingClientRect();
        return { el, cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
      });
      st.dirty = false;
    }
    const hx = st.x + st.w / 2, hy = st.y + st.h / 2, R = 240;
    const f = 1 - Math.exp(-dt * 12);
    for (const o of st.others) {
      const dx = o.cx - hx, dy = o.cy - hy, d = Math.hypot(dx, dy) || 1;
      const s = d < R && !st.settling ? (1 - d / R) ** 2 : 0;
      const cur = st.reacts.get(o.el) || { nx: 0, ny: 0, ry: 0, tz: 0 };
      cur.nx += ((dx / d) * s * 9 - cur.nx) * f;
      cur.ny += ((dy / d) * s * 6 - cur.ny) * f;
      cur.ry += ((dx / d) * s * -5 - cur.ry) * f;
      cur.tz += (-s * 14 - cur.tz) * f;
      st.reacts.set(o.el, cur);
      if (s === 0 && Math.abs(cur.nx) + Math.abs(cur.ny) + Math.abs(cur.tz) < 0.05) {
        if (o.el.style.getPropertyValue('--nx')) for (const p of ['--nx', '--ny', '--ry', '--tz']) o.el.style.removeProperty(p);
      } else {
        o.el.style.setProperty('--nx', cur.nx.toFixed(2) + 'px');
        o.el.style.setProperty('--ny', cur.ny.toFixed(2) + 'px');
        o.el.style.setProperty('--ry', cur.ry.toFixed(2) + 'deg');
        o.el.style.setProperty('--tz', cur.tz.toFixed(2) + 'px');
      }
    }
  }

  // ---------- releasing ----------
  function release() {
    st.settling = true;
    st.settleAt = performance.now() + 700;
    removeListeners();
    // The click that follows a drag must not open the ticket.
    const stop = (ev) => { ev.stopPropagation(); ev.preventDefault(); };
    window.addEventListener('click', stop, { capture: true, once: true });
    setTimeout(() => window.removeEventListener('click', stop, { capture: true }), 80);
  }

  function land() {
    const { card, ph, id, col, home } = st;
    const commit = col && col.status !== home && ph.isConnected;
    cancelAnimationFrame(st.raf);
    try { document.documentElement.releasePointerCapture(st.pid); } catch {}
    window.removeEventListener('lostpointercapture', onLost);
    window.removeEventListener('blur', onLost);
    document.removeEventListener('visibilitychange', onHidden);
    window.removeEventListener('pointerdown', onStrayDown, true);
    board.removeEventListener('scroll', markDirty);
    window.removeEventListener('scroll', markDirty);
    board.classList.remove('is-dragging');
    document.body.classList.remove('carrying');
    st.hand?.release();
    for (const o of st.others) for (const p of ['--nx', '--ny', '--ry', '--tz']) o.el.style.removeProperty(p);
    board.querySelectorAll('.kcol.over').forEach((c) => c.classList.remove('over'));
    st = null;
    if (commit) {
      card.remove();
      ph.remove();
      onDrop(id, col.status);
    } else if (ph.isConnected) {
      card.classList.remove('held');
      for (const p of ['transform', 'width', '--lift', '--bl', '--br']) card.style.removeProperty(p);
      ph.replaceWith(card);
      landFx(card);
    } else {
      // The board was redrawn under the held ticket: never leave it floating, let the board rebuild itself.
      card.remove();
      onIdle?.(true);
      return;
    }
    onIdle?.(false);
  }
  return { busy: () => !!st };
}

// The landing: the ticket drops the last few pixels with a small bounce, and its neighbours dip with its weight.
export function landFx(card) {
  if (!card || reduce) return;
  card.classList.add('landing');
  card.addEventListener('animationend', () => card.classList.remove('landing'), { once: true });
  const list = card.parentElement;
  if (!list) return;
  for (const n of list.querySelectorAll('.kcard')) {
    if (n === card) continue;
    n.animate([{ transform: 'translateY(0)' }, { transform: 'translateY(2.5px)', offset: 0.35 }, { transform: 'translateY(0)' }], { duration: 300, easing: 'ease-out' });
  }
}

// Opening a ticket: it is lifted toward the viewer before the detail page takes over.
export function liftThenGo(card, href) {
  if (reduce || !card) { location.hash = href; return; }
  const a = card.animate(
    [{ transform: 'none' }, { transform: `perspective(${PERSPECTIVE}px) translate3d(0, -6px, 40px) rotateX(-6deg) scale(1.07)` }],
    { duration: 150, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'forwards' },
  );
  card.style.setProperty('--lift', '1');
  const go = () => { location.hash = href; };
  a.onfinish = go;
  setTimeout(go, 260);
}
