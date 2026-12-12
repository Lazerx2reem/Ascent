# Terrain format v2

The contract between three pieces: the mountain registry (`backend/app/expedition/mountains.json`), the offline build
tool (`tools/terrain/`), and the scene (`frontend/lib/terrain.ts`, `frontend/components/expedition/`). Change it here
first, then in all three.

## Registry additions

Every mountain gains a `view` block. `RoutePoint` gains an optional `via`.

```json
"view": {
  "viewpoint": { "name": "Zermatt", "lat": 46.0207, "lon": 7.7491 },
  "distance_km": 6.0,
  "camera_elevation_m": 3300,
  "target_elevation_m": 3700,
  "frame_width_km": 4.5,
  "frame_height_km": 2.4,
  "sun": { "azimuth_deg": 110, "elevation_deg": 32 },
  "height_scale": 1.0,
  "peak_extent_km": 8
}
```

- `viewpoint`: a real place the mountain is famous from. It gives the camera's *bearing* from the summit and a caption.
  The camera itself stands `distance_km` (horizontal) from the summit on that bearing, at `camera_elevation_m`.
- `target_elevation_m`: the camera looks at this elevation on the summit's vertical axis.
- `frame_width_km` × `frame_height_km`: the region at the summit's distance that must be visible whatever the
  container's shape. The field of view is whatever fits both.
- `sun.azimuth_deg`: compass bearing the light comes *from* (0 north, 90 east). Elevation above the horizon.
- `height_scale`: vertical scale, 1.0 to 1.25. Camera, target and frame heights are true metres and get the same scale.
- `peak_extent_km`: ground width of the detailed square centred on the summit.

`via` on a route point is a list of `[lat, lon]` waypoints between the *previous* point and this one, so the drawn line
follows ridges. Default empty, and not allowed on the start. It never affects progress, which is measured between points.

## Projection

All tiers are north-up squares in Web Mercator (EPSG:3857), concentric on the summit route point.

- `mercator_width = ground_width_m / cos(summit_lat)`. `center.x` and `center.y` are EPSG:3857 metres, to the millimetre.
- For any lat/lon: `u = (X - center.x) / width + 0.5`, `v = 0.5 - (Y - center.y) / width`, with X, Y in EPSG:3857
  metres. (0, 0) is the north-west corner and v grows south.
- Pixel `i` of a tier is centred at `(i + 0.5) / size`. Row 0 is north. Height grids and images share this convention.

| Tier | Ground width | Height grid | Colour image |
|---|---|---|---|
| `peak` | `view.peak_extent_km` | 512² | 1024² |
| `near` | `max(1.6 × peak, 2 × (farthest route or via point from the summit, as Chebyshev distance, + 2 km))` | 256² | 1024² |
| `far` | `min(4 × near, 100 km)`, never less than `2 × near` | 256² | 512² |

## Files

`frontend/public/terrain/<key>/`

| File | Content |
|---|---|
| `meta.json` | Below |
| `peak.bin`, `near.bin`, `far.bin` | int16 little-endian metres above sea level, row-major |
| `peak.color.webp`, `near.color.webp`, `far.color.webp` | sRGB satellite colour with the photo's own shading reduced |
| `peak.normal.webp` | 1024² normals from the best source elevation at height scale 1. Axes x east, y up, z south, stored `n * 0.5 + 0.5`, linear. For scale `k` use `normalize(n.x, n.y / k, n.z)` |
| `thumb.webp` | Famous view, 640×360, captured from the finished scene. Not made by the Python tool |

Budget: everything except `thumb.webp` totals 2.5 MB at most; aim for 1–2 MB.

```json
{
  "format": 2,
  "key": "matterhorn",
  "center": { "lat": 45.97639, "lon": 7.65861, "x": 0.0, "y": 0.0 },
  "tiers": {
    "peak": { "size": 512, "ground_width_m": 8000, "mercator_width": 0.0, "min_m": 0, "max_m": 0 },
    "near": { "size": 256, "ground_width_m": 0, "mercator_width": 0.0, "min_m": 0, "max_m": 0 },
    "far":  { "size": 256, "ground_width_m": 0, "mercator_width": 0.0, "min_m": 0, "max_m": 0 }
  },
  "summit": { "grid_max_m": 0, "official_m": 4478 },
  "elevation_sources": ["swissalti3d", "cop_dem"],
  "imagery": { "source": "sentinel2", "scenes": ["..."], "date": "YYYY-MM-DD" },
  "terrain_hash": "..."
}
```

`summit.grid_max_m` is the highest peak-grid value within 300 m of the summit point.

## `terrain_hash`

Says whether the files still match the registry. It must be identical from Python and JavaScript, so it is built from
fixed-decimal text, not serialized JSON. Decimals round as JavaScript's `toFixed` does, and the summit
elevation is printed as JavaScript's `String(n)` (4478, never 4478.0). SHA-1 hex of these lines joined with `\n`, UTF-8, no trailing newline:

```
v2
<key>
<summit_elevation_m>
<peak_extent_km, 3 decimals>
<lat, 6 decimals>,<lon, 6 decimals>     one line per route point in order, each preceded by its own via points
```

The camera, sun and captions are not in it: changing those needs no rebuild.

## World space

- x east, y up, z south. The origin is the summit's vertical axis, at sea level times scale minus a floor, the far
  tier's `min_m` at the same scale.
- The peak tier is 10 units wide, so `metres_per_unit = peak.ground_width_m / 10`, shared by horizontal and vertical.
- The world is flat: Earth's curvature (about 150 m at the far cameras) is ignored.

## Credits

The registry's `sources` name the credit lines shown under the scene. Sentinel's notice carries the imagery year, so its
keys do too: `sentinel2_2025`. It must match `imagery.date`. `osm` is required wherever camps or `via` points come from
OpenStreetMap, which is every mountain but the Matterhorn. `ign_lidarhd` must give the date IGN last updated the
dataset before the download, as its licence requires: change it if Mont Blanc is ever downloaded again.

## Check

`npm run terrain:check` in `frontend/` is offline and fails on: missing or wrong-sized files (`thumb.webp` included), a
stale hash, a summit more than 1.5% from official, or a folder over budget.
