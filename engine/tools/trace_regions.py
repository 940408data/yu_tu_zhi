"""Follow the atlas' magenta boundaries and output a vector for each verified region."""
from argparse import ArgumentParser
from pathlib import Path
import json

import contourpy
import numpy as np
from PIL import Image
from scipy import ndimage as ndi


parser = ArgumentParser(description=__doc__)
parser.add_argument("reference", type=Path, help="Preprocessed atlas sheet")
parser.add_argument("--map", default="sichuan", help="Map id; reads maps/<id>/meta.json for trace tuning")
args = parser.parse_args()
SOURCE = Path(__file__).resolve().parents[2] / "maps" / args.map
META = json.loads((SOURCE / "meta.json").read_text(encoding="utf-8"))
RCFG = META['trace']['regions']
REF_SIZE = tuple(META['trace']['referenceSize'])

# Cyan overprinting, labels and scan noise interrupt these dividers. Each
# correction closes a short gap in a divider visible in the reference.
BREAKS_IN_INK = [tuple(b) for b in RCFG['breaksInInk']]


def simplify(points, tolerance):
    if len(points) <= 2:
        return points
    direction = points[-1] - points[0]
    relative = points[1:-1] - points[0]
    length = np.hypot(*direction)
    distance = (np.abs(relative[:, 0] * direction[1] - relative[:, 1] * direction[0]) / length
                if length else np.hypot(relative[:, 0], relative[:, 1]))
    pivot = int(distance.argmax()) + 1
    if distance[pivot - 1] <= tolerance:
        return points[[0, -1]]
    return np.concatenate((simplify(points[:pivot + 1], tolerance)[:-1],
                           simplify(points[pivot:], tolerance)))



def separate_detail_frame(labels):
    # Where the inset cuts a divider, its fill can leak around the last
    # ink pixels at the frame. A two-pixel erosion separates those necks.
    seeds = [tuple(s) for s in RCFG['detailSeparationSeeds']]
    if not seeds:
        return
    shared = labels[seeds[0][1], seeds[0][0]]
    if shared == 0 or any(labels[y,x] != shared for x,y in seeds):
        raise ValueError("Check the color dividers along the Chengdu inset frame.")
    rows, cols = np.nonzero(labels == shared)
    y0, y1, x0, x1 = rows.min(), rows.max()+1, cols.min(), cols.max()+1
    patch = labels[y0:y1, x0:x1]
    inside = patch == shared
    distance = ndi.distance_transform_edt(np.pad(inside, 1))[1:-1, 1:-1]
    cores, _ = ndi.label(distance > 2)
    parts = [cores[y-y0,x-x0] for x,y in seeds]
    if 0 in parts or len(set(parts)) != len(seeds):
        raise ValueError("The Chengdu inset dividers did not separate the confirmed areas.")
    marks = np.zeros_like(patch)
    next_label = labels.max() + 1
    for index, part in enumerate(parts):
        marks[cores == part] = shared if index == 0 else next_label + index - 1
    nearest = ndi.distance_transform_edt(marks == 0, return_distances=False, return_indices=True)
    patch[inside] = marks[tuple(nearest)][inside]


