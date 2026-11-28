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
  let x = innerWidth * 0.2, y = -60, tx = x, ty = y, raf = 0;
  const frame = () => {
    raf = 0;
    x += (tx - x) * 0.1;
    y += (ty - y) * 0.1;
    el.style.setProperty('--lx', x.toFixed(0) + 'px');
    el.style.setProperty('--ly', y.toFixed(0) + 'px');
    el.style.setProperty('--px', ((x / innerWidth) * 2 - 1).toFixed(3));
    el.style.setProperty('--py', ((y / innerHeight) * 2 - 1).toFixed(3));
    if (Math.abs(tx - x) + Math.abs(ty - y) > 0.5) raf = requestAnimationFrame(frame);
  };
  addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch') return;
    tx = e.clientX; ty = e.clientY;
    if (!raf) raf = requestAnimationFrame(frame);
  }, { passive: true });
}
