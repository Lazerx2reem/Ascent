/**
 * Client-side access to the v2 terrain written by tools/terrain/ (the contract
 * is tools/terrain/FORMAT.md). Deliberately free of three.js and React so the
 * projection and sampling maths can be reused and tested anywhere.
 *
 * World space, from FORMAT.md: x east, y up, z south, origin on the summit's
 * vertical axis. The peak tier is WORLD_SIZE units wide and one unit is the
 * same number of metres horizontally and vertically (before height_scale).
 */

export type TierName = "peak" | "near" | "far";
export const TIERS: TierName[] = ["peak", "near", "far"];

export interface TierMeta {
  size: number;
  ground_width_m: number;
  mercator_width: number;
  min_m: number;
  max_m: number;
}

/** meta.json as tools/terrain/build.py writes it. */
export interface TerrainMeta {
  format: 2;
  key: string;
  /** Summit route point; x and y are EPSG:3857 metres. */
  center: { lat: number; lon: number; x: number; y: number };
  tiers: Record<TierName, TierMeta>;
  summit: { grid_max_m: number; official_m: number };
  elevation_sources: string[];
  imagery: { source: string; scenes: string[]; date: string };
  terrain_hash: string;
}

export interface Tier {
  meta: TierMeta;
  heights: Int16Array;
  /** Edge length in world units; tiers are concentric squares on the summit. */
  width: number;
  color: ImageBitmap;
}

export interface Terrain {
  meta: TerrainMeta;
  tiers: Record<TierName, Tier>;
  /** World-space normals of the peak tier at height scale 1 (FORMAT.md). */
  normal: ImageBitmap;
  heightScale: number;
  metresPerUnit: number;
  /** World y of sea level is -floorY: the far tier's lowest point sits at y = 0. */
  floorY: number;
}

/** Scene-space edge length of the peak tier; cameras and markers scale to it. */
export const WORLD_SIZE = 10;

/**
 * Where one tier hands over to the next, as a fraction of the inner tier's
 * half-width (Chebyshev distance from the summit axis). The blend finishes
 * before the last half pixel so the inner grid's clamped edge is never used.
 * The terrain shader blends colour with the same numbers.
 */
export const FEATHER: [number, number] = [0.86, 0.985];

/** Thrown when a mountain has no v2 terrain yet, so the loader can stay calm about it. */
export class TerrainMissing extends Error {}

const cache = new Map<string, Promise<Terrain>>();

/**
 * Fetch and decode a mountain's terrain once per page load. A rejected load is
 * evicted so a transient network failure does not poison later attempts.
 */
export function loadTerrain(key: string, heightScale: number): Promise<Terrain> {
  const id = `${key}@${heightScale}`;
  const hit = cache.get(id);
  if (hit) return hit;
  const pending = fetchTerrain(key, heightScale);
  cache.set(id, pending);
  pending.catch(() => {
    if (cache.get(id) === pending) cache.delete(id);
  });
  return pending;
}

async function fetchTerrain(key: string, heightScale: number): Promise<Terrain> {
  const base = `/terrain/${key}/`;
  // meta.json is the one unversioned file, so it always revalidates (a 304
  // when unchanged); the hash inside it then versions every other URL, which
  // means a rebuilt mountain can never mix fresh heights with stale images.
  const metaRes = await fetch(`${base}meta.json`, { cache: "no-cache" });
  if (metaRes.status === 404) throw new TerrainMissing(`No v2 terrain for "${key}" yet`);
  if (!metaRes.ok) throw new Error(`Terrain metadata for "${key}" failed to load (HTTP ${metaRes.status})`);
  const meta = (await metaRes.json()) as TerrainMeta;
  const url = (name: string) => `${base}${name}?v=${meta.terrain_hash}`;

  const [heights, colors, normal] = await Promise.all([
    Promise.all(TIERS.map((t) => fetchHeights(url(`${t}.bin`), meta.tiers[t].size, `${key} ${t} heights`))),
    Promise.all(TIERS.map((t) => fetchImage(url(`${t}.color.webp`)))),
    fetchImage(url("peak.normal.webp")),
  ]);

  const peakWidth = meta.tiers.peak.mercator_width;
  const tiers = Object.fromEntries(
    TIERS.map((t, i) => [
      t,
      {
        meta: meta.tiers[t],
        heights: heights[i],
        width: (meta.tiers[t].mercator_width / peakWidth) * WORLD_SIZE,
        color: colors[i],
      },
    ])
  ) as Record<TierName, Tier>;

  const metresPerUnit = meta.tiers.peak.ground_width_m / WORLD_SIZE;
  return {
    meta,
    tiers,
    normal,
    heightScale,
    metresPerUnit,
    floorY: (meta.tiers.far.min_m * heightScale) / metresPerUnit,
  };
}

