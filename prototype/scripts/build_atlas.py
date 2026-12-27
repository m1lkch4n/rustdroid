#!/usr/bin/env python3
"""Rebuild src/assets/minecraft/grass_atlas.png from Pixel Perfection CE sources.

Sources (CC-BY-SA 4.0, see CREDITS.md): src/assets/minecraft/source/*.png
Derivative atlas (this script) is released under CC-BY-SA 4.0.
Layout: 48x16 RGB, three 16x16 tiles: top | side | dirt, NEAREST-sampled in GLSL.
"""

from pathlib import Path
import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "src" / "assets" / "minecraft" / "source"
OUT = ROOT / "src" / "assets" / "minecraft" / "grass_atlas.png"

# Horizon v8 contrast palettes (mossy emerald cap + warm dirt)
MOSS_TOP_DARK = (36, 78, 46)
MOSS_TOP_LIGHT = (104, 170, 104)
MOSS_SIDE_DARK = (30, 66, 40)
MOSS_SIDE_LIGHT = (104, 170, 98)
OVERLAY_DARK = (30, 66, 40)
OVERLAY_LIGHT = (112, 178, 104)


def load(name):
    return np.array(Image.open(SRC / name).convert("RGBA")).astype(np.float32)


def ramp(t, dark, light):
    d = np.array(dark, dtype=np.float32)
    l = np.array(light, dtype=np.float32)
    return d[None, None, :] + (l - d)[None, None, :] * t[:, :, None]


top = load("pp_grass_block_top.png")
g = top[:, :, :3].mean(axis=2)
t = np.clip((g - 108.0) / (153.0 - 108.0), 0, 1)
top_rgb = (
    ramp(t, MOSS_TOP_DARK, MOSS_TOP_LIGHT) + (top[:, :, :3] - g[:, :, None]) * 0.25
)
top_rgb = np.clip(top_rgb, 0, 255)

side = load("pp_grass_block_side.png")
ov = load("pp_grass_block_side_overlay.png")
r, gc, b = side[:, :, 0], side[:, :, 1], side[:, :, 2]
green_mask = (gc > r + 4) & (gc > b + 4)
lum = 0.299 * r + 0.587 * gc + 0.114 * b
ts = np.clip((lum - 40.0) / (150.0 - 40.0), 0, 1)
moss_s = ramp(ts, MOSS_SIDE_DARK, MOSS_SIDE_LIGHT)
side_rgb = side[:, :, :3].copy()
side_rgb[green_mask] = moss_s[green_mask]

ov_a = ov[:, :, 3] / 255.0
ov_l = ov[:, :, :3].mean(axis=2)
to = np.clip((ov_l - 96.0) / (178.0 - 96.0), 0, 1)
ov_rgb = ramp(to, OVERLAY_DARK, OVERLAY_LIGHT)
a3 = ov_a[:, :, None]
side_rgb = side_rgb * (1.0 - a3) + ov_rgb * a3

dirt = load("pp_dirt.png")[:, :, :3]
dirt_mean = dirt.reshape(-1, 3).mean(axis=0)
dirt_rgb = (dirt - dirt_mean) * 1.12 + dirt_mean
dirt_rgb = np.clip(dirt_rgb * 0.97, 0, 255)

# Confine the grass fringe to the top third (rows 0-4) so the split slabs of
# INSTANCES slice the side texture cleanly and re-join into the exact same cube.
gfinal = (side_rgb[:, :, 1] > side_rgb[:, :, 0] + 4) & (
    side_rgb[:, :, 1] > side_rgb[:, :, 2] + 4
)
for y in range(5, 8):
    m = gfinal[y]
    side_rgb[y, m] = dirt_rgb[y, m]

atlas = np.zeros((16, 48, 3), dtype=np.uint8)
atlas[:, 0:16] = np.clip(top_rgb, 0, 255).astype(np.uint8)
atlas[:, 16:32] = np.clip(side_rgb, 0, 255).astype(np.uint8)
atlas[:, 32:48] = dirt_rgb.astype(np.uint8)
Image.fromarray(atlas, "RGB").save(OUT)

# Simplified 8x8-per-face voxel atlas (24x8): 2x2 box downsample of the 48x16 atlas.
# Keeps 12-24 px micro-voxels stable (no shimmer) with NEAREST sampling.
a = atlas.reshape(8, 2, 24, 2, 3).astype(np.float32).mean(axis=(1, 3))
voxel = np.clip(np.round(a), 0, 255).astype(np.uint8)
Image.fromarray(voxel, "RGB").save(OUT.with_name("voxel_atlas.png"))

for i, name in enumerate(("top", "side", "dirt")):
    seg = atlas[:, i * 16 : (i + 1) * 16].reshape(-1, 3).astype(np.float32) / 255.0
    print(name, "avg", np.round(seg.mean(0), 3).tolist())
print("wrote", OUT)
print("wrote", OUT.with_name("voxel_atlas.png"))
