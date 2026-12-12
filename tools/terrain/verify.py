#!/usr/bin/env python3
"""Look at a built mountain before trusting it: numbers, a contact sheet and a perspective render from the view.

  .venv/bin/python -I verify.py --only matterhorn [--registry ...] [--out ...] [--dest DIR] [--point NAME,LAT,LON,M]

Reads only the finished files, so it checks what the browser will get. Prints JSON and writes
<dest>/<key>-sheet.jpg and <dest>/<key>-view.jpg.
"""
import argparse
import json
import math
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage

sys.path.insert(0, str(Path(__file__).resolve().parent))  # -I leaves the script's own folder off the path
import build  # noqa: E402

TIERS = ("peak", "near", "far")


def load(out, key):
    d = out / key
    meta = json.loads((d / "meta.json").read_text())
    h, col = {}, {}
    for t in TIERS:
        n = meta["tiers"][t]["size"]
        h[t] = np.frombuffer((d / f"{t}.bin").read_bytes(), "<i2").reshape(n, n).astype(np.float32)
        col[t] = np.asarray(Image.open(d / f"{t}.color.webp").convert("RGB"), np.float32) / 255
    nrm = np.asarray(Image.open(d / "peak.normal.webp").convert("RGB"), np.float32) / 255 * 2 - 1
    return meta, h, col, nrm


def bilinear(a, u, v):
    """Sample at (u, v) fractions with the FORMAT.md pixel-centre convention."""
    n = a.shape[0]
    return ndimage.map_coordinates(a, [np.asarray(v) * n - 0.5, np.asarray(u) * n - 0.5], order=1, mode="nearest")


def hillshade(h, pixel_m, az=315, el=45):
    gs, ge = np.gradient(h, pixel_m)
    a, e = math.radians(az), math.radians(el)
    s = (-ge * math.sin(a) * math.cos(e) + gs * math.cos(a) * math.cos(e) + math.sin(e)) / np.sqrt(ge**2 + gs**2 + 1)
    return np.clip(s, 0, 1)


def tier_rms(fine, wf, coarse, wc):
    """Area-average the finer tier onto the coarser one's pixels inside its footprint and compare."""
    n = coarse.shape[0]
    k = fine.shape[0] / (n * wf / wc)  # fine pixels per coarse pixel
    soft = ndimage.uniform_filter(fine, size=max(1, round(k)))
    c = (np.arange(n) + 0.5) / n
    u = (c - 0.5) * wc / wf + 0.5
    inside = (u > 0.02) & (u < 0.98)
    uu, vv = np.meshgrid(u[inside], u[inside])
    d = bilinear(soft, uu, vv) - coarse[np.ix_(inside, inside)]
    return {"rms_m": round(float(np.sqrt(np.mean(d**2))), 1), "mean_m": round(float(d.mean()), 1),
            "max_abs_m": round(float(np.abs(d).max()), 1)}


def colour_match(fine, wf, coarse, wc):
    """Mean absolute difference (0-255) of the two images, blurred to the coarse pixel, along the fine tier's edge."""
    n = coarse.shape[0]
    c = (np.arange(n) + 0.5) / n
    u = (c - 0.5) * wc / wf + 0.5
    inside = np.where((u > 0.005) & (u < 0.995))[0]
    ring = [i for i in inside if min(i - inside[0], inside[-1] - i) < 3]
    k = fine.shape[0] / len(inside)
    soft = ndimage.uniform_filter(fine, size=(max(1, round(k)), max(1, round(k)), 1))
    uu, vv = np.meshgrid(u[inside], u[inside])
    f = np.dstack([bilinear(soft[..., b], uu, vv) for b in range(3)])
    g = coarse[np.ix_(inside, inside)]
    edge = np.zeros(f.shape[:2], bool)
    idx = [i - inside[0] for i in ring]
    edge[idx, :] = True
    edge[:, idx] = True
    return round(float(np.abs(f - g)[edge].mean() * 255), 1)


def spikes(h, limit):
    d = np.abs(h - ndimage.median_filter(h, size=3))
    return int((d > limit).sum()), round(float(d.max()), 1)


def sample_point(meta, h, lat, lon):
    for t in TIERS:
        tier = build.Tier(t, meta["tiers"][t]["ground_width_m"], 0, 0, meta["center"]["x"], meta["center"]["y"],
                          meta["center"]["lat"])
        u, v = tier.uv(lat, lon)
        if 0.01 < u < 0.99 and 0.01 < v < 0.99:
            return t, round(float(bilinear(h[t], [u], [v])[0]), 1)
    return None, None


# --- Perspective render ------------------------------------------------------------------------------------------


