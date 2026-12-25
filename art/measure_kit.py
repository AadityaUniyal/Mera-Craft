"""Measure a Blender-built GLB (the Canal Walk kit or the characters) and write the numbers the site and docs use.

    python art/measure_kit.py <blender_stats.json> <raw.glb> <optimised.glb> <out.json>

Triangles come from each primitive's index count; draw calls per piece are its primitive count
(one per material used). Sizes are the file sizes on disk. Budgets are GAME_PLAN.md §6.4 targets.
"""

from __future__ import annotations

import json
import struct
import sys
from pathlib import Path

BUDGETS = {"draw_calls_on_screen": 150, "triangles_on_screen": 150_000, "assets_mb_compressed": 6.0}


def glb_json(path: Path) -> dict:
    data = path.read_bytes()
    magic, _version, _length = struct.unpack_from("<4sII", data, 0)
    if magic != b"glTF":
        raise SystemExit(f"{path}: not a GLB")
    chunk_len, chunk_type = struct.unpack_from("<I4s", data, 12)
    if chunk_type != b"JSON":
        raise SystemExit(f"{path}: first chunk is not JSON")
    return json.loads(data[20 : 20 + chunk_len])


def pieces(doc: dict) -> dict:
    out = {}
    for node in doc.get("nodes", []):
        if "mesh" not in node:
            continue
        mesh = doc["meshes"][node["mesh"]]
        tris = 0
        for prim in mesh["primitives"]:
            if "indices" in prim:
                tris += doc["accessors"][prim["indices"]]["count"] // 3
            else:
                tris += doc["accessors"][prim["attributes"]["POSITION"]]["count"] // 3
        out[node["name"]] = {"triangles": tris, "draw_calls": len(mesh["primitives"])}
    return out


def main() -> None:
    if len(sys.argv) != 5:
        raise SystemExit(__doc__)
    stats_path, raw, opt, out = map(Path, sys.argv[1:])
    blender = json.loads(stats_path.read_text(encoding="utf-8"))
    opt_doc = glb_json(opt)
    measured = pieces(opt_doc)
    for name, b in blender["pieces"].items():
        if name not in measured:
            raise SystemExit(f"piece {name} is missing from {opt.name}")
        if measured[name]["triangles"] != b["triangles"]:
            raise SystemExit(f"{name}: {measured[name]['triangles']} triangles in the GLB, {b['triangles']} in Blender")
    result = {
        "kit": opt.stem,
        "blender": blender["blender"],
        "file": opt.name,
        "bytes_raw": raw.stat().st_size,
        "bytes": opt.stat().st_size,
        "extensions": sorted(opt_doc.get("extensionsUsed", [])),
        "materials": [m.get("name", "") for m in opt_doc.get("materials", [])],
        "pieces": measured,
        "budgets": BUDGETS,
    }
    out.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8", newline="\n")
    print(f"{opt.name}: {result['bytes_raw']} -> {result['bytes']} bytes; " + ", ".join(f"{k} {v['triangles']}" for k, v in measured.items()))


if __name__ == "__main__":
    main()
