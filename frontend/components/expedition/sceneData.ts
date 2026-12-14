import { campStatus, SCENE_PALETTE } from "@/lib/mountains";
import { groundY, latLonToWorld, type Terrain } from "@/lib/terrain";
import type { Expedition, Mountain, PointKind, StageStatus } from "@/lib/types";
import { surfaceY, type Surface } from "./terrainGrid";

/**
 * Everything the 3D scene needs, computed once per terrain + expedition pair.
 * Kept free of three.js so the SVG fallback and tests can share the maths.
 */

export type Vec3 = [number, number, number];

export interface SceneCamp {
  pointIndex: number;
  name: string;
  kind: PointKind;
  elevation_m: number;
  status: StageStatus | "start";
  position: Vec3;
}

export interface SceneData {
  camps: SceneCamp[];
  /**
   * segments[i] runs from route point i to i + 1 along its `via` waypoints,
   * draped on the drawn surface and resampled at equal steps of 3D length,
   * so a fraction of the samples is the same fraction of the distance.
   */
  segments: Vec3[][];
  /** Where the climber sits, or null when there is no expedition to show. */
  position: { segment: number; fraction: number } | null;
}

// The route floats a few metres above the triangles so it never z-fights
// with them; markers are lifted by their own radius in their components.
const ROUTE_LIFT = 0.008;
// Drape step in world units (about 16 m): finer than the desktop peak grid,
// so the line follows every facet it crosses.
const STEP = 0.02;
const MIN_SAMPLES = 12;

// SCENE_PALETTE carries no trailhead token; the timeline draws it steel-400.
const CAMP_START = "#8B9AA3";

/** World position on the surface the mesh actually draws. */
function onSurface(terrain: Terrain, surface: Surface, x: number, z: number, lift: number): Vec3 {
  return [x, (surfaceY(surface, x, z) ?? groundY(terrain, x, z)) + lift, z];
}

// A straight chord between two waypoints crosses every small gully and rib
// on the way, where the real path contours round them. Seen end-on from the
// famous viewpoint, a dip of 20-30 m reads as a hook or loop in the line.
// Closing the height profile (a running max, then a running min, over this
// many samples either side, about 65 m) fills gullies narrower than that
// while keeping ridges and the overall climb exactly where they are.
const CLOSE_SAMPLES = 4;

function runningExtreme(h: number[], r: number, pick: (a: number, b: number) => number): number[] {
  return h.map((_, i) => {
    let v = h[i];
    for (let k = Math.max(0, i - r); k <= Math.min(h.length - 1, i + r); k++) v = pick(v, h[k]);
    return v;
  });
}

/** Drape a horizontal polyline, then resample it evenly by draped length. */
function drape(terrain: Terrain, surface: Surface, corners: { x: number; z: number }[]): Vec3[] {
  const dense: Vec3[] = [];
  for (let i = 0; i + 1 < corners.length; i++) {
    const a = corners[i];
    const b = corners[i + 1];
    const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / STEP));
    for (let k = i === 0 ? 0 : 1; k <= n; k++) {
      const t = k / n;
      dense.push(onSurface(terrain, surface, a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t, ROUTE_LIFT));
    }
  }
  if (dense.length < 2) dense.push(dense[0]);
  // Fill narrow dips; the ends stay on their camps because a closing never
  // lowers a point and the camps sit at the ends of the profile.
  const closed = runningExtreme(
    runningExtreme(dense.map((p) => p[1]), CLOSE_SAMPLES, Math.max),
    CLOSE_SAMPLES,
    Math.min
  );
  closed[0] = dense[0][1];
  closed[closed.length - 1] = dense[dense.length - 1][1];
  dense.forEach((p, i) => (p[1] = closed[i]));
  const cum = [0];
  for (let i = 1; i < dense.length; i++) {
    const [x0, y0, z0] = dense[i - 1];
    const [x1, y1, z1] = dense[i];
    cum.push(cum[i - 1] + Math.hypot(x1 - x0, y1 - y0, z1 - z0));
  }
  const total = cum[cum.length - 1];
  const n = Math.max(MIN_SAMPLES, Math.ceil(total / STEP) + 1);
  const out: Vec3[] = [];
  let j = 0;
  for (let k = 0; k < n; k++) {
    const d = (total * k) / (n - 1);
    while (j < cum.length - 2 && cum[j + 1] < d) j++;
    const t = Math.min(1, cum[j + 1] > cum[j] ? (d - cum[j]) / (cum[j + 1] - cum[j]) : 0);
    const lerp = (c: number) => dense[j][c] + (dense[j + 1][c] - dense[j][c]) * t;
    const x = lerp(0);
    const z = lerp(2);
    // Never below the drawn surface: the chord between two samples can cut
    // under a convex facet.
    const floor = onSurface(terrain, surface, x, z, ROUTE_LIFT)[1];
    out.push([x, Math.max(lerp(1), floor), z]);
  }
  return out;
}

