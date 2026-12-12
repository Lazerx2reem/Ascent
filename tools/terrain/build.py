#!/usr/bin/env python3
"""Build the expedition scene's terrain, format v2 (see FORMAT.md, which is the contract).

Per mountain: three concentric north-up Web Mercator tiers (peak, near, far), each an int16 height grid plus a
Sentinel-2 colour image with the photo's own sunlight taken back out, and a normal map for the peak.

  .venv/bin/python -I build.py --only matterhorn                 build one mountain (flag is repeatable)
  .venv/bin/python -I build.py --only k2 --candidates            contact sheet of Sentinel-2 dates to choose from
  options: --registry mountains.json  --out ../../frontend/public/terrain  --cache DIR (or $ASCENT_TERRAIN_CACHE)

Downloads are cached and only ever read as raster data. Run with -I so nothing in the working directory is imported.
"""
import argparse
import hashlib
import json
import math
import os
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path

import numpy as np
import rasterio
from PIL import Image, ImageDraw
from rasterio.enums import Resampling
from rasterio.transform import Affine
from rasterio.warp import reproject
from scipy import ndimage

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
MERC = "EPSG:3857"
R_EARTH = 6378137.0
OVERSAMPLE = 4  # heights are averaged from the source onto a 4x grid, then Lanczos-reduced: summits keep their height
FEATHER_M = 400  # where a better elevation source runs out, blend over this width so there is no step
EDGE_BLEND = 0.08  # fraction of a colour tier's width blended into its neighbour tier, so no square shows
SUMMIT_RADIUS_M = 300
SWISS_STAC = "https://data.geo.admin.ch/api/stac/v1/collections/ch.swisstopo.swissalti3d/items"
COP_URL = "https://copernicus-dem-30m.s3.amazonaws.com/{0}/{0}.tif"
TERRARIUM_URL = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"
IGN_WMS = "https://data.geopf.fr/wms-r/wms"
IGN_LAYER = "IGNF_LIDAR-HD_MNT_ELEVATION.ELEVATIONGRIDCOVERAGE.WGS84G"
IGN_MAX_PX = 4000  # the service caps an image at 5010 px a side
S2_API = "https://earth-search.aws.element84.com/v1"
HEADERS = {"User-Agent": "ascent-terrain-build/2"}
GDAL_ENV = dict(
    GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR",
    CPL_VSIL_CURL_ALLOWED_EXTENSIONS=".tif",
    GDAL_HTTP_MAX_RETRY="5",
    GDAL_HTTP_RETRY_DELAY="2",
    AWS_NO_SIGN_REQUEST="YES",
    VSI_CACHE="TRUE",
)


def log(msg):
    print(msg, flush=True)


# --- Projection and tiers ---------------------------------------------------------------------------------------


def merc(lat, lon):
    return R_EARTH * math.radians(lon), R_EARTH * math.log(math.tan(math.pi / 4 + math.radians(lat) / 2))


def unmerc(x, y):
    return math.degrees(2 * math.atan(math.exp(y / R_EARTH)) - math.pi / 2), math.degrees(x / R_EARTH)


class Tier:
    """A north-up square centred on the summit. Pixel i of an n-wide raster is centred at (i + 0.5) / n."""

    def __init__(self, name, ground_w, size, color_size, cx, cy, lat0):
        self.name, self.ground_w, self.size, self.color_size = name, ground_w, size, color_size
        self.cx, self.cy = cx, cy
        self.merc_w = ground_w / math.cos(math.radians(lat0))

    def transform(self, n):
        return Affine(self.merc_w / n, 0, self.cx - self.merc_w / 2, 0, -self.merc_w / n, self.cy + self.merc_w / 2)

    def pixel_m(self, n):
        return self.ground_w / n

    def bbox(self, margin=0.03):
        """lon/lat box with a margin, for fetching sources."""
        h = self.merc_w * (0.5 + margin)
        south, west = unmerc(self.cx - h, self.cy - h)
        north, east = unmerc(self.cx + h, self.cy + h)
        return west, south, east, north

    def uv(self, lat, lon):
        x, y = merc(lat, lon)
        return (x - self.cx) / self.merc_w + 0.5, 0.5 - (y - self.cy) / self.merc_w


def summit_point(m):
    return next(p for p in m["route_points"] if p["kind"] == "summit")


def plan_tiers(m):
    s = summit_point(m)
    cx, cy = merc(s["lat"], s["lon"])
    k = math.cos(math.radians(s["lat"]))  # Mercator metres -> ground metres at the summit
    pts = [(lat, lon) for p in m["route_points"] for lat, lon in [*p.get("via", []), (p["lat"], p["lon"])]]
    cheb = max(max(abs(x - cx), abs(y - cy)) * k for x, y in (merc(lat, lon) for lat, lon in pts))
    peak = m["view"]["peak_extent_km"] * 1000
    near = max(1.6 * peak, 2 * (cheb + 2000))
    far = max(min(4 * near, 100_000), 2 * near)
    return {
        "peak": Tier("peak", peak, 512, 1024, cx, cy, s["lat"]),
        "near": Tier("near", near, 256, 1024, cx, cy, s["lat"]),
        "far": Tier("far", far, 256, 512, cx, cy, s["lat"]),
    }


# --- terrain_hash -----------------------------------------------------------------------------------------------


def to_fixed(x, digits):
    """Number.prototype.toFixed: rounds the exact binary value, ties away from zero; Python's % rounds ties to even."""
    q = Decimal(float(x) + 0.0).quantize(Decimal(1).scaleb(-digits), rounding=ROUND_HALF_UP)
    return f"{q:f}"


def js_number(x):
    """String(x) in JavaScript for an ordinary number: 4478 not 4478.0."""
    x = float(x)
    return str(int(x)) if x.is_integer() else repr(x)


