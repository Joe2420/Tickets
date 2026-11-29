// The hand that carries a ticket.
// The sprites in /img are real 3D renders (tools/render-hand.py), lit from the same lamp as the desk, in two layers:
// the part above the paper and the part below it (the thumb goes under the card). The card is drawn between them,
// so the paper really sits between index finger and thumb.
// Frames 0..4 go from open to pinching. The hand reaches in from the bottom right, closes on the right edge of
// the ticket, follows it while it is carried, and opens and withdraws when it is put down.
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

const SIZE = 560, FRAMES = 5, ANCHOR = [108.9, 77.8], SCALE = 0.74;
const W = SIZE * SCALE;
const DIR = [0.6, 0.8];          // direction the arm comes from, on screen
const REACH = 240;               // px the hand travels when it comes in or leaves

let ready = false, loading = false;
function preload() {
  if (ready || loading || reduce) return;
  loading = true;
  let n = 0;
  for (const f of ['hand-over', 'hand-under']) {
    const img = new Image();
    img.onload = img.onerror = () => { if (++n === 2) ready = true; };
    img.src = `/img/${f}.webp`;
  }
}
export const prepareHand = preload;

function layer(name, z) {
  const el = document.createElement('div');
  el.className = 'hand hand-' + name;
  el.style.cssText = `width:${W}px;height:${W}px;z-index:${z};background-image:url(/img/hand-${name}.webp);background-size:${W * FRAMES}px ${W}px;transform-origin:${ANCHOR[0] * SCALE}px ${ANCHOR[1] * SCALE}px;`;
  el.setAttribute('aria-hidden', 'true');
  return el;
}

const ease = (t) => 1 - Math.pow(1 - t, 3);

export function createHand() {
  if (!ready || reduce) return null;
  const under = layer('under', 79), over = layer('over', 81);
  document.body.append(under, over);
  let px = 0, py = 0, rot = 0, lift = 0;
  let phase = 'in', t0 = performance.now(), raf = 0, gone = false;

  const draw = (reach, pinch, alpha) => {
    const frame = Math.round(pinch * (FRAMES - 1));
    const x = px - ANCHOR[0] * SCALE + DIR[0] * REACH * reach;
    const y = py - ANCHOR[1] * SCALE + DIR[1] * REACH * reach;
    for (const el of [under, over]) {
      el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) rotate(${rot.toFixed(2)}deg)`;
      el.style.backgroundPositionX = `${-frame * W}px`;
      el.style.opacity = alpha;
    }
    over.style.filter = `drop-shadow(${(4 + lift * 7).toFixed(1)}px ${(8 + lift * 14).toFixed(1)}px ${(6 + lift * 10).toFixed(1)}px rgba(0, 0, 0, ${(0.32 + lift * 0.18).toFixed(2)}))`;
  };

  // phases: in (reach, 150 ms) -> close (110 ms) -> hold -> open (90 ms) -> out (210 ms)
  const state = () => {
    const t = performance.now() - t0;
    if (phase === 'in') {
      if (t < 150) return [1 - ease(t / 150), 0, 1];
      if (t < 260) return [0, ease((t - 150) / 110), 1];
      return [0, 1, 1];
    }
    if (phase === 'out') {
      if (t < 90) return [0, 1 - ease(t / 90), 1];
      if (t < 300) { const k = ease((t - 90) / 210); return [k, 0, 1 - k]; }
      return null;
    }
    return [0, 1, 1];
  };

  const tick = () => {
    raf = 0;
    const s = state();
    if (!s) return dispose();
    draw(s[0], s[1], s[2]);
    raf = requestAnimationFrame(tick);
  };
  function dispose() { gone = true; cancelAnimationFrame(raf); under.remove(); over.remove(); }
  draw(1, 0, 1);
  raf = requestAnimationFrame(tick);

  return {
    // pinch point on screen, the ticket's tilt and how far it is lifted (0..1)
    follow(x, y, rotation, l) {
      if (gone) return;
      px = x; py = y; rot = rotation; lift = l;
      if (phase === 'in') { const s = state(); if (s) draw(s[0], s[1], s[2]); }
    },
    release() {
      if (gone || phase === 'out') return;
      phase = 'out'; t0 = performance.now();
      if (!raf) raf = requestAnimationFrame(tick);
    },
    cancel: dispose,
  };
}