async function fetchHeights(url: string, size: number, what: string): Promise<Int16Array> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${what} failed to load (HTTP ${res.status})`);
  const buffer = await res.arrayBuffer();
  if (buffer.byteLength !== size * size * 2) {
    throw new Error(`${what} are ${buffer.byteLength} bytes, expected ${size * size * 2}`);
  }
  // int16 little-endian; Int16Array reads host order, little-endian on every
  // platform a browser runs on, so no byte swapping.
  return new Int16Array(buffer);
}

async function fetchImage(url: string): Promise<ImageBitmap> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} failed to load (HTTP ${res.status})`);
  // Decoded off the main thread. No colour conversion: the normal map is
  // data, and the colour images are tagged sRGB on the texture instead.
  return createImageBitmap(await res.blob(), {
    colorSpaceConversion: "none",
    premultiplyAlpha: "none",
  });
}

const EARTH_RADIUS = 6378137;
const toRad = (deg: number): number => (deg * Math.PI) / 180;

/** World x/z (y is left to the caller) of a lat/lon, through EPSG:3857 like the build tool. */
export function latLonToWorld(terrain: Terrain, lat: number, lon: number): { x: number; z: number } {
  const { center, tiers } = terrain.meta;
  const X = EARTH_RADIUS * toRad(lon);
  const Y = EARTH_RADIUS * Math.log(Math.tan(Math.PI / 4 + toRad(lat) / 2));
  const scale = WORLD_SIZE / tiers.peak.mercator_width;
  return { x: (X - center.x) * scale, z: -(Y - center.y) * scale };
}

/** Bilinear metres at world (x, z) in one tier, clamped to its edge pixels. */
function sampleTier(tier: Tier, x: number, z: number): number {
  const { heights } = tier;
  const size = tier.meta.size;
  const last = size - 1;
  const gx = Math.min(last, Math.max(0, (x / tier.width + 0.5) * size - 0.5));
  const gz = Math.min(last, Math.max(0, (z / tier.width + 0.5) * size - 0.5));
  const x0 = Math.floor(gx);
  const z0 = Math.floor(gz);
  const x1 = Math.min(x0 + 1, last);
  const z1 = Math.min(z0 + 1, last);
  const fx = gx - x0;
  const fz = gz - z0;
  const top = heights[z0 * size + x0] * (1 - fx) + heights[z0 * size + x1] * fx;
  const bottom = heights[z1 * size + x0] * (1 - fx) + heights[z1 * size + x1] * fx;
  return top * (1 - fz) + bottom * fz;
}

export function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** Weight of the inner tier at Chebyshev distance `c` from the summit axis. */
export function innerWeight(c: number, innerWidth: number): number {
  const half = innerWidth / 2;
  return 1 - smoothstep(FEATHER[0] * half, FEATHER[1] * half, c);
}

/**
 * Metres above sea level anywhere in the scene: peak, then near, then far,
 * each feathered into the next so the tiers never meet at a step.
 */
export function heightAt(terrain: Terrain, x: number, z: number): number {
  const { peak, near, far } = terrain.tiers;
  const c = Math.max(Math.abs(x), Math.abs(z));
  const wNear = innerWeight(c, near.width);
  if (wNear === 0) return sampleTier(far, x, z);
  const wPeak = innerWeight(c, peak.width);
  let h = wPeak === 1 ? sampleTier(peak, x, z) : sampleTier(near, x, z);
  if (wPeak > 0 && wPeak < 1) h += (sampleTier(peak, x, z) - h) * wPeak;
  if (wNear < 1) {
    const f = sampleTier(far, x, z);
    h = f + (h - f) * wNear;
  }
  return h;
}

/** World y of an elevation in metres. Camera, target and frame heights take the same scale. */
export function metresToY(terrain: Terrain, metres: number): number {
  return (metres * terrain.heightScale) / terrain.metresPerUnit - terrain.floorY;
}

/** World y of the smooth (bilinear) ground at world (x, z). */
export function groundY(terrain: Terrain, x: number, z: number): number {
  return metresToY(terrain, heightAt(terrain, x, z));
}