def terrain_hash(m):
    lines = ["v2", m["key"], js_number(m["summit_elevation_m"]), to_fixed(m["view"]["peak_extent_km"], 3)]
    for p in m["route_points"]:
        for lat, lon in [*p.get("via", []), (p["lat"], p["lon"])]:
            lines.append(f"{to_fixed(lat, 6)},{to_fixed(lon, 6)}")
    return hashlib.sha1("\n".join(lines).encode("utf-8")).hexdigest()


# --- Downloads ----------------------------------------------------------------------------------------------------


def fetch(url, dest, body=None, optional=False):
    """Download once into the cache. Retries because S3 and the STAC APIs drop the odd request."""
    dest = Path(dest)
    if dest.exists():
        return dest
    dest.parent.mkdir(parents=True, exist_ok=True)
    headers = {**HEADERS, **({"Content-Type": "application/json"} if body else {})}
    err = None
    for attempt in range(5):
        try:
            req = urllib.request.Request(url, data=body, headers=headers)
            with urllib.request.urlopen(req, timeout=180) as r:
                data = r.read()
            tmp = dest.with_name(dest.name + ".part")
            tmp.write_bytes(data)
            tmp.replace(dest)
            return dest
        except urllib.error.HTTPError as e:
            if e.code in (403, 404) and optional:  # Copernicus has no tile over open sea
                return None
            err = e
        except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
            err = e
        time.sleep(1 + 2 * attempt)
    raise RuntimeError(f"could not fetch {url}: {err}")


def get_json(url, cache, body=None):
    key = hashlib.sha1((url + json.dumps(body, sort_keys=True)).encode()).hexdigest()[:16]
    path = fetch(url, cache / "json" / f"{key}.json", json.dumps(body).encode() if body else None)
    return json.loads(path.read_text())


def fetch_all(jobs):
    with ThreadPoolExecutor(8) as ex:
        return [p for p in ex.map(lambda j: fetch(*j[:2], optional=j[2] if len(j) > 2 else False), jobs) if p]


def write_vrt(paths, dest):
    """Mosaic of north-up tiles in one CRS, so warping averages across tile seams rather than stopping at them."""
    infos = []
    for p in paths:
        with rasterio.open(p) as ds:
            infos.append((p, ds.bounds, ds.width, ds.height, ds.res, ds.crs.to_wkt(), ds.nodata))
    rx = min(i[4][0] for i in infos)
    ry = min(i[4][1] for i in infos)
    left, top = min(i[1].left for i in infos), max(i[1].top for i in infos)
    right, bottom = max(i[1].right for i in infos), min(i[1].bottom for i in infos)
    w, h = round((right - left) / rx), round((top - bottom) / ry)
    src = []
    for p, b, sw, sh, _, _, nd in infos:
        dx, dy = round((b.left - left) / rx), round((top - b.top) / ry)
        dw, dh = round((b.right - b.left) / rx), round((b.top - b.bottom) / ry)
        nodata = f"<NODATA>{nd}</NODATA>" if nd is not None else ""
        src.append(
            f'<ComplexSource><SourceFilename relativeToVRT="0">{p}</SourceFilename><SourceBand>1</SourceBand>'
            f'<SrcRect xOff="0" yOff="0" xSize="{sw}" ySize="{sh}"/>'
            f'<DstRect xOff="{dx}" yOff="{dy}" xSize="{dw}" ySize="{dh}"/>{nodata}</ComplexSource>'
        )
    wkt = infos[0][5].replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text(
        f'<VRTDataset rasterXSize="{w}" rasterYSize="{h}"><SRS>{wkt}</SRS>'
        f"<GeoTransform>{left}, {rx}, 0, {top}, 0, {-ry}</GeoTransform>"
        f'<VRTRasterBand dataType="Float32" band="1"><NoDataValue>-32767</NoDataValue>{"".join(src)}'
        "</VRTRasterBand></VRTDataset>"
    )
    return dest


# --- Elevation sources --------------------------------------------------------------------------------------------
# Each returns rasters to warp: a path rasterio can open, or (array, transform, crs). NaN or nodata = not covered.


def src_swissalti3d(bbox, cache, cfg, res_m):
    """swisstopo 2 m. Switzerland plus a border strip; newest survey year per 1 km tile."""
    url = f"{SWISS_STAC}?bbox={','.join(f'{v:.5f}' for v in bbox)}&limit=100"
    newest = {}
    while url:
        page = get_json(url, cache)
        for f in page["features"]:
            _, year, tile = f["id"].split("_")[:3]
            href = next((a["href"] for k, a in f["assets"].items() if "_2_" in k and k.endswith(".tif")), None)
            if href and (tile not in newest or year > newest[tile][0]):
                newest[tile] = (year, href)
        url = next((ln["href"] for ln in page.get("links", []) if ln["rel"] == "next"), None)
    if not newest:
        return []
    paths = fetch_all([(h, cache / "swissalti3d" / h.rsplit("/", 1)[1]) for _, h in sorted(newest.values())])
    years = sorted({y for y, _ in newest.values()})
    log(f"     swissalti3d: {len(paths)} tiles, survey years {', '.join(years)}")
    key = hashlib.sha1("".join(map(str, paths)).encode()).hexdigest()[:12]
    return [write_vrt(paths, cache / "vrt" / f"swissalti3d-{key}.vrt")]


def src_cop_dem(bbox, cache, cfg, res_m):
    """Copernicus GLO-30 (EGM2008 heights). 1 degree tiles; longitude spacing widens above 50 degrees."""
    jobs = []
    for lat in range(math.floor(bbox[1]), math.floor(bbox[3]) + 1):
        for lon in range(math.floor(bbox[0]), math.floor(bbox[2]) + 1):
            ns, ew = ("N" if lat >= 0 else "S"), ("E" if lon >= 0 else "W")
            name = f"Copernicus_DSM_COG_10_{ns}{abs(lat):02d}_00_{ew}{abs(lon):03d}_00_DEM"
            jobs.append((COP_URL.format(name), cache / "cop_dem" / f"{name}.tif", True))
    paths = fetch_all(jobs)
    key = hashlib.sha1("".join(map(str, paths)).encode()).hexdigest()[:12]
    return [write_vrt(paths, cache / "vrt" / f"cop-{key}.vrt")] if paths else []


