import { groundY, type Terrain } from "@/lib/terrain";

/**
 * The ground the scene draws, as pure maths: no three.js. The mesh is one
 * watertight rectilinear grid whose lines are dense over the peak tier, medium
 * over the near tier and coarse, growing, over the far one. Camps, route and
 * climber stand on the same triangles through surfaceY, so nothing floats
 * above or sinks into a facet.
 */

export type Detail = "full" | "light";

// Cells across the peak tier. The light grid is for coarse pointers: phones
// are the devices most likely to be thermally throttled, and 192 still
// resolves the Matterhorn's ridges (about 40 m cells).
const PEAK_CELLS: Record<Detail, number> = { full: 384, light: 192 };
// Near-tier cell in world units: the near grid's own pixel (about 50 m) on
// desktop. The far tier starts there and grows, because haze hides it anyway.
const NEAR_STEP: Record<Detail, number> = { full: 0.0625, light: 0.125 };
const FAR_GROWTH = 1.12;
const FAR_MAX_STEP: Record<Detail, number> = { full: 0.9, light: 1.6 };

// Building the grid yields to the browser this often, so a phone keeps
// scrolling while a mountain loads.
const SLICE_MS = 8;

export function detailFor(): Detail {
  return typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches ? "light" : "full";
}

/** Steps of `step` from `from` to `to`, rounded so `to` is hit exactly. */
function even(from: number, to: number, step: number): number[] {
  const n = Math.max(1, Math.round((to - from) / step));
  return Array.from({ length: n }, (_, i) => from + ((to - from) * (i + 1)) / n);
}

/**
 * Grid line positions along one axis, symmetric about the summit. Each tier
 * boundary is a line, so the tier blend never falls across a long cell.
 */
export function gridLines(terrain: Terrain, detail: Detail): number[] {
  const { peak, near, far } = terrain.tiers;
  const p = peak.width / 2;
  const n = near.width / 2;
  const f = far.width / 2;
  const half = [0, ...even(0, p, peak.width / PEAK_CELLS[detail]), ...even(p, n, NEAR_STEP[detail])];
  // Geometric growth, then scaled so the last line lands on the far edge.
  const steps: number[] = [];
  let step = NEAR_STEP[detail];
  for (let x = n; x < f; x += step) {
    step = Math.min(FAR_MAX_STEP[detail], step * FAR_GROWTH);
    steps.push(step);
  }
  const k = (f - n) / steps.reduce((a, b) => a + b, 0);
  let x = n;
  for (const s of steps) half.push((x += s * k));
  half[half.length - 1] = f;
  return [...half.slice(1).reverse().map((v) => -v), ...half];
}

/** Everything the mesh needs, built once per terrain and detail level. */
export interface Surface {
  detail: Detail;
  lines: number[];
  positions: Float32Array;
  normals: Float32Array;
  /** 0–1 per vertex: how open the sky is above it, from the local concavity. */
  ao: Float32Array;
  index: Uint32Array;
  /** Main-thread time spent building, and the longest slice of it. */
  buildMs: number;
  longestSliceMs: number;
}

const cache = new WeakMap<Terrain, Map<Detail, Promise<Surface>>>();

export function loadSurface(terrain: Terrain, detail: Detail): Promise<Surface> {
  let byDetail = cache.get(terrain);
  if (!byDetail) cache.set(terrain, (byDetail = new Map()));
  let hit = byDetail.get(detail);
  if (!hit) byDetail.set(detail, (hit = buildSurface(terrain, detail)));
  return hit;
}