def trace_map(rgb):
    r, g, b = rgb.transpose(2, 0, 1)
    y, x = np.indices(r.shape, sparse=True)
    md = RCFG['mainDomain']; dd = RCFG.get('detailDomain')
    main = (x >= md['xMin']) & (x <= md['xMax']) & (y >= md['yMin']) & (y <= md['yMax']) & ((x < md['cutX']) | (y < md['cutY']))
    detail = np.zeros_like(main)
    if dd:
        detail = (x >= dd['xMin']) & (x <= dd['xMax']) & (y >= dd['yMin']) & (y <= dd['yMax']) & ((x <= dd['cutX']) | (y <= dd['cutY']))
    magenta = ((r+b)*.5-g > 20) & (r-g > 16) & (b-g > 13) & (b > r-56)
    strength = ndi.uniform_filter(magenta.astype(float), size=7)
    raw = strength > .21
    # Some sheets print the 府界 as a dashed band: closing alone cannot bridge
    # collinear dashes, so widen the ink first (bandDilation, in pixels;
    # scipy treats iterations=0 as "until convergence", hence the guard).
    dilation = RCFG.get('bandDilation', 0)
    band = ndi.binary_dilation(raw, iterations=dilation) if dilation else raw
    barrier = ndi.binary_closing(band, iterations=RCFG['barrierIterations'])
    for px, py, radius in BREAKS_IN_INK:
        barrier |= (x-px)**2 + (y-py)**2 <= radius**2
    # Coastal sheets: the sea is not magenta, so every river mouth would leak
    # from one region into the next. Large light-blue fills act as barrier.
    water_min = RCFG.get('waterBarrierMinArea', 0)
    if water_min:
        chroma = (g.astype(float)+b)*.5-r
        cyan = (chroma>16)&(g-r>11)&(b-r>13)&(g>=b-30)&(b>=g-34)
        lake = ndi.binary_fill_holes(ndi.binary_dilation(ndi.binary_opening(ndi.binary_closing(cyan, iterations=2), iterations=4), iterations=2))
        lakes, _ = ndi.label(lake)
        sizes = np.bincount(lakes.ravel())
        barrier |= np.isin(lakes, np.nonzero(sizes >= water_min)[0][1:])

    labels = np.zeros(r.shape, dtype=np.int32)
    offset = 0
    for domain in (main, detail):
        components, count = ndi.label((~barrier) & domain)
        inside = components > 0
        labels[inside] = components[inside] + offset
        offset += count

    separate_detail_frame(labels)

    # Recover part of the thickness of the colored divider. Adjacent regions
    # stop at their shared centerline instead of leaving an uncolored moat.
    dist, nearest = ndi.distance_transform_edt(labels == 0, return_indices=True)
    expanded = np.where((main | detail) & (dist <= RCFG['expandDistance']), labels[tuple(nearest)], 0)
    return labels, expanded


def region_path(mask):
    ys, xs = np.nonzero(mask)
    bounds = [int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())]
    left, top, right, bottom = bounds
    data = np.pad(mask[top:bottom+1, left:right+1], 1).astype(float)
    grid = contourpy.contour_generator(
        x=np.arange(left-1, right+2), y=np.arange(top-1, bottom+2),
        z=data, fill_type="OuterOffset"
    )
    groups, indices = grid.filled(.5, 2.)
    segments = []
    for group, offsets in zip(groups, indices):
        for a, b in zip(offsets, offsets[1:]):
            ring = group[a:b]
            x, y = ring.T
            area = abs(np.dot(x, np.roll(y, 1)) - np.dot(y, np.roll(x, 1))) / 2
            if area < RCFG['minPolygonArea']:
                continue
            points = np.rint(simplify(ring, 1.35)[:-1]).astype(int)
            if len(points) >= 3:
                segments.append("M" + " ".join(f"{u},{v}" for u,v in points) + "Z")
    return "".join(segments), bounds


def main():
    with Image.open(args.reference) as reference:
        if reference.size != REF_SIZE:
            parser.error(f"The original {list(REF_SIZE)} atlas sheet is required.")
        rgb = np.asarray(reference.convert("RGB"), dtype=np.int16)

    labels, expanded = trace_map(rgb)
    counts = np.bincount(labels.ravel())
    areas = {}
    used = {}
    for line in (SOURCE / "region-seeds.txt").read_text(encoding="utf-8").splitlines():
        if not line or line.startswith("#"):
            continue
        kind, sheet, name, point = line.split("|")
        x, y = map(int, point.split(","))
        label = int(labels[y, x])
        key = "|".join((kind, sheet, name))
        if not label or not RCFG['areaMin'] <= counts[label] <= RCFG['areaMax']:
            raise ValueError(f"Check the visible boundary for {key}. Component {label}, size {counts[label]}")
        if label in used:
            raise ValueError(f"{used[label]} and {key} share a component. Check the boundary.")
        d, bounds = region_path(expanded == label)
        areas[key] = {"d": d, "bounds": bounds}
        used[label] = key

    (SOURCE / "regions.json").write_text(
        json.dumps(areas, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8"
    )
    print(f"Traced {len(areas)} map regions.")


if __name__ == "__main__":
    main()
