"""Measure a plate's frame and coordinate-grid lines for meta.trace.

Runs a small Hough search over thin cyan strokes: every candidate slope shears
the sheet so that lines with that slope fall on one row, and rows that stay
covered across most of the span are reported as lines (grid rules and frame
edges survive; rivers only cover a few segments). Intercepts follow the
convention of trace_reference.py: the value at the start of the fitted span.
Dark rows/columns locate the sheet border and atlas frame. Copy the numbers
into maps/<id>/meta.json.

    py engine/tools/calibrate.py maps/<id>/reference.png [--window=x0,y0,x1,y1]
"""
from argparse import ArgumentParser
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage as ndi

parser = ArgumentParser(description=__doc__)
parser.add_argument("reference", type=Path)
parser.add_argument("--window", default="", help="x0,y0,x1,y1 analysis window (default: whole sheet)")
parser.add_argument("--segments", type=int, default=16, help="span segments a line must cover")
parser.add_argument("--min-covered", type=float, default=.6, help="fraction of segments a line must cover")
parser.add_argument("--min-fill", type=float, default=.3, help="cyan share within a covered segment")
parser.add_argument("--mask", default="cyan", choices=("cyan", "ink"), help="cyan strokes, or any dark stroke (also finds rules drawn over the sea)")
parser.add_argument("--slopes", default="-0.2,0.2,0.01", help="start,stop,step of the slope search")
args = parser.parse_args()

with Image.open(args.reference) as reference:
    rgb = np.asarray(reference.convert("RGB"), dtype=np.int16)
red, green, blue = rgb.transpose(2, 0, 1)
height, width = red.shape

if args.window:
    x0, y0, x1, y1 = map(int, args.window.split(","))
else:
    x0, y0, x1, y1 = 0, 0, width - 1, height - 1
window = np.zeros((height, width), dtype=bool)
window[y0:y1 + 1, x0:x1 + 1] = True

# Same cyan test as trace_reference.py; drop thick areas (sea, lakes) so that
# only thin strokes (grid, frame, rivers) feed the line search.
chroma = (green.astype(float) + blue) * .5 - red
cyan = (chroma > 16) & (green - red > 11) & (blue - red > 13) & (green >= blue - 30) & (blue >= green - 34)
thin = cyan & window & ~ndi.binary_opening(cyan, iterations=3)
if args.mask == "ink":
    # Strokes darker than their surroundings: grid rules remain visible where
    # they cross the cyan sea, which the cyan mask cannot separate.
    lum = rgb.mean(axis=2)
    thin = ((ndi.uniform_filter(lum, 7) - lum > 9) & window) | thin


def hough(img, start, slopes, segments):
    """Score rows for every slope; keep the slope covering the most segments."""
    h, w = img.shape
    cols = np.arange(w)
    rows = np.arange(h)[:, None]
    seg = w // segments
    best_covered = np.zeros(h, dtype=int)
    best_fill = np.zeros(h)
    best_m = np.zeros(h)
    for m in np.arange(*slopes):
        shift = np.rint(m * (cols - start)).astype(int)
        sheared = img[(rows + shift[None, :]) % h, cols[None, :]]
        # A stroke is two or three pixels thick; count each column once.
        near = sheared | np.roll(sheared, 1, axis=0) | np.roll(sheared, -1, axis=0)
        fill = near[:, :seg * segments].reshape(h, segments, seg).sum(axis=2) / seg
        covered = (fill >= args.min_fill).sum(axis=1)
        total = fill.sum(axis=1)
        better = (covered > best_covered) | ((covered == best_covered) & (total > best_fill))
        best_covered[better] = covered[better]
        best_fill[better] = total[better]
        best_m[better] = m
    return best_covered, best_m


def refine(img, start, intercept, slope, reach=4):
    """Least-squares line through the ink within reach of the coarse fit."""
    h, w = img.shape
    xs = np.arange(start, w)
    ys = intercept + slope * (xs - start)
    hits_x, hits_y = [], []
    for dx in range(-reach, reach + 1):
        rows = np.rint(ys).astype(int) + dx
        ok = (rows >= 0) & (rows < h)
        hit = np.zeros(len(xs), dtype=bool)
        hit[ok] = img[rows[ok], xs[ok]]
        hits_x.append(xs[hit])
        hits_y.append(rows[hit])
    px = np.concatenate(hits_x).astype(float)
    py = np.concatenate(hits_y).astype(float)
    if len(px) < 2:
        return intercept, slope, 0.
    m, b = np.polyfit(px - start, py, 1)
    return b, m, len(np.unique(px)) / len(xs)


def peaks(covered, minimum):
    out = []
    for i in np.argsort(covered)[::-1]:
        if covered[i] < minimum:
            break
        if all(abs(i - j) > 4 for j, _ in out):
            out.append((int(i), int(covered[i])))
    return sorted(out)


def report(name, img, start, slopes):
    covered, slope = hough(img, start, slopes, args.segments)
    print(f"{name}: intercept@{start}  segments  slope  ink-fit intercept/slope/coverage")
    for i, n in peaks(covered, int(np.ceil(args.min_covered * args.segments))):
        b, m, share = refine(img, start, i, slope[i])
        print(f"  {i:5d}  {n:3d}/{args.segments}  {slope[i]:+.3f}   ->  {b:8.2f}  {m:+.4f}  {share:.2f}")
    return covered


print(f"sheet {width}x{height}, window x{x0}-{x1} y{y0}-{y1}")
s0, s1, ss = map(float, args.slopes.split(","))
slopes = (s0, s1 + ss / 2, ss)
report("horizontal lines (y at x=start)", thin, x0, slopes)
report("vertical lines (x at y=start)", thin.T, y0, slopes)

# Sheet border and atlas frame: rows/columns that are mostly dark ink.
dark = ((red + green + blue) / 3 < 120) & window
row_share = dark.sum(axis=1) / max(1, x1 - x0 + 1)
col_share = dark.sum(axis=0) / max(1, y1 - y0 + 1)
print("dark rows (share):", [(i, round(float(row_share[i]), 2)) for i, _ in peaks((row_share * 1000).astype(int), 500)])
print("dark cols (share):", [(i, round(float(col_share[i]), 2)) for i, _ in peaks((col_share * 1000).astype(int), 500)])