class World:
    """Heights and colour in metres from the summit: x east, z south (ground metres), y up."""

    def __init__(self, meta, h, col, nrm):
        self.w = {t: meta["tiers"][t]["ground_width_m"] for t in TIERS}
        self.h, self.col, self.nrm = h, col, nrm

    def tier_of(self, x, z):
        t = np.full(x.shape, 2, np.int8)
        for i, name in ((1, "near"), (0, "peak")):
            t[np.maximum(np.abs(x), np.abs(z)) < self.w[name] / 2 * 0.995] = i
        return t

    def height(self, x, z):
        out = np.full(x.shape, -1e4, np.float32)
        t = self.tier_of(x, z)
        for i, name in enumerate(TIERS):
            m = t == i
            if m.any():
                out[m] = bilinear(self.h[name], x[m] / self.w[name] + 0.5, z[m] / self.w[name] + 0.5)
        far = self.w["far"] / 2
        out[np.maximum(np.abs(x), np.abs(z)) > far] = -1e4  # beyond the data: open sky
        return out

    def shade(self, x, z, sun):
        rgb = np.zeros(x.shape + (3,), np.float32)
        n = np.zeros(x.shape + (3,), np.float32)
        t = self.tier_of(x, z)
        for i, name in enumerate(TIERS):
            m = t == i
            if not m.any():
                continue
            u, v = x[m] / self.w[name] + 0.5, z[m] / self.w[name] + 0.5
            rgb[m] = np.stack([bilinear(self.col[name][..., b], u, v) for b in range(3)], -1)
            if name == "peak":
                n[m] = np.stack([bilinear(self.nrm[..., b], u, v) for b in range(3)], -1)
            else:
                pm = self.w[name] / self.h[name].shape[0]
                gz, gx = np.gradient(self.h[name], pm)
                nn = np.dstack([-gx, np.ones_like(gx), -gz])
                n[m] = np.stack([bilinear(nn[..., b], u, v) for b in range(3)], -1)
        n /= np.linalg.norm(n, axis=-1, keepdims=True)
        lin = np.where(rgb <= 0.04045, rgb / 12.92, ((rgb + 0.055) / 1.055) ** 2.4)
        lam = np.clip(n @ sun, 0, 1)[..., None]
        sky = 0.25 + 0.15 * n[..., 1:2]
        return lin * (lam * 1.1 + sky)


def render(world, view, width=1000):
    b = math.radians(view["bearing_deg"])
    d = view["distance_km"] * 1000
    pos = np.array([d * math.sin(b), view["camera_elevation_m"] * view["height_scale"], -d * math.cos(b)])
    tgt = np.array([0, view["target_elevation_m"] * view["height_scale"], 0])
    f = (tgt - pos) / np.linalg.norm(tgt - pos)
    r = np.cross(f, [0, 1, 0])
    r /= np.linalg.norm(r)
    up = np.cross(r, f)
    dist = np.linalg.norm(tgt - pos)
    tan_h = view["frame_width_km"] * 500 / dist
    height = round(width * view["frame_height_km"] / view["frame_width_km"])
    tan_v = tan_h * height / width
    jj, ii = np.mgrid[0:height, 0:width].astype(np.float32)
    dirs = (f[None, None] + r[None, None] * ((2 * (ii + 0.5) / width - 1) * tan_h)[..., None]
            + up[None, None] * ((1 - 2 * (jj + 0.5) / height) * tan_v)[..., None])
    dirs = (dirs / np.linalg.norm(dirs, axis=-1, keepdims=True)).reshape(-1, 3)
    k = view["height_scale"]
    t = np.full(len(dirs), 30.0, np.float32)
    hit = np.zeros(len(dirs), bool)
    alive = np.ones(len(dirs), bool)
    prev = t.copy()
    for _ in range(3000):
        idx = np.where(alive)[0]
        if idx.size == 0:
            break
        p = pos + dirs[idx] * t[idx, None]
        gap = p[:, 1] - world.height(p[:, 0], p[:, 2]) * k
        under = gap <= 0
        hit[idx[under]] = True
        alive[idx[under]] = False
        gone = (t[idx] > 60_000) | (p[:, 1] > 9000)
        alive[idx[gone & ~under]] = False
        # A grazing ray close to the ground would crawl at the minimum step and run out of iterations before it hits,
        # leaving streaks of sky in the terrain; let the minimum grow with distance (1 m per km).
        step = np.clip(gap * 0.35, np.maximum(1.5, t[idx] * 0.001), 250)
        go = idx[~under & ~gone]
        prev[go] = t[go]
        t[go] += step[~under & ~gone]
    idx = np.where(hit)[0]
    lo, hi = prev[idx], t[idx]
    for _ in range(10):  # bisect onto the surface
        mid = (lo + hi) / 2
        p = pos + dirs[idx] * mid[:, None]
        below = p[:, 1] <= world.height(p[:, 0], p[:, 2]) * k
        hi = np.where(below, mid, hi)
        lo = np.where(below, lo, mid)
    p = pos + dirs[idx] * hi[:, None]
    sa, se = math.radians(view["sun"]["azimuth_deg"]), math.radians(view["sun"]["elevation_deg"])
    sun = np.array([math.sin(sa) * math.cos(se), math.sin(se), -math.cos(sa) * math.cos(se)], np.float32)
    lit = world.shade(p[:, 0], p[:, 2], sun)
    sky_col = np.array([0.45, 0.6, 0.85], np.float32)
    img = np.empty((len(dirs), 3), np.float32)
    elev = np.clip(dirs[:, 1] * 4, 0, 1)[:, None]
    img[:] = sky_col * (1 - 0.4 * elev) + np.array([0.75, 0.82, 0.92]) * 0.4 * (1 - elev)
    fog = (1 - np.exp(-hi / max(40_000, 3 * d)))[:, None]  # distant views (Denali, Kilimanjaro) would drown
    img[idx] = lit * (1 - fog) + sky_col * fog
    img = build.srgb(img.reshape(height, width, 3))
    return Image.fromarray(build.to_u8(img))


