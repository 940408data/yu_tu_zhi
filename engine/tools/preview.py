"""Rasterize a map's traced geometry.svg over its reference for visual QA.

    py engine/tools/preview.py --map=shandong-1 [--scale=0.5] [--layers=grid,water]

Writes dist/_scratch/preview-<id>.png. Filled groups (wash, borders, lakes)
are tinted; stroked groups are drawn in a diagnostic color so that misplaced
grid rules, missed rivers or leaked shading stand out against the plate.
"""
import json
import re
import sys
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[2]
args = dict(a.split("=", 1) if "=" in a else (a, True) for a in sys.argv[1:])
map_id = args.get("--map", "sichuan")
scale = float(args.get("--scale", 0.5))
wanted = args.get("--layers")
DIR = ROOT / "maps" / map_id

GROUP_COLORS = {
    "region-wash": ((246, 200, 210), True),
    "old-linework": ((160, 90, 20), False),
    "purple-border": ((200, 60, 200), True),
    "inner-border": ((150, 40, 150), False),
    "coordinate-grid": ((30, 190, 30), False),
    "water-area": ((60, 150, 220), True),
    "minor-water": ((0, 110, 255), False),
    "named-rivers": ((255, 0, 0), False),
}

svg = (DIR / "geometry.svg").read_text(encoding="utf-8")
with Image.open(DIR / "reference.png") as ref:
    ref = ref.convert("RGB")
    ref = ref.resize((round(ref.width * scale), round(ref.height * scale)), Image.LANCZOS)
draw = ImageDraw.Draw(ref)
counts = {}
for group in re.finditer(r'<g class="([^"]+)">(.*?)</g>', svg, re.S):
    name, body = group.group(1), group.group(2)
    if name not in GROUP_COLORS or (wanted and name not in wanted.split(",")):
        continue
    color, filled = GROUP_COLORS[name]
    n = 0
    for d in re.findall(r'<path[^>]*\bd="([^"]*)"', body):
        for sub in d.split("M"):
            nums = [float(v) for v in re.findall(r"-?[\d.]+(?:e-?\d+)?", sub)]
            pts = [(nums[i] * scale, nums[i + 1] * scale) for i in range(0, len(nums) - 1, 2)]
            if len(pts) < 2:
                continue
            if filled and len(pts) >= 3 and "Z" in sub:
                draw.polygon(pts, outline=color)
            elif len(pts) >= 2:
                draw.line(pts, fill=color, width=1)
            n += 1
    counts[name] = n
out = ROOT / "dist" / "_scratch" / f"preview-{map_id}.png"
out.parent.mkdir(parents=True, exist_ok=True)
ref.save(out)
print(out, counts)