def src_terrarium(bbox, cache, cfg, res_m):
    """AWS Terrain Tiles. Pick the zoom whose pixels match the work grid, capped where the data stops improving."""
    lat = (bbox[1] + bbox[3]) / 2
    world = 2 * math.pi * R_EARTH
    z = min(cfg.get("terrarium_zoom", 13), max(1, math.ceil(math.log2(world * math.cos(math.radians(lat)) / 256 / res_m))))

    def tile(lon, la):
        n = 2**z
        y = (1 - math.log(math.tan(math.radians(la)) + 1 / math.cos(math.radians(la))) / math.pi) / 2
        return int((lon + 180) / 360 * n), int(y * n)

    x0, y0 = tile(bbox[0], bbox[3])
    x1, y1 = tile(bbox[2], bbox[1])
    jobs = [
        (TERRARIUM_URL.format(z=z, x=x, y=y), cache / "terrarium" / f"{z}-{x}-{y}.png")
        for y in range(y0, y1 + 1)
        for x in range(x0, x1 + 1)
    ]
    fetch_all(jobs)
    mosaic = np.zeros(((y1 - y0 + 1) * 256, (x1 - x0 + 1) * 256), np.float32)
    for y in range(y0, y1 + 1):
        for x in range(x0, x1 + 1):
            with Image.open(cache / "terrarium" / f"{z}-{x}-{y}.png") as im:
                rgb = np.asarray(im.convert("RGB"), np.float32)
            # Terrarium packs metres as R*256 + G + B/256 - 32768
            h = rgb[..., 0] * 256 + rgb[..., 1] + rgb[..., 2] / 256 - 32768
            mosaic[(y - y0) * 256 : (y - y0 + 1) * 256, (x - x0) * 256 : (x - x0 + 1) * 256] = h
    # Void fills left troughs and spikes a kilometre deep on some steep faces; pull outliers to the local median.
    # A genuine cliff edge sits halfway between its neighbours' median, so it survives.
    for _ in range(6):
        med = ndimage.median_filter(mosaic, size=5)
        bad = np.abs(mosaic - med) > cfg.get("despike_m", 900)
        if not bad.any():
            break
        mosaic[bad] = med[bad]
    res = world / (256 * 2**z)
    tr = Affine(res, 0, -world / 2 + x0 * 256 * res, 0, -res, world / 2 - y0 * 256 * res)
    log(f"     terrarium: z{z}, {len(jobs)} tiles")
    return [(mosaic, tr, MERC)]


def src_ign_lidarhd(bbox, cache, cfg, res_m):
    """IGN MNT LiDAR HD (France; 0.5 m, heights in NGF-IGN69), through the keyless Geoplateforme WMS as float32
    GeoTIFF in Web Mercator. Asked for at half the work grid's pixel so the warp averages rather than aliases;
    outside France (Italy, Switzerland) the service answers -9999, which becomes a gap for the fallback to fill."""
    lat = math.radians((bbox[1] + bbox[3]) / 2)
    px = max(res_m / 2, 1.0) / math.cos(lat)  # Mercator metres per pixel
    x0, y1 = merc(bbox[1], bbox[0])
    x1, y0 = merc(bbox[3], bbox[2])
    x0, x1, y0, y1 = min(x0, x1), max(x0, x1), min(y0, y1), max(y0, y1)
    chunk = IGN_MAX_PX * px
    out = []
    for cy in np.arange(y0, y1, chunk):
        for cx in np.arange(x0, x1, chunk):
            bx = (cx, cy, min(cx + chunk, x1), min(cy + chunk, y1))
            w, h = max(1, round((bx[2] - bx[0]) / px)), max(1, round((bx[3] - bx[1]) / px))
            url = (f"{IGN_WMS}?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS={IGN_LAYER}&STYLES=&CRS=EPSG:3857"
                   f"&BBOX={bx[0]:.2f},{bx[1]:.2f},{bx[2]:.2f},{bx[3]:.2f}&WIDTH={w}&HEIGHT={h}&FORMAT=image/geotiff")
            path = fetch(url, cache / "ign" / f"{hashlib.sha1(url.encode()).hexdigest()[:20]}.tif")
            with rasterio.open(path) as ds:  # a WMS error comes back as XML and fails to open here, loudly
                a = ds.read(1).astype(np.float32)
            a[a < -500] = np.nan
            if np.isfinite(a).any():
                out.append((a, Affine((bx[2] - bx[0]) / w, 0, bx[0], 0, -(bx[3] - bx[1]) / h, bx[3]), MERC))
    log(f"     ign_lidarhd: {len(out)} chunks with data at {px * math.cos(lat):.1f} m")
    return out


SOURCES = {"swissalti3d": src_swissalti3d, "ign_lidarhd": src_ign_lidarhd, "cop_dem": src_cop_dem,
           "terrarium": src_terrarium}


def warp(src, tier, n, resampling, src_nodata=None):
    dst = np.full((n, n), np.nan, np.float32)
    kw = dict(dst_transform=tier.transform(n), dst_crs=MERC, dst_nodata=np.nan, resampling=resampling)
    if isinstance(src, tuple):
        arr, tr, crs = src
        reproject(arr, dst, src_transform=tr, src_crs=crs, src_nodata=np.nan, **kw)
    else:
        with rasterio.open(src) as ds:
            nd = ds.nodata if src_nodata is None else src_nodata
            reproject(rasterio.band(ds, 1), dst, src_nodata=nd, **kw)
    return dst


def source_pixel_m(src):
    if isinstance(src, tuple):
        return abs(src[1].a)  # Terrarium: Mercator metres, which overstates ground size; fine for this choice
    with rasterio.open(src) as ds:
        return ds.res[0] * (111_320 if ds.crs.is_geographic else 1)


def lanczos(a, n):
    return np.asarray(Image.fromarray(np.ascontiguousarray(a, np.float32), "F").resize((n, n), Image.LANCZOS))


