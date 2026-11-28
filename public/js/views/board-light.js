// The lamp. A single light source follows the pointer (with inertia) across the workbench:
//  - the desk shows a pool of light and its texture layers shift at different depths (parallax),
//  - every ticket's shadow falls away from the lamp and its surface catches a highlight facing it,
//  - the trays' inner edges shift with it.
// All of it is cosmetic. It switches itself off on reduced motion, on weak machines, and if frames get slow.

const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const weak = (navigator.hardwareConcurrency || 4) <= 2;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export function enableLight(board) {
  if (reduce || weak) return () => {};
  let lx = 0, ly = 0, tx = 0, ty = 0, rest = true;
  let raf = 0, cards = [], dirty = true, perCard = true, slow = 0, last = 0, frames = 0, alive = true;
  const seen = new WeakMap();

  const home = () => {
    const b = board.getBoundingClientRect();
    return { x: b.left + b.width * 0.16, y: b.top - 40 };
  };
  const h = home();
  lx = tx = h.x; ly = ty = h.y;

  function measure() {
    cards = [...board.querySelectorAll('.kcard:not(.held)')].map((el) => {
      const r = el.getBoundingClientRect();
      return { el, cx: r.left + r.width / 2, cy: r.top + r.height / 2, left: r.left, top: r.top, w: r.width, h: r.height };
    });
    dirty = false;
  }

  function light(el, r) {
    const dx = r.cx - lx, dy = r.cy - ly, d = Math.hypot(dx, dy) || 1;
    const k = 1.2 + clamp(d / 700, 0, 1) * 4.5;
    const sx = Math.round(clamp((dx / d) * k, -6, 6) * 2) / 2;
    const sy = Math.round(clamp((dy / d) * k + 3, -1, 9) * 2) / 2;
    const hl = Math.round(clamp(1.1 - d / 650, 0.12, 1) * 20) / 20;
    const mx = Math.round(clamp(((lx - r.left) / r.w) * 100, -40, 140));
    const my = Math.round(clamp(((ly - r.top) / r.h) * 100, -60, 160));
    const prev = seen.get(el);
    if (prev && prev.sx === sx && prev.sy === sy && prev.hl === hl && Math.abs(prev.mx - mx) < 2 && Math.abs(prev.my - my) < 2) return;
    seen.set(el, { sx, sy, hl, mx, my });
    const st = el.style;
    st.setProperty('--sx', sx + 'px'); st.setProperty('--sy', sy + 'px'); st.setProperty('--hl', hl);
    st.setProperty('--mx', mx + '%'); st.setProperty('--my', my + '%');
  }

  function frame(now) {
    raf = 0;
    if (!alive) return;
    // Self-protection: if frames are consistently slow, drop the per-ticket lighting and keep the desk.
    if (last) { slow = now - last > 26 ? slow + 1 : Math.max(0, slow - 1); if (slow > 40 && perCard) { perCard = false; clearCards(); } }
    last = now;
    const f = 0.12;
    lx += (tx - lx) * f; ly += (ty - ly) * f;
    const moving = Math.abs(tx - lx) + Math.abs(ty - ly) > 0.4;
    const b = board.getBoundingClientRect();
    board.style.setProperty('--lx', (lx - b.left).toFixed(0) + 'px');
    board.style.setProperty('--ly', (ly - b.top).toFixed(0) + 'px');
    board.style.setProperty('--px', clamp((lx - (b.left + b.width / 2)) / (b.width / 2), -1.2, 1.2).toFixed(3));
    board.style.setProperty('--py', clamp((ly - (b.top + b.height / 2)) / (b.height / 2), -1.2, 1.2).toFixed(3));
    if (perCard) {
      if (dirty || (board.classList.contains('is-dragging') && ++frames % 8 === 0)) measure();
      for (const r of cards) light(r.el, r);
      const held = document.querySelector('.kcard.held');
      if (held) {
        const r = held.getBoundingClientRect();
        light(held, { cx: r.left + r.width / 2, cy: r.top + r.height / 2, left: r.left, top: r.top, w: r.width, h: r.height });
      }
    }
    if (moving || board.classList.contains('is-dragging')) raf = requestAnimationFrame(frame);
  }
  const kick = () => { if (!raf && alive) raf = requestAnimationFrame(frame); };

  function clearCards() {
    for (const r of cards) for (const p of ['--sx', '--sy', '--hl', '--mx', '--my']) r.el.style.removeProperty(p);
  }

  const onMove = (e) => {
    if (!board.isConnected) return dispose(); // the page was left: clean up after ourselves
    if (e.pointerType === 'touch') return;
    const b = board.getBoundingClientRect();
    const inside = e.clientX > b.left - 80 && e.clientX < b.right + 80 && e.clientY > b.top - 120 && e.clientY < b.bottom + 80;
    if (inside) { tx = e.clientX; ty = e.clientY; rest = false; } else if (!rest) { const hm = home(); tx = hm.x; ty = hm.y; rest = true; }
    kick();
  };
  const onDirty = () => { dirty = true; kick(); };
  window.addEventListener('pointermove', onMove, { passive: true });
  window.addEventListener('resize', onDirty);
  board.addEventListener('scroll', onDirty, { passive: true });
  const mo = new MutationObserver(onDirty);
  mo.observe(board, { childList: true, subtree: true });
  kick();

  function dispose() {
    alive = false;
    cancelAnimationFrame(raf);
    mo.disconnect();
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('resize', onDirty);
  }
  return dispose;
}
