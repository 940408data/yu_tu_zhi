"""Assemble a map's editable sources into a standalone HTML file.

Reads maps/<id>/meta.json for every province/dynasty-specific value, injects the
display text and sheet geometry into the engine/page.html / engine/sheet.svg
templates, and inlines the place / river / history / region / large-name data
plus the viewer script and a runtime meta blob. Output is dist/<id>.html.
"""
import json
import sys
from pathlib import Path

ENGINE = Path(__file__).resolve().parent
ROOT = ENGINE.parent


def read_engine(filename):
    return (ENGINE / filename).read_text(encoding="utf-8")


def map_dir(map_id):
    return ROOT / "maps" / map_id


def read_map(map_id, filename):
    return (map_dir(map_id) / filename).read_text(encoding="utf-8")


def rect(fields, **extra):
    attrs = {**fields, **extra}
    return "<rect " + " ".join(f'{k}="{v}"' for k, v in attrs.items()) + "/>"


def build_sheet(meta, map_id):
    inset = meta["geometry"].get("inset") or meta["geometry"]["area"]
    clip = rect({"x": inset["left"], "y": inset["top"],
                 "width": inset["right"] - inset["left"],
                 "height": inset["bottom"] - inset["top"]})
    sheet = meta["sheet"]
    sheet_bg = rect(sheet["background"], fill="#fbf7ec", stroke="#414842", **{"stroke-width": 2})
    atlas_frame = rect(sheet["atlasFrame"], **{"class": "atlas-frame"})
    coord_border = f'<path d="{sheet["coordBorder"]}" fill="none" stroke="#4896b1" stroke-width="1.05"/>'
    frames = sheet.get("insetFrames") or []
    f0, f1 = (frames + [None, None])[:2]
    inset_frames = "\n".join(filter(None, [
        rect(f0, fill="#faf5ea", stroke="#3d4f45", **{"stroke-width": 1.9}) if f0 else None,
        rect(f1, fill="none", stroke="#529cb3", **{"stroke-width": 1.1}) if f1 else None,
    ]))
    return (read_engine("sheet.svg")
            .replace("<!--CLIP-BOUNDS-->", clip)
            .replace("<!--SHEET-BG-->", sheet_bg)
            .replace("<!--ATLAS-FRAME-->", atlas_frame)
            .replace("<!--COORD-BORDER-->", coord_border)
            .replace("<!--INSET-FRAMES-->", inset_frames)
            .replace("<!--OVERLAY-->", read_map(map_id, "overlay.svg").strip())
            .replace("<!--VECTOR-->", read_map(map_id, "geometry.svg")))


def build_presets(meta):
    return "\n".join(
        f'          <button type="button" data-preset="{p["id"]}" '
        f'aria-pressed="{"true" if p["id"] == "all" else "false"}">{p["label"]}</button>'
        for p in meta["presets"]
    )


def build_sheet_filter(meta):
    sheets = {p["id"] for p in meta["presets"]}
    opts = ['            <option value="all">全部图幅</option>']
    for sid in meta["sheetNames"]:
        if sid in sheets:
            opts.append(f'            <option value="{sid}">{meta["sheetNames"][sid]}</option>')
    return "\n".join(opts)


def build_runtime_meta(meta):
    runtime = {
        "area": meta["geometry"]["area"],
        "inset": meta["geometry"].get("inset"),
        "cityCenter": meta["geometry"]["cityCenter"],
        "sheetNames": meta["sheetNames"],
        "readoutDefault": meta["display"]["readoutDefault"],
        "historySource": meta["historySource"],
        "historyFallback": meta["display"]["historyFallback"],
    }
    if "near" in meta["geometry"]:
        runtime["near"] = meta["geometry"]["near"]
    if "types" in meta:
        runtime["types"] = meta["types"]
    if "adminTypes" in meta:
        runtime["adminTypes"] = meta["adminTypes"]
    return json.dumps(runtime, ensure_ascii=False, separators=(",", ":"))


def build(map_id):
    meta = json.loads(read_map(map_id, "meta.json"))
    d = meta["display"]
    page = (read_engine("page.html")
            .replace("<!--TITLE-->", d["title"])
            .replace("<!--SEAL-->", d["seal"])
            .replace("<!--BRAND-->", d["brand"])
            .replace("<!--DATE-->", d["date"])
            .replace("<!--H1-->", d["h1"])
            .replace("<!--SUBTITLE-->", d["subtitle"])
            .replace("<!--MAP-TITLE-->", d["mapTitle"])
            .replace("<!--SVG-TITLE-->", d["svgTitle"])
            .replace("<!--SVG-DESC-->", d["svgDesc"])
            .replace("<!--HISTORY-SERIES-->", d["historySeries"])
            .replace("<!--LEGEND-PLACE-EXAMPLE-->", d["legendPlaceExample"])
            .replace("<!--LEGEND-DYNASTY-->", d["legendDynasty"])
            .replace("<!--FOOTER-->", d["footer"])
            .replace("<!--READOUT-DEFAULT-->", d["readoutDefault"])
            .replace("<!--RESET-ARIA-->", d["resetAria"])
            .replace("<!--PRESETS-->", build_presets(meta))
            .replace("<!--SHEET-FILTER-->", build_sheet_filter(meta))
            .replace("<!--GEOGRAPHY-->", build_sheet(meta, map_id))
            .replace("<!--META-DATA-->", build_runtime_meta(meta))
            .replace("<!--PLACES-->", read_map(map_id, "places.txt").strip())
            .replace("<!--LARGE-NAMES-->", read_map(map_id, "large-names.txt").strip())
            .replace("<!--REGIONS-->", read_map(map_id, "regions.json").strip())
            .replace("<!--HISTORY-->", read_map(map_id, "history.txt").strip())
            .replace("<!--APPLICATION-->", read_engine("app.js")))
    out = ROOT / "dist" / f"{map_id}.html"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_bytes(page.encode("utf-8"))
    print(out.name)


def main():
    args = sys.argv[1:]
    if "--all" in args:
        for d in (ROOT / "maps").iterdir():
            if (d / "meta.json").exists():
                build(d.name)
    else:
        for a in args:
            if a.startswith("--map="):
                build(a.split("=", 1)[1])
                return
        build("sichuan")


if __name__ == "__main__":
    main()
