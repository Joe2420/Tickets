// The desk lamp for the whole application: one fixed layer behind everything.
// A pool of light follows the pointer with inertia and the grid on the desk shifts at its own depth.
// Only this one element's variables change, so the rest of the page is never restyled.
// Static (lit from the top left) on reduced motion and on weak machines.
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const weak = (navigator.hardwareConcurrency || 4) <= 2;

export function startLamp() {
  if (document.querySelector('.lamp')) return;
  const el = document.createElement('div');
  el.className = 'lamp';
  el.setAttribute('aria-hidden', 'true');
  document.body.prepend(el);
  if (reduce || weak) return;
  const motes = startMotes(el);
  let x = innerWidth * 0.2, y = -60, tx = x, ty = y, raf = 0;
  const frame = () => {
    raf = 0;
    x += (tx - x) * 0.1;
    y += (ty - y) * 0.1;
    el.style.setProperty('--lx', x.toFixed(0) + 'px');
    el.style.setProperty('--ly', y.toFixed(0) + 'px');
    el.style.setProperty('--px', ((x / innerWidth) * 2 - 1).toFixed(3));
    el.style.setProperty('--py', ((y / innerHeight) * 2 - 1).toFixed(3));
    motes.light(x, y);
    if (Math.abs(tx - x) + Math.abs(ty - y) > 0.5) raf = requestAnimationFrame(frame);
  };
  addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch') return;
    tx = e.clientX; ty = e.clientY;
    if (!raf) raf = requestAnimationFrame(frame);
  }, { passive: true });
}

// Dust in the beam: a few dozen specks drift slowly and are only visible where the lamp lights them.
function startMotes(host) {
  const cv = document.createElement('canvas');
  cv.style.cssText = 'position:absolute;inset:0;width:100%;height:100%';
  host.append(cv);
  const g = cv.getContext('2d');
  let w = 0, h = 0, lx = innerWidth * 0.2, ly = -60, raf = 0, last = 0;
  const fit = () => { w = cv.width = Math.ceil(innerWidth / 1.5); h = cv.height = Math.ceil(innerHeight / 1.5); };
  fit();
  addEventListener('resize', fit);
  const P = Array.from({ length: 44 }, () => ({ x: Math.random(), y: Math.random(), r: 0.6 + Math.random() * 1.5, vx: (Math.random() - 0.5) * 0.004, vy: 0.002 + Math.random() * 0.006, ph: Math.random() * 6.28 }));
  const frame = (t) => {
    raf = requestAnimationFrame(frame);
    if (t - last < 33) return; // ~30 fps is plenty for drifting dust
    const dt = Math.min((t - last) / 1000, 0.1); last = t;
    g.clearRect(0, 0, w, h);
    for (const p of P) {
      p.x += (p.vx + Math.sin(t / 3000 + p.ph) * 0.0015) * dt * 8;
      p.y += p.vy * dt * 8;
      if (p.y > 1.05) { p.y = -0.05; p.x = Math.random(); }
      if (p.x < -0.05) p.x = 1.05; else if (p.x > 1.05) p.x = -0.05;
      const dx = p.x * w - lx / 1.5, dy = p.y * h - ly / 1.5, d = Math.hypot(dx, dy);
      const a = Math.max(0, 1 - d / 320) ** 1.6 * (0.55 + 0.45 * Math.sin(t / 900 + p.ph));
      if (a < 0.02) continue;
      g.fillStyle = `rgba(255, 240, 215, ${(a * 0.7).toFixed(3)})`;
      g.beginPath(); g.arc(p.x * w, p.y * h, p.r, 0, 6.283); g.fill();
    }
  };
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { cancelAnimationFrame(raf); raf = 0; } else if (!raf) raf = requestAnimationFrame(frame);
  });
  raf = requestAnimationFrame(frame);
  return { light(x, y) { lx = x; ly = y; } };
}
