#!/usr/bin/env python3
"""Renders the hand sprites used by the board (public/img/hand-*.webp).

A small signed-distance-field ray marcher: the hand is built from tapered capsules and ellipsoids (smooth-unioned),
lit by the same lamp direction as the desk (top left), with ambient occlusion, soft shadows and a touch of
subsurface scattering. The output is split in two layers at the card plane (z = 0):
  hand-over  : everything above the card (drawn on top of the card)
  hand-under : everything below it (drawn beneath the card, so the thumb really goes under the paper)
Each sheet holds 5 frames, from open (0) to pinching (4). Run:  python3 tools/render-hand.py [size]
Needs numpy and Pillow. The sprites are committed; this script only exists so they can be re-rendered.
"""
import sys, time
import numpy as np
from PIL import Image

SIZE = int(sys.argv[1]) if len(sys.argv) > 1 else 560
FRAMES = 5
FIELD = (-70.0, 290.0, -310.0, 50.0)   # mm: xmin, xmax, ymin, ymax covered by the sprite
SKIN = np.array([0.80, 0.585, 0.47], np.float32)
NAIL = np.array([0.93, 0.74, 0.69], np.float32)
CUFF = np.array([0.105, 0.14, 0.18], np.float32)
LAMP = np.array([-0.45, 0.55, 0.70], np.float32); LAMP /= np.linalg.norm(LAMP)
f32 = np.float32
V = lambda *a: np.array(a, f32)
def unit(v): return v / np.linalg.norm(v)

# ---------- hand frame ----------
af = unit(V(-0.60, 0.80, 0.0))
A = unit(V(af[0] * 0.95, af[1] * 0.95, -0.30))          # forward: wrist -> fingertips, sloping down to the card
N_ = unit(V(0, 0, 1) - A * A[2])                        # dorsal normal (towards the viewer)
L_ = unit(np.cross(N_, A))                              # thumb side (right hand, palm down)
P = V(0, 0, 0)                                          # the pinch point, on the card edge

def at(w, u, v, n): return w + A * u + L_ * v + N_ * n

def two_bone(base, tip, l1, l2, pole):
    d = tip - base; dist = float(np.linalg.norm(d)); dist = min(dist, l1 + l2 - 1e-3); dirv = unit(d)
    a = (l1 * l1 - l2 * l2 + dist * dist) / (2 * dist); h = np.sqrt(max(l1 * l1 - a * a, 0))
    pv = pole - dirv * np.dot(pole, dirv); pv = unit(pv)
    return base + dirv * a + pv * h

def fabrik(chain, lens, tip, base, iters=24):
    c = [p.copy() for p in chain]
    for _ in range(iters):
        c[-1] = tip.copy()
        for i in range(len(c) - 2, -1, -1): c[i] = c[i + 1] + unit(c[i] - c[i + 1]) * lens[i]
        c[0] = base.copy()
        for i in range(1, len(c)): c[i] = c[i - 1] + unit(c[i] - c[i - 1]) * lens[i - 1]
    return c