export function buildSceneData(
  terrain: Terrain,
  surface: Surface,
  mountain: Mountain,
  expedition: Expedition | null | undefined
): SceneData {
  const points = mountain.route_points;
  const xz = points.map((p) => latLonToWorld(terrain, p.lat, p.lon));

  const camps: SceneCamp[] = points.map((point, i) => {
    // Without an expedition this is the picker: show the whole route as reached
    // so it reads as a finished line rather than a locked one.
    const status: SceneCamp["status"] = expedition
      ? campStatus(expedition, i)
      : i === 0
        ? "start"
        : "complete";
    return {
      pointIndex: i,
      name: point.name,
      kind: point.kind,
      elevation_m: point.elevation_m,
      status,
      position: onSurface(terrain, surface, xz[i].x, xz[i].z, 0),
    };
  });

  const segments: Vec3[][] = [];
  for (let i = 0; i + 1 < points.length; i++) {
    const via = (points[i + 1].via ?? []).map(([lat, lon]) => latLonToWorld(terrain, lat, lon));
    segments.push(drape(terrain, surface, [xz[i], ...via, xz[i + 1]]));
  }

  return {
    camps,
    segments,
    position: expedition
      ? { segment: expedition.position.segment_index, fraction: expedition.position.fraction }
      : null,
  };
}

/** Linear interpolation between the two samples nearest `fraction` along a segment. */
export function pointAlong(segment: Vec3[], fraction: number): Vec3 {
  const last = segment.length - 1;
  if (last < 0) return [0, 0, 0];
  const at = Math.min(1, Math.max(0, fraction)) * last;
  const i0 = Math.floor(at);
  const i1 = Math.min(i0 + 1, last);
  const t = at - i0;
  const a = segment[i0];
  const b = segment[i1];
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

/**
 * Split the animated route scalar (segment + fraction) back into a segment
 * index and fraction, clamped so a summited expedition (scalar == segment
 * count) lands on the end of the last segment instead of off the route.
 */
export function locateOnRoute(
  segmentCount: number,
  scalar: number
): { segment: number; fraction: number } {
  if (segmentCount <= 0) return { segment: 0, fraction: 0 };
  const segment = Math.min(segmentCount - 1, Math.max(0, Math.floor(scalar)));
  return { segment, fraction: Math.min(1, Math.max(0, scalar - segment)) };
}

/** Marker colour for a camp; shared by the 3D marker and the SVG fallback. */
export function campColor(camp: Pick<SceneCamp, "status" | "kind">): string {
  switch (camp.status) {
    case "start":
      return CAMP_START;
    case "complete":
      return camp.kind === "summit" ? SCENE_PALETTE.summitReached : SCENE_PALETTE.campReached;
    case "active":
      return SCENE_PALETTE.campCurrent;
    case "locked":
      return SCENE_PALETTE.campLocked;
  }
}