# --- Main ---------------------------------------------------------------------------------------------------------


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--only", required=True)
    ap.add_argument("--registry", type=Path, default=build.REPO / "backend/app/expedition/mountains.json")
    ap.add_argument("--out", type=Path, default=build.REPO / "frontend/public/terrain")
    ap.add_argument("--dest", type=Path, default=build.HERE / ".cache")
    ap.add_argument("--point", action="append", default=[], help="NAME,LAT,LON,EXPECTED_M; repeatable")
    args = ap.parse_args()
    key = args.only
    m = next(x for x in json.loads(args.registry.read_text())["mountains"] if x["key"] == key)
    meta, h, col, nrm = load(args.out, key)
    w = {t: meta["tiers"][t]["ground_width_m"] for t in TIERS}
    res = {"hash_matches_registry": meta["terrain_hash"] == build.terrain_hash(m), "summit": meta["summit"]}
    res["tiers_rms"] = {"peak_vs_near": tier_rms(h["peak"], w["peak"], h["near"], w["near"]),
                        "near_vs_far": tier_rms(h["near"], w["near"], h["far"], w["far"])}
    res["colour_edge_mad_255"] = {"peak_vs_near": colour_match(col["peak"], w["peak"], col["near"], w["near"]),
                                  "near_vs_far": colour_match(col["near"], w["near"], col["far"], w["far"])}
    res["spikes_over_150m"] = {t: spikes(h[t], 150) for t in TIERS}
    pts = [(p["name"], p["lat"], p["lon"], p["elevation_m"]) for p in m["route_points"]]
    pts += [tuple(s.split(",")[:1]) + tuple(float(v) for v in s.split(",")[1:]) for s in args.point]
    res["points"] = {}
    for name, lat, lon, expect in pts:
        t, got = sample_point(meta, h, lat, lon)
        res["points"][name] = {"tier": t, "grid_m": got, "expected_m": expect}
    sizes = {p.name: p.stat().st_size for p in (args.out / key).iterdir() if p.name != "thumb.webp"}
    res["total_bytes"] = sum(sizes.values())
    print(json.dumps(res, indent=2))

    # Contact sheet: hillshade of each tier, each colour image, colour x shading and the normal map of the peak.
    args.dest.mkdir(parents=True, exist_ok=True)
    s = 512
    cells = []
    for t in TIERS:
        hs = hillshade(h[t], w[t] / h[t].shape[0])
        cells.append((f"{t} hillshade {h[t].shape[0]}px", np.dstack([hs] * 3)))
    for t in TIERS:
        cells.append((f"{t} colour", col[t]))
    a, e = math.radians(110), math.radians(32)
    sun = np.array([math.sin(a) * math.cos(e), math.sin(e), -math.cos(a) * math.cos(e)])
    lam = np.clip(nrm @ sun, 0, 1)[..., None]
    lin = np.where(col["peak"] <= 0.04045, col["peak"] / 12.92, ((col["peak"] + 0.055) / 1.055) ** 2.4)
    cells.append(("peak colour x shading (sun 110/32)", build.srgb(lin * (lam * 1.1 + 0.3))))
    cells.append(("peak normal map", nrm * 0.5 + 0.5))
    sheet = Image.new("RGB", (4 * s, 2 * s))
    for i, (label, img) in enumerate(cells):
        im = Image.fromarray(build.to_u8(img)).resize((s, s), Image.LANCZOS)
        ImageDraw.Draw(im).text((6, 6), label, fill=(255, 40, 40))
        sheet.paste(im, ((i % 4) * s, (i // 4) * s))
    sheet.save(args.dest / f"{key}-sheet.jpg", quality=88)

    v = m["view"]
    s0 = build.summit_point(m)
    vp = v["viewpoint"]
    dx = (vp["lon"] - s0["lon"]) * math.cos(math.radians(s0["lat"]))
    dy = vp["lat"] - s0["lat"]
    view = {**v, "bearing_deg": math.degrees(math.atan2(dx, dy)) % 360}
    render(World(meta, h, col, nrm), view).save(args.dest / f"{key}-view.jpg", quality=90)
    print(f"bearing {view['bearing_deg']:.1f} deg; images -> {args.dest}")


if __name__ == "__main__":
    main()