def slope_deg(h, pixel_m):
    gy, gx = np.gradient(h, pixel_m)
    return np.degrees(np.arctan(np.hypot(gx, gy)))


def smoothstep(t):
    t = np.clip(t, 0, 1)
    return t * t * (3 - 2 * t)


# --- Heights ------------------------------------------------------------------------------------------------------


class Build:
    def __init__(self, m, cfg, cache, out):
        self.m, self.cfg, self.cache, self.out = m, cfg, cache, out
        self.tiers = plan_tiers(m)
        self.work = {}  # tier name -> composite heights on the OVERSAMPLE grid
        self.offsets = {}  # fallback source -> metres added to match the best source
        self.used = []
        self.report = {}

    def source_layers(self, names, tier):
        n = tier.size * OVERSAMPLE
        layers = []
        for name in names:
            rasters = SOURCES[name](tier.bbox(), self.cache, self.cfg, tier.pixel_m(n))
            lyr = np.full((n, n), np.nan, np.float32)
            for r in rasters:
                # Average when the source is finer than the work grid; a coarser one (GLO-30 under the peak) is
                # interpolated instead, since "averaging" a single pixel copies it and leaves terraces.
                fine = source_pixel_m(r) <= tier.pixel_m(n) * 1.2
                part = warp(r, tier, n, Resampling.average if fine else Resampling.cubic)
                lyr = np.where(np.isnan(lyr), part, lyr)
            lyr[lyr < -500] = np.nan  # stray nodata values that survived as numbers
            if np.isfinite(lyr).any():
                layers.append((name, lyr))
        return layers

    def composite(self, tier, layers):
        """Blend layers best-first. A fallback is shifted by its median difference from the best source on gentle
        ground in the overlap (datums and sensors differ by metres), then feathered in so the hand-over has no step."""
        n = tier.size * OVERSAMPLE
        pm = tier.pixel_m(n)
        name, out = layers[-1]
        out = out + self.offset_for(tier, layers, name, pm)
        if np.isnan(out).any():
            raise RuntimeError(f"{tier.name}: {name} leaves {np.isnan(out).mean():.1%} uncovered; add a fallback")
        for name, lyr in reversed(layers[:-1]):
            valid = np.isfinite(lyr)
            w = smoothstep(ndimage.distance_transform_edt(valid) * pm / FEATHER_M)
            out = np.where(valid, w * np.nan_to_num(lyr) + (1 - w) * out, out)
            self.report.setdefault("coverage", {})[f"{tier.name}.{name}"] = round(float(valid.mean()), 3)
        return out

    def offset_for(self, tier, layers, name, pm):
        if name in self.offsets or len(layers) < 2:
            return self.offsets.get(name, 0.0)
        best_name, best = layers[0]
        _, lyr = layers[-1]
        inner = ndimage.distance_transform_edt(np.isfinite(best)) * pm > FEATHER_M
        gentle = inner & (slope_deg(np.nan_to_num(best), pm) < 20) & np.isfinite(lyr)
        # Lower half only: high up, glaciers have thinned by metres since GLO-30's 2011-15 survey and X-band radar
        # sinks into snow, which says nothing about the datum.
        gentle &= best < np.median(best[gentle])
        d = (best - lyr)[gentle]
        if d.size < 1000:
            return 0.0
        med = float(np.median(d))
        # Applied only if it matters at all; the fallback is shown only outside the better source's coverage.
        self.offsets[name] = round(med, 2) if abs(med) >= 1.0 else 0.0
        self.report.setdefault("offsets", {})[f"{best_name}-{name}"] = {
            "median_m": round(med, 2),
            "mad_m": round(float(np.median(np.abs(d - med))), 2),
            "pixels": int(d.size),
            "applied_m": self.offsets[name],
        }
        return self.offsets[name]

    def heights(self):
        t = self.tiers
        names = self.cfg["elevation"]
        near_layers = self.source_layers(names, t["near"])
        self.work["near"] = self.composite(t["near"], near_layers)
        self.work["peak"] = self.composite(t["peak"], self.source_layers(names, t["peak"]))
        # The far tier starts from the near result, so the two agree wherever they overlap.
        n = t["far"].size * OVERSAMPLE
        inner = warp((self.work["near"], t["near"].transform(self.work["near"].shape[0]), MERC), t["far"], n,
                     Resampling.average)
        far_layers = [("near", inner)] + self.source_layers(self.cfg.get("far_elevation", names), t["far"])
        self.work["far"] = self.composite(t["far"], far_layers)
        self.used = list(dict.fromkeys([*[nm for nm, _ in near_layers], *[nm for nm, _ in far_layers[1:]]]))
        grids = {}
        for k, tier in t.items():
            g = np.clip(np.round(lanczos(self.work[k], tier.size)), -32768, 32767).astype(np.int16)
            grids[k] = g
        return grids

    def summit_max(self, grid):
        tier = self.tiers["peak"]
        s = summit_point(self.m)
        u, v = tier.uv(s["lat"], s["lon"])
        n = grid.shape[0]
        c = (np.arange(n) + 0.5) / n
        dist = np.hypot(c[None, :] - u, c[:, None] - v) * tier.ground_w
        return int(grid[dist <= SUMMIT_RADIUS_M].max())

    # --- Colour -------------------------------------------------------------------------------------------------

    def scenes(self):
        img = self.cfg.get("imagery") or {}
        ids = img.get("scenes") or []
        if not ids and img.get("date"):
            ids = scenes_on(img["date"], self.tiers["far"].bbox(0), self.cache)
        if not ids:
            raise RuntimeError("no Sentinel-2 scenes configured; run with --candidates and pick a date")
        return [get_json(f"{S2_API}/collections/sentinel-2-l2a/items/{i}", self.cache) for i in ids]

    def band(self, items, asset, tier, n, resampling, raw=False):
        """One band warped onto a tier grid, mosaicked across the scenes; cached because it is the slow part."""
        key = hashlib.sha1(f"{[i['id'] for i in items]}{asset}{tier.transform(n)}{n}{resampling}".encode()).hexdigest()
        path = self.cache / "bands" / f"{key[:20]}.npy"
        if path.exists():
            return np.load(path)
        out = np.full((n, n), np.nan, np.float32)
        for it in items:
            a = it["assets"][asset]
            rb = (a.get("raster:bands") or [{}])[0]
            tmp = np.zeros((n, n), np.float32)
            with open_cog(a["href"], tier.pixel_m(n)) as ds:
                reproject(rasterio.band(ds, 1), tmp, src_nodata=0, dst_nodata=0, dst_transform=tier.transform(n),
                          dst_crs=MERC, resampling=resampling)
            # Earth Search has already removed the +1000 DN offset of baseline 04.00+ when it says so, yet still lists
            # offset -0.1; applying it again would push shadows below zero.
            off = 0.0 if it["properties"].get("earthsearch:boa_offset_applied") else rb.get("offset", 0.0)
            v = tmp if raw else tmp * rb.get("scale", 1e-4) + off
            out = np.where(np.isnan(out) & (tmp != 0), v, out)
        path.parent.mkdir(parents=True, exist_ok=True)
        np.save(path, out)
        return out

    def colour(self, tier, items, sun):
        n = tier.color_size
        pm = tier.pixel_m(n)
        # Upsampling (peak) wants a sharp kernel; shrinking 10 m pixels by 8x (far) wants an area average.
        rs = Resampling.lanczos if pm < 20 else Resampling.average
        rgb = np.dstack([self.band(items, b, tier, n, rs) for b in ("red", "green", "blue")])
        swir = self.band(items, "swir16", tier, n, Resampling.bilinear if pm < 20 else Resampling.average)
        scl = self.band(items, "scl", tier, n, Resampling.nearest if pm < 20 else Resampling.mode, raw=True)
        missing = np.isnan(rgb).any(axis=2)
        if missing.mean() > 0.001:
            log(f"warn {tier.name}: {missing.mean():.1%} of the colour image has no scene; filled")
        rgb = fill_nan(rgb)
        swir = fill_nan(swir[..., None])[..., 0]
        dem = lanczos(self.work[tier.name], n)
        corrected, diag, self.deshade_fit = deshade(rgb, swir, dem, pm, *sun, fit=getattr(self, "deshade_fit", None))
        cloud = np.isin(scl, [3, 8, 9, 10])  # SCL cloud shadow, cloud medium/high, cirrus
        diag["cloud_or_shadow_scl"] = round(float(cloud.mean()), 4)
        self.report.setdefault("colour", {})[tier.name] = diag
        return tone(corrected)

    def colours(self):
        items = self.scenes()
        dates = sorted({i["properties"]["datetime"][:10] for i in items})
        if len(dates) != 1:
            raise RuntimeError(f"scenes span several dates {dates}; mosaic one date only")
        sun = (
            float(np.mean([i["properties"]["view:sun_azimuth"] for i in items])),
            float(np.mean([i["properties"]["view:sun_elevation"] for i in items])),
        )
        t = self.tiers
        # Near first: it has the most sunlit and shaded ground to fit on, and every tier then gets the same correction.
        img = {k: self.colour(t[k], items, sun) for k in ("near", "far", "peak")}
        # Same scene and processing everywhere, so tiers differ only in detail. Blend each tier's edge band into the
        # coarser one (peak edge -> near, near footprint inside far -> near) so no square shows where they meet.
        img["peak"] = blend_edge(img["peak"], concentric(img["near"], t["near"].ground_w, t["peak"].ground_w, 1024))
        img["far"] = blend_inner(img["far"], img["near"], t["near"].ground_w / t["far"].ground_w)
        img["peak"] = sharpen(img["peak"])
        return img, [i["id"] for i in items], dates[0], sun

    # --- Output -------------------------------------------------------------------------------------------------

    def run(self):
        key = self.m["key"]
        log(f"{key}: tiers " + ", ".join(f"{k} {v.ground_w / 1000:.2f} km" for k, v in self.tiers.items()))
        grids = self.heights()
        images, scene_ids, scene_date, sun = self.colours()
        normal = normal_map(lanczos(self.work["peak"], 1024), self.tiers["peak"].pixel_m(1024))

        out = self.out / key
        out.mkdir(parents=True, exist_ok=True)
        for k, g in grids.items():
            (out / f"{k}.bin").write_bytes(g.astype("<i2").tobytes())
        for k, im in images.items():
            Image.fromarray(to_u8(im)).save(out / f"{k}.color.webp", "WEBP", quality=86, method=6)
        Image.fromarray(normal).save(out / "peak.normal.webp", "WEBP", quality=90, method=6)

        s = summit_point(self.m)
        meta = {
            "format": 2,
            "key": key,
            "center": {"lat": s["lat"], "lon": s["lon"], "x": round(self.tiers["peak"].cx, 3),
                       "y": round(self.tiers["peak"].cy, 3)},
            "tiers": {
                k: {
                    "size": t.size,
                    "ground_width_m": round(t.ground_w, 3),
                    "mercator_width": round(t.merc_w, 3),
                    "min_m": int(grids[k].min()),
                    "max_m": int(grids[k].max()),
                }
                for k, t in self.tiers.items()
            },
            "summit": {"grid_max_m": self.summit_max(grids["peak"]), "official_m": self.m["summit_elevation_m"]},
            "elevation_sources": self.used,
            "imagery": {"source": "sentinel2", "scenes": scene_ids, "date": scene_date},
            "terrain_hash": terrain_hash(self.m),
        }
        (out / "meta.json").write_text(json.dumps(meta, indent=2) + "\n")
        sizes = {p.name: p.stat().st_size for p in sorted(out.iterdir()) if p.name != "thumb.webp"}
        self.report.update(
            summit=meta["summit"], work_summit_max_m=round(float(np.nanmax(self.work["peak"])), 1),
            sun=[round(sun[0], 1), round(sun[1], 1)], sizes=sizes, total_bytes=sum(sizes.values()),
        )
        (self.cache / f"report-{key}.json").write_text(json.dumps(self.report, indent=2) + "\n")
        log(json.dumps(self.report, indent=2))
        budget = 2.5 * 1024 * 1024
        if sum(sizes.values()) > budget:
            log(f"warn {key}: {sum(sizes.values())} bytes is over the 2.5 MB budget")