def build(s):
    """s: 0 = open, 1 = pinching. Returns the primitives."""
    prims = []   # (kind, params..., material)   kinds: cap (A,B,ra,rb), ell (C,radii), cyl handled as cap
    skin = []
    wr = P - A * 152 - L_ * 2 + N_ * 22
    wr[2] += 0
    # palm, wrist, forearm
    skin.append(('ell', wr + A * 52 + N_ * 4, V(50, 42, 14), 'palm'))
    skin.append(('cap', wr + A * 8, wr - A * 30, 33, 31))
    skin.append(('cap', wr - A * 25, wr - A * 300, 31, 42))
    # thenar mound
    skin.append(('ell', at(wr, 36, 36, -4), V(34, 24, 17), 'thenar'))
    # fingers: knuckle bases
    kn = {'index': at(wr, 92, 31, 5), 'middle': at(wr, 97, 10.5, 6), 'ring': at(wr, 93, -10, 5), 'pinky': at(wr, 83, -29, 2)}
    rad = {'index': (10.5, 9.5, 8.4, 7.4), 'middle': (11, 10, 8.8, 7.8), 'ring': (10, 9, 8, 7), 'pinky': (8.8, 8, 7, 6.2)}
    for name, k in kn.items(): skin.append(('sph', k, rad[name][0] + 0.8))
    # index: reaches the card, tip above the plane
    open_lat = 0.0
    ti = P + V(-14, 3, 0) + V(0, 0, 7) + (1 - s) * (A * -22 + N_ * 20 + V(6, -4, 0))
    k0 = kn['index']
    chain0 = [k0, k0 + A * 40 + N_ * 10, k0 + A * 62 + N_ * 6, ti]
    ch = fabrik(chain0, [45, 27, 21], ti, k0)
    skin += [('cap', ch[0], ch[1], rad['index'][0], rad['index'][1]), ('cap', ch[1], ch[2], rad['index'][1], rad['index'][2]), ('cap', ch[2], ch[3], rad['index'][2], rad['index'][3])]
    skin.append(('sph', ch[1], rad['index'][1] + 0.9)); skin.append(('sph', ch[2], rad['index'][2] + 0.6))
    index_tip = (ch[3], ch[2])
    # curled fingers
    for name, extra in (('middle', 0), ('ring', 0), ('pinky', 0)):
        k = kn[name]; r = rad[name]
        curl = 0.55 + 0.35 * s
        p1 = k + A * (36 - 8 * curl) - N_ * (18 + 14 * curl)
        p2 = p1 - A * (18 * curl) - N_ * (24 + 6 * curl)
        p3 = p2 - A * 20 - N_ * 8
        skin += [('cap', k, p1, r[0], r[1]), ('cap', p1, p2, r[1], r[2]), ('cap', p2, p3, r[2], r[3])]
    # thumb: comes from the thumb side and ends under the card, opposite the index
    cmc = at(wr, 36, 38, -8)
    tt = P + V(-12, -3, 0) + L_ * 11 + V(0, 0, -7) + (1 - s) * (L_ * 34 + A * -14 + N_ * -6)
    chain0 = [cmc, at(wr, 70, 62, -12), at(wr, 100, 58, -14), tt]
    th = fabrik(chain0, [52, 38, 30], tt, cmc)
    tr = (13.5, 12, 10.5, 9.5)
    skin += [('cap', th[0], th[1], tr[0], tr[1]), ('cap', th[1], th[2], tr[1], tr[2]), ('cap', th[2], th[3], tr[2], tr[3])]
    skin.append(('sph', th[1], tr[1] + 1.2))
    skin.append(('sph', th[2], tr[2] + 0.8))
    # nails (separate material, slightly proud of the skin)
    nails = []
    def nail(tip, prev, r_tip):
        u = unit(tip - prev); w0 = N_ - u * np.dot(N_, u); w = unit(w0); v = unit(np.cross(w, u))
        nails.append(('nail', tip - u * 8.5 + w * (r_tip - 1.0), u, v, w))
    nail(index_tip[0], index_tip[1], rad['index'][3])
    nail(th[3], th[2], tr[3])
    cuff = [('cap', wr - A * 92, wr - A * 700, 47, 62)]
    return skin, nails, cuff, th

def smin(a, b, k):
    h = np.maximum(k - np.abs(a - b), 0) / k
    return np.minimum(a, b) - h * h * k * 0.25