async function buildSurface(terrain: Terrain, detail: Detail): Promise<Surface> {
  const lines = gridLines(terrain, detail);
  const side = lines.length;
  const count = side * side;
  const positions = new Float32Array(count * 3);
  const normals = new Float32Array(count * 3);
  const ao = new Float32Array(count);
  const index = new Uint32Array((side - 1) * (side - 1) * 6);

  let buildMs = 0;
  let longestSliceMs = 0;
  let sliceStart = performance.now();
  const maybeYield = async () => {
    const spent = performance.now() - sliceStart;
    if (spent < SLICE_MS) return;
    buildMs += spent;
    longestSliceMs = Math.max(longestSliceMs, spent);
    await new Promise((r) => setTimeout(r, 0));
    sliceStart = performance.now();
  };

  for (let b = 0; b < side; b++) {
    const z = lines[b];
    for (let a = 0; a < side; a++) {
      const i = (b * side + a) * 3;
      positions[i] = lines[a];
      positions[i + 1] = groundY(terrain, lines[a], z);
      positions[i + 2] = z;
    }
    await maybeYield();
  }

  const y = (a: number, b: number) => positions[(b * side + a) * 3 + 1];
  // How far apart the concavity probe looks, in lines: about 60 m on the
  // desktop peak grid. Coarser grids look further, which is what haze wants.
  const R = detail === "full" ? 3 : 2;
  for (let b = 0; b < side; b++) {
    for (let a = 0; a < side; a++) {
      const k = b * side + a;
      // Smooth normals by central differences over the uneven spacing,
      // one-sided at the edge.
      const aw = Math.max(0, a - 1);
      const ae = Math.min(side - 1, a + 1);
      const bn = Math.max(0, b - 1);
      const bs = Math.min(side - 1, b + 1);
      const dx = (y(ae, b) - y(aw, b)) / (lines[ae] - lines[aw]);
      const dz = (y(a, bs) - y(a, bn)) / (lines[bs] - lines[bn]);
      const len = Math.hypot(dx, 1, dz);
      normals[k * 3] = -dx / len;
      normals[k * 3 + 1] = 1 / len;
      normals[k * 3 + 2] = -dz / len;

      // Gullies and cirques see less sky. Concavity over distance is a slope,
      // so the darkening is the same whatever the local line spacing.
      const a0 = Math.max(0, a - R);
      const a1 = Math.min(side - 1, a + R);
      const b0 = Math.max(0, b - R);
      const b1 = Math.min(side - 1, b + R);
      const here = y(a, b);
      const cav =
        (y(a0, b) - here) / (lines[a] - lines[a0] || 1) +
        (y(a1, b) - here) / (lines[a1] - lines[a] || 1) +
        (y(a, b0) - here) / (lines[b] - lines[b0] || 1) +
        (y(a, b1) - here) / (lines[b1] - lines[b] || 1);
      ao[k] = 1 - Math.min(0.55, Math.max(0, cav * 0.22));
    }
    await maybeYield();
  }

  // Wound so faces point up (+y) in a right-handed x-east, z-south frame, and
  // split along the q–r diagonal exactly as surfaceY splits them.
  let j = 0;
  for (let b = 0; b < side - 1; b++) {
    for (let a = 0; a < side - 1; a++) {
      const p = b * side + a;
      const q = p + 1;
      const r = p + side;
      const s = r + 1;
      index[j++] = p;
      index[j++] = r;
      index[j++] = q;
      index[j++] = q;
      index[j++] = r;
      index[j++] = s;
    }
  }
  const last = performance.now() - sliceStart;
  buildMs += last;
  longestSliceMs = Math.max(longestSliceMs, last);
  // Visible in the browser's performance tools, next to the long tasks.
  performance.measure(`terrain mesh ${terrain.meta.key} ${detail}`, {
    start: performance.now() - buildMs,
    duration: buildMs,
    detail: { longestSliceMs, vertices: side * side },
  });
  return { detail, lines, positions, normals, ao, index, buildMs, longestSliceMs };
}

/** Index of the grid line at or below `x`, or -1 when `x` is off the grid. */
function cellIndex(lines: number[], x: number): number {
  if (x < lines[0] || x > lines[lines.length - 1]) return -1;
  let lo = 0;
  let hi = lines.length - 2;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (lines[mid] <= x) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** World y of the drawn triangles at world (x, z), or null off the grid. */
export function surfaceY(surface: Surface, x: number, z: number): number | null {
  const { lines, positions } = surface;
  const a = cellIndex(lines, x);
  const b = cellIndex(lines, z);
  if (a < 0 || b < 0) return null;
  const side = lines.length;
  const fu = (x - lines[a]) / (lines[a + 1] - lines[a]);
  const fv = (z - lines[b]) / (lines[b + 1] - lines[b]);
  const at = (k: number) => positions[k * 3 + 1];
  const p = at(b * side + a);
  const q = at(b * side + a + 1);
  const r = at((b + 1) * side + a);
  const s = at((b + 1) * side + a + 1);
  return fu + fv <= 1 ? p + (q - p) * fu + (r - p) * fv : s + (r - s) * (1 - fu) + (q - s) * (1 - fv);
}