def open_cog(href, pixel_m):
    """Open a Sentinel-2 COG at the coarsest overview still twice as sharp as the target grid."""
    with rasterio.open(href) as ds:
        res, facs = ds.res[0], ds.overviews(1)
    level = None
    for i, f in enumerate(facs):
        if res * f * 2 <= pixel_m:
            level = i
    return rasterio.open(href, overview_level=level) if level is not None else rasterio.open(href)


def scenes_on(day, bbox, cache):
    """Every tile of one day over the box, one item each."""
    body = {"collections": ["sentinel-2-l2a"], "bbox": list(bbox), "limit": 100,
            "datetime": f"{day}T00:00:00Z/{day}T23:59:59Z"}
    return sorted(it["id"] for it in one_per_tile(get_json(f"{S2_API}/search", cache, body)["features"]))


def one_per_tile(items):
    """One item per MGRS tile: the fullest one (two passes can clip the same tile at their swath edges, as at Mont
    Blanc on 2025-08-08), then the newest processing."""
    def rank(it):
        return (it["properties"].get("s2:nodata_pixel_percentage") or 0.0, -int(it["id"].split("_")[3]))
    best = {}
    for it in items:
        tile = it["id"].split("_")[1]
        if tile not in best or rank(it) < rank(best[tile]):
            best[tile] = it
    return list(best.values())