class Scene:
    def __init__(self, s):
        self.skin, self.nails, self.cuff, self.th = build(s)
        self.items = []
        for it in self.skin:
            self.items.append(it)
        self.nail_d = [(n[1], n[2], n[3], n[4]) for n in self.nails]

    def cap(self, p, a, b, ra, rb):
        ba = b - a; h = np.clip(((p - a) @ ba) / float(ba @ ba), 0, 1)
        r = ra + (rb - ra) * h
        q = p - (a[None, :] + h[:, None] * ba[None, :])
        return np.sqrt((q * q).sum(1)) - r

    def ell(self, p, c, r):
        q = (p - c[None, :]) / r[None, :]
        k0 = np.sqrt((q * q).sum(1)); return (k0 - 1.0) * float(r.min())

    def skin_d(self, p):
        d = None
        for it in self.items:
            if it[0] == 'cap': di = self.cap(p, it[1], it[2], it[3], it[4]); k = 7.0
            elif it[0] == 'sph': di = np.sqrt(((p - it[1][None, :]) ** 2).sum(1)) - it[2]; k = 6.0
            else:
                # ellipsoid in the hand frame
                q = p - it[1][None, :]
                loc = np.stack([q @ A, q @ L_, q @ N_], 1) / it[2][None, :]
                di = (np.sqrt((loc * loc).sum(1)) - 1.0) * float(it[2].min()); k = 18.0
            d = di if d is None else smin(d, di, k)
        return d

    def nail_dist(self, p):
        d = None
        for c, u, v, w in self.nail_d:
            q = p - c[None, :]
            loc = np.stack([q @ u, q @ v, q @ w], 1) / V(8.0, 5.8, 1.9)[None, :]
            di = (np.sqrt((loc * loc).sum(1)) - 1.0) * 1.9
            d = di if d is None else np.minimum(d, di)
        return d

    def cuff_d(self, p):
        a, b, ra, rb = self.cuff[0][1], self.cuff[0][2], self.cuff[0][3], self.cuff[0][4]
        return self.cap(p, a, b, ra, rb)

    def sdf(self, p):
        ds = self.skin_d(p); dn = self.nail_dist(p); dc = self.cuff_d(p)
        return np.minimum(np.minimum(ds, dn), dc), ds, dn, dc

