#!/usr/bin/env python3
"""Generates the tileable overlay textures in public/img (desk grain, paper fibre).
They are alpha overlays (light and dark specks over transparency), so CSS can lay them over any colour.
Run: python3 tools/render-textures.py   (needs numpy and Pillow)"""
import os
import numpy as np
from PIL import Image

out = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'public', 'img')
rng = np.random.default_rng(7)

def tile_noise(n, lo, hi):
    """Periodic band-limited noise: random spectrum between two radii, so it tiles seamlessly."""
    f = np.fft.fftfreq(n)[:, None] ** 2 + np.fft.fftfreq(n)[None, :] ** 2
    r = np.sqrt(f) * n
    mask = ((r >= lo) & (r <= hi)).astype(float)
    spec = (rng.normal(size=(n, n)) + 1j * rng.normal(size=(n, n))) * mask
    a = np.fft.ifft2(spec).real
    return (a - a.mean()) / (a.std() + 1e-9)

def overlay(v, light_a, dark_a):
    """v in sigma units -> RGBA: light specks where v>0, dark where v<0."""
    rgba = np.zeros(v.shape + (4,), np.uint8)
    pos = np.clip(v, 0, 3) / 3; neg = np.clip(-v, 0, 3) / 3
    rgba[..., :3] = np.where(v[..., None] > 0, 255, 0)
    rgba[..., 3] = (np.where(v > 0, pos * light_a, neg * dark_a) * 255).astype(np.uint8)
    return Image.fromarray(rgba, 'RGBA')

# desk: leather-like grain (fine pebbles + a slow mottling)
n = 256
v = 0.65 * tile_noise(n, 50, 90) + 0.35 * tile_noise(n, 3, 12)
overlay(v, 0.09, 0.22).save(os.path.join(out, 'desk.webp'), quality=70, method=6)

# paper: long fibres (stretched noise) and fine tooth
n = 256
fine = tile_noise(n, 50, 110)
fib = tile_noise(n, 3, 40)
fib = np.roll(fib, 1, axis=0) * 0.5 + fib * 0.5
v = 0.6 * fine + 0.4 * fib
overlay(v, 0.10, 0.07).save(os.path.join(out, 'paper.webp'), quality=70, method=6)
print('ok')