def fill_nan(a):
    """Nearest valid neighbour, for the odd missing pixel at a swath edge."""
    bad = np.isnan(a).any(axis=2)
    if not bad.any():
        return a
    idx = ndimage.distance_transform_edt(bad, return_distances=False, return_indices=True)
    return a[idx[0], idx[1]]


# --- De-shading ---------------------------------------------------------------------------------------------------


def illumination(dem, pixel_m, az, el):
    """Direct-sun factor in [0, 1]: cosine of incidence times a soft cast-shadow term from a horizon march."""
    h = ndimage.gaussian_filter(dem, 6 / pixel_m)  # match the photo's ~10 m sharpness so edges don't halo
    gs, ge = np.gradient(h, pixel_m)  # rows grow south, columns east
    azr, elr = math.radians(az), math.radians(el)
    sun = np.array([math.sin(azr) * math.cos(elr), math.cos(azr) * math.cos(elr), math.sin(elr)])  # east, north, up
    norm = np.sqrt(ge**2 + gs**2 + 1)
    cos_i = (-ge * sun[0] + gs * sun[1] + sun[2]) / norm
    # Highest horizon angle towards the sun, sampled one pixel at a time.
    n = h.shape[0]
    rows, cols = np.mgrid[0:n, 0:n].astype(np.float32)
    steps = int(min(n, (h.max() - h.min()) / math.tan(elr) / pixel_m)) + 1
    horizon = np.full(h.shape, -np.inf, np.float32)
    for k in range(1, steps + 1):
        hs = ndimage.map_coordinates(h, [rows - k * math.cos(azr), cols + k * math.sin(azr)], order=1, mode="nearest")
        horizon = np.maximum(horizon, (hs - h) / (k * pixel_m))
    vis = smoothstep((elr - np.arctan(horizon)) / math.radians(3) + 0.5)
    return np.clip(cos_i, 0, 1) * vis, cos_i, vis


STRENGTH = 0.85  # less than a full correction: the renderer's own sun does the rest, and full flattening looks fake
MAX_GAIN = 2.5
SHADE_LIFT = 0.9  # fraction (in log terms) of the measured sun/shade ratio given back to shaded ground
CLASSES = ("snow", "ground")


def deshade(rgb, swir, dem, pixel_m, az, el, fit=None):
    """Take the photo's sunlight out, moderately.

    Sunlit ground: C-correction per band, fitted separately for snow/ice and everything else (their albedos differ
    too much for one line). Shade (self or cast): it is lit by sky alone, so it is dark and blue. Per class and band,
    lift it by the ratio of sunlit to shaded medians in this image, then pull its hue towards nearby sunlit ground of
    the same class (normalised convolution, ~150 m) and smooth it a little, rather than amplify grain.
    Returns the fitted constants too, so the other tiers can reuse them instead of fitting their own."""
    direct, cos_i, vis = illumination(dem, pixel_m, az, el)
    cos_sz = math.sin(math.radians(el))
    ndsi = (rgb[..., 1] - swir) / np.maximum(rgb[..., 1] + swir, 1e-4)
    snow = smoothstep((ndsi - 0.25) / 0.25) * (rgb[..., 1] > 0.05)
    weights = {"snow": snow, "ground": 1 - snow}
    shade = 1 - smoothstep(direct / 0.08)
    diag = {"snow_fraction": round(float(snow.mean()), 3), "shade_fraction": round(float((shade > 0.5).mean()), 3),
            "c": {}, "shade_lift": {}}
    gain = np.zeros_like(rgb)
    lift = np.zeros_like(rgb)
    sunlit, shaded = shade < 0.02, shade > 0.98
    fit = fit or {}
    for cls in CLASSES:
        w = weights[cls]
        sel = (w > 0.9) & sunlit
        ls = []
        # One C per class, fitted on brightness: per-band fits that disagree (one band corrected, another not)
        # tint whole slopes magenta or green.
        c = fit[cls][0] if cls in fit else fit_c(direct[sel], rgb.mean(axis=2)[sel])
        for b in range(3):
            if cls in fit:
                r = fit[cls][1][b]
            else:
                lo = rgb[..., b][(w > 0.9) & shaded]
                r = float(np.median(rgb[..., b][sel]) / max(np.median(lo), 0.005)) if lo.size > 200 and sel.sum() > 200 else 1.0
            if c is None:  # no measurable shading left in sunlit ground (ESA's L2A is terrain-corrected): leave it
                gain[..., b] += w
            else:
                f = np.clip((cos_sz + c) / (np.maximum(direct, 0.08) + c), 1 / MAX_GAIN, MAX_GAIN)
                gain[..., b] += w * f**STRENGTH
            lift[..., b] += w * np.clip(r, 1, 8) ** SHADE_LIFT
            ls.append(round(r, 2))
        diag["c"][cls], diag["shade_lift"][cls] = (None if c is None else round(c, 3)), ls
    out = rgb * gain
    if shaded.any():
        lifted = ndimage.gaussian_filter(rgb * lift, (0.7, 0.7, 0))
        sigma = 150 / pixel_m
        lit = (1 - shade)[..., None]
        hue = np.zeros_like(rgb)
        trust = np.zeros(rgb.shape[:2] + (1,), np.float32)
        for cls in CLASSES:
            w = weights[cls][..., None]
            den = ndimage.gaussian_filter(lit * w, (sigma, sigma, 0))
            local = ndimage.gaussian_filter(out * lit * w, (sigma, sigma, 0)) / np.maximum(den, 1e-4)
            hue += w * local / np.maximum(local.mean(axis=2, keepdims=True), 1e-4)
            trust += w * np.clip(den / np.maximum(ndimage.gaussian_filter(w, (sigma, sigma, 0)), 1e-4), 0, 1)
        own = lifted / np.maximum(lifted.mean(axis=2, keepdims=True), 1e-4)
        hue = np.clip(hue * trust + own * (1 - trust), 0.5, 1.6)  # far from sunlit ground, keep the photo's hue
        mix = 0.7  # mostly the neighbours' hue; a little of its own keeps lichen, debris and ice distinct
        shaded_rgb = lifted.mean(axis=2, keepdims=True) * (hue * mix + own * (1 - mix))
        out = out * (1 - shade[..., None]) + shaded_rgb * shade[..., None]
    diag["gain_p1_p99"] = [round(float(np.percentile(gain, 1)), 2), round(float(np.percentile(gain, 99)), 2)]
    return out, diag, {cls: (diag["c"][cls], diag["shade_lift"][cls]) for cls in CLASSES}