def render(s):
    sc = Scene(s)
    x0, x1, y0, y1 = FIELD
    px = (x1 - x0) / SIZE
    xs = x0 + (np.arange(SIZE, dtype=f32) + 0.5) * px
    ys = y1 - (np.arange(SIZE, dtype=f32) + 0.5) * px
    X, Y = np.meshgrid(xs, ys)
    O = np.stack([X.ravel(), Y.ravel(), np.full(X.size, 180, f32)], 1)
    n = O.shape[0]
    t = np.zeros(n, f32); dmin = np.full(n, 1e9, f32); pmin = O.copy(); hit = np.zeros(n, bool); alive = np.ones(n, bool)
    for it in range(90):
        idx = np.nonzero(alive)[0]
        if idx.size == 0: break
        p = O[idx] + np.array([0, 0, -1], f32)[None, :] * t[idx, None]
        d, *_ = sc.sdf(p)
        better = d < dmin[idx]; dmin[idx[better]] = d[better]; pmin[idx[better]] = p[better]
        h = d < 0.05; hit[idx[h]] = True
        t[idx] += np.maximum(d, 0.05) * 0.95
        alive[idx[h]] = False
        alive[idx[t[idx] > 420]] = False
    edge = (~hit) & (dmin < px * 1.2)
    use = hit | edge
    ui = np.nonzero(use)[0]
    P0 = pmin[ui].copy()
    P0[hit[ui]] = (O[ui] + np.array([0, 0, -1], f32)[None, :] * t[ui, None])[hit[ui]]
    d0, ds, dn, dc = sc.sdf(P0)
    # normals
    e = 0.6
    def grad(p):
        g = np.zeros_like(p)
        for i in range(3):
            o = np.zeros(3, f32); o[i] = e
            g[:, i] = sc.sdf(p + o[None, :])[0] - sc.sdf(p - o[None, :])[0]
        return g / (2 * e)
    nrm = grad(P0); nrm /= np.linalg.norm(nrm, axis=1, keepdims=True) + 1e-6
    # materials
    mat_nail = (dn < ds + 0.15) & (dn < dc)
    mat_cuff = dc < np.minimum(ds, dn)
    # ambient occlusion
    ao = np.ones(len(ui), f32)
    for i, hh in enumerate((3, 7, 13, 22), 1):
        di = sc.sdf(P0 + nrm * hh)[0]
        ao -= np.clip(hh - di, 0, None) / hh * (0.5 ** i) * 1.6
    ao = np.clip(ao, 0.15, 1)
    # soft shadow towards the lamp
    sh = np.ones(len(ui), f32); tt = np.full(len(ui), 2.5, f32)
    for _ in range(28):
        pp = P0 + nrm * 0.8 + LAMP[None, :] * tt[:, None]
        d = sc.sdf(pp)[0]
        sh = np.minimum(sh, np.clip(9.0 * d / tt, 0, 1)); tt += np.clip(d, 2.0, 22)
    sh = np.clip(sh, 0, 1)
    nl = nrm @ LAMP
    wrap = np.clip((nl + 0.35) / 1.35, 0, 1)
    mott = 1 + 0.022 * (np.sin(P0[:, 0] * 0.043 + P0[:, 1] * 0.021) + 0.7 * np.sin(P0[:, 1] * 0.057 - P0[:, 0] * 0.031 + 1.3)) * (~mat_cuff)
    alb = np.where(mat_nail[:, None], NAIL[None, :], np.where(mat_cuff[:, None], CUFF[None, :], SKIN[None, :]))
    # skin variation: redder on the knuckles/fingertips, paler on the back of the hand
    tintr = np.clip(1 - np.abs(nl) * 1.2, 0, 1)
    sss = (V(0.9, 0.32, 0.22)[None, :] * (tintr * wrap * 0.22)[:, None]) * (~mat_cuff)[:, None]
    amb = (0.30 + 0.18 * nrm[:, 2])[:, None] * np.array([0.92, 0.97, 1.05], f32)[None, :]
    key = (wrap * sh)[:, None] * np.array([1.0, 0.96, 0.88], f32)[None, :] * 1.05
    col = alb * mott[:, None] * (amb * ao[:, None] + key) + sss
    hvec = unit(LAMP + V(0, 0, 1)); ndh = np.clip(nrm @ hvec, 0, 1)
    shin = np.where(mat_nail, 90, np.where(mat_cuff, 12, 22)); spw = np.where(mat_nail, 0.5, np.where(mat_cuff, 0.04, 0.07))
    col += (spw * (ndh ** shin) * sh)[:, None]
    rim = np.clip(1 - nrm[:, 2], 0, 1) ** 2.5
    col += rim[:, None] * 0.05 * np.array([0.8, 0.9, 1.0], f32)[None, :] * (~mat_cuff)[:, None]
    col = np.clip(col, 0, 1) ** (1 / 1.12)
    alpha = np.where(hit[ui], 1.0, np.clip(0.5 - dmin[ui] / px, 0, 1)).astype(f32)
    # layers split at the card plane
    below = P0[:, 2] < 0.0
    img = np.zeros((n, 4), f32); img[ui, :3] = col; img[ui, 3] = alpha
    over = img.copy(); under = img.copy()
    mb = np.zeros(n, bool); mb[ui] = below
    over[mb, 3] = 0; under[~mb, 3] = 0
    f = lambda a: Image.fromarray((a.reshape(SIZE, SIZE, 4) * 255).astype(np.uint8), 'RGBA')
    return f(over), f(under)

if __name__ == '__main__':
    import os
    out = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'public', 'img')
    os.makedirs(out, exist_ok=True)
    only = None if len(sys.argv) < 3 else int(sys.argv[2])
    ov = Image.new('RGBA', (SIZE * FRAMES, SIZE)); un = Image.new('RGBA', (SIZE * FRAMES, SIZE))
    for i in range(FRAMES):
        if only is not None and i != only: continue
        t0 = time.time(); a, b = render(i / (FRAMES - 1))
        ov.paste(a, (i * SIZE, 0)); un.paste(b, (i * SIZE, 0)); print('frame', i, round(time.time() - t0, 1), 's', flush=True)
    sp = os.environ.get('SCRATCH')
    if sp:
        comp = Image.new('RGBA', (SIZE * FRAMES, SIZE), (60, 70, 78, 255)); comp.alpha_composite(un); comp.alpha_composite(ov); comp.save(os.path.join(sp, 'hand-preview.png'))
    ov.save(os.path.join(out, 'hand-over.webp'), quality=88, method=6)
    un.save(os.path.join(out, 'hand-under.webp'), quality=88, method=6)