def fit_c(d, v):
    """C = intercept / slope of radiance against direct illumination, from binned medians (robust to albedo mix).
    None when radiance doesn't rise with illumination, or barely: then there is nothing to correct."""
    if d.size < 500:
        return None
    edges = np.percentile(d, np.linspace(2, 98, 13))
    xs, ys = [], []
    for lo, hi in zip(edges[:-1], edges[1:]):
        m = (d >= lo) & (d < hi)
        if m.sum() > 50:
            xs.append(np.median(d[m]))
            ys.append(np.median(v[m]))
    if len(xs) < 4:
        return None
    slope, icept = np.polyfit(xs, ys, 1)
    if slope <= 1e-5 or icept / slope > 2.0:
        return None
    return float(max(icept / slope, 0.15))  # below this the correction is near-Lambertian: too harsh on steep slopes


def srgb(x):
    x = np.clip(x, 0, 1)
    return np.where(x <= 0.0031308, 12.92 * x, 1.055 * np.power(x, 1 / 2.4) - 0.055)


def tone(refl, exposure=1.0, shoulder=0.72, saturation=1.15):
    """Surface reflectance to sRGB. Reflectance is linear light; a soft shoulder keeps texture in bright snow
    (the ready-made 'visual' asset clips it), and a touch of saturation offsets the haze left after correction."""
    x = np.clip(refl * exposure, 0, None)
    lum = x.mean(axis=2, keepdims=True)
    x = np.clip(lum + (x - lum) * saturation, 0, None)
    x = np.where(x > shoulder, shoulder + (1 - shoulder) * np.tanh((x - shoulder) / (1 - shoulder)), x)
    return srgb(x)


def sharpen(img, amount=0.35, sigma=1.0):
    """Restrained unsharp mask: the peak colour is 10 m pixels shown at 7.8 m."""
    return np.clip(img + amount * (img - ndimage.gaussian_filter(img, (sigma, sigma, 0))), 0, 1)


def to_u8(img):
    return (np.clip(img, 0, 1) * 255 + 0.5).astype(np.uint8)


def concentric(img, w_from, w_to, n_to):
    """Sample an image covering w_from at the pixel centres of a concentric, smaller grid w_to wide."""
    n_from = img.shape[0]
    c = ((np.arange(n_to) + 0.5) / n_to - 0.5) * (w_to / w_from) * n_from + n_from / 2 - 0.5
    rr, cc = np.meshgrid(c, c, indexing="ij")
    return np.dstack([ndimage.map_coordinates(img[..., b], [rr, cc], order=1, mode="nearest") for b in range(3)])


def edge_weight(n, frac):
    c = np.arange(n)
    d = np.minimum(c, n - 1 - c) / (frac * n)
    return smoothstep(np.minimum(d[:, None], d[None, :]))[..., None]


def blend_edge(img, coarse):
    w = edge_weight(img.shape[0], EDGE_BLEND)
    return img * w + coarse * (1 - w)


def blend_inner(far, near, ratio):
    """Put the (area-averaged) near image into the far image's middle, feathered at its edge."""
    n = far.shape[0]
    k = near.shape[0] / (ratio * n)  # near pixels per far pixel
    soft = ndimage.gaussian_filter(near, (k / 2, k / 2, 0))
    c = ((np.arange(n) + 0.5) / n - 0.5) / ratio * near.shape[0] + near.shape[0] / 2 - 0.5
    rr, cc = np.meshgrid(c, c, indexing="ij")
    inside = (rr >= 0) & (rr <= near.shape[0] - 1) & (cc >= 0) & (cc <= near.shape[0] - 1)
    sampled = np.dstack([ndimage.map_coordinates(soft[..., b], [rr, cc], order=1, mode="nearest") for b in range(3)])
    d = np.minimum(np.minimum(rr, near.shape[0] - 1 - rr), np.minimum(cc, near.shape[0] - 1 - cc))
    w = (smoothstep(d / (EDGE_BLEND * near.shape[0])) * inside)[..., None]
    return far * (1 - w) + sampled * w


def normal_map(h, pixel_m):
    """x east, y up, z south, stored n * 0.5 + 0.5. Rows grow south, so dh/dz is the row gradient."""
    dz, dx = np.gradient(h, pixel_m)
    n = np.dstack([-dx, np.ones_like(h), -dz])
    n /= np.linalg.norm(n, axis=2, keepdims=True)
    return to_u8(n * 0.5 + 0.5)


# --- Candidates ---------------------------------------------------------------------------------------------------


def search(body, cache):
    """STAC search, following "next" pages (they repeat the POST with a new body)."""
    url, out = f"{S2_API}/search", []
    while url:
        page = get_json(url, cache, body)
        out += page["features"]
        nxt = next((ln for ln in page.get("links", []) if ln["rel"] == "next"), None)
        url, body = (nxt["href"], nxt.get("body", body)) if nxt else (None, None)
    return out


def candidates(m, cfg, cache, keep=30):
    """Contact sheet to choose a scene by eye: the near tier of the clearest dates, ranked by the scenes' own cloud
    mask (SCL) over the peak and then the near tier, with the peak square outlined."""
    tiers = plan_tiers(m)
    start, end = cfg.get("season", ["07-01", "09-10"])
    found = {}
    for year in range(2017, date.today().year + 1):
        span = [(f"{year}-{start}", f"{year}-{end}")] if start <= end else [
            (f"{year}-01-01", f"{year}-{end}"), (f"{year}-{start}", f"{year}-12-31")]
        for a, b in span:
            body = {"collections": ["sentinel-2-l2a"], "limit": 100, "bbox": list(tiers["near"].bbox(0)),
                    "datetime": f"{a}T00:00:00Z/{b}T23:59:59Z", "query": {"eo:cloud_cover": {"lt": 40}}}
            for f in search(body, cache):
                found.setdefault(f["properties"]["datetime"][:10], []).append(f)
    log(f"{m['key']}: {len(found)} dates")
    b = Build(m, cfg, cache, None)
    ranked = []
    for day, items in sorted(found.items()):
        items = sorted(one_per_tile(items), key=lambda it: it["id"])
        try:
            scl = {k: b.band(items, "scl", tiers[k], 200, Resampling.nearest, raw=True) for k in ("peak", "near")}
        except Exception as e:  # noqa: BLE001 - one bad scene shouldn't stop the sheet
            log(f"     {day}: {e}")
            continue
        cover = float(np.isfinite(scl["near"]).mean())
        cloud = {k: float(np.isin(v, [3, 8, 9, 10]).mean()) for k, v in scl.items()}
        log(f"     {day}  cover {cover:.0%}  cloud peak {cloud['peak']:.0%} near {cloud['near']:.0%}")
        if cover > 0.98 and cloud["peak"] < 0.1:
            ranked.append((round(cloud["peak"], 2), cloud["near"], day, items))
    ranked.sort(key=lambda r: r[:2])
    sheet = []
    for cp, cn, day, items in ranked[:keep]:
        rgb = np.dstack([b.band(items, k, tiers["near"], 400, Resampling.average) for k in ("red", "green", "blue")])
        im = Image.fromarray(to_u8(tone(np.nan_to_num(rgb))))
        d = ImageDraw.Draw(im)
        h = 200 * tiers["peak"].ground_w / tiers["near"].ground_w
        d.rectangle((200 - h, 200 - h, 200 + h, 200 + h), outline=(255, 210, 0))
        sun = items[0]["properties"]["view:sun_elevation"]
        d.text((4, 4), f"{day} sun {sun:.0f} cloud peak {cp:.0%} near {cn:.0%}", fill=(255, 40, 40))
        sheet.append(im)
        log(f"keep {day}  cloud peak {cp:.0%} near {cn:.0%}  {' '.join(i['id'] for i in items)}")
    cols = 5
    out = Image.new("RGB", (cols * 400, max(1, math.ceil(len(sheet) / cols)) * 400))
    for i, im in enumerate(sheet):
        out.paste(im, ((i % cols) * 400, (i // cols) * 400))
    path = cache / f"candidates-{m['key']}.jpg"
    out.save(path, quality=85)
    log(f"contact sheet -> {path}")


# --- CLI ----------------------------------------------------------------------------------------------------------


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--only", action="append", default=[], help="mountain key(s), comma separated; repeatable")
    ap.add_argument("--registry", type=Path, default=REPO / "backend/app/expedition/mountains.json")
    ap.add_argument("--sources", type=Path, default=HERE / "sources.json")
    ap.add_argument("--out", type=Path, default=REPO / "frontend/public/terrain")
    ap.add_argument("--cache", type=Path, default=Path(os.environ.get("ASCENT_TERRAIN_CACHE", HERE / ".cache")))
    ap.add_argument("--candidates", action="store_true", help="write a contact sheet of scenes instead of building")
    args = ap.parse_args()

    registry = {m["key"]: m for m in json.loads(args.registry.read_text())["mountains"]}
    sources = json.loads(args.sources.read_text())
    keys = [k.strip() for raw in args.only for k in raw.split(",") if k.strip()] or list(registry)
    unknown = [k for k in keys if k not in registry or k not in sources]
    if unknown:
        sys.exit(f"unknown mountain key(s): {', '.join(unknown)}; known: {', '.join(registry)}")
    args.cache.mkdir(parents=True, exist_ok=True)

    failed = 0
    with rasterio.Env(**GDAL_ENV):
        for k in keys:
            m = registry[k]
            if "view" not in m:
                log(f"FAIL {k}: registry entry has no view block (FORMAT.md)")
                failed += 1
                continue
            try:
                if args.candidates:
                    candidates(m, sources[k], args.cache)
                else:
                    Build(m, sources[k], args.cache, args.out).run()
            except Exception as e:  # noqa: BLE001 - report and carry on with the next mountain
                log(f"FAIL {k}: {e}")
                failed += 1
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
