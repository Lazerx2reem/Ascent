import { groundY, latLonToWorld, metresToY, type Terrain } from "@/lib/terrain";
import type { MountainView } from "@/lib/types";
import type { SceneData, Vec3 } from "./sceneData";

/**
 * Camera framings as pure maths. A pose orbits its target: azimuth is the
 * compass-style angle of the camera seen from the target (atan2 of x over z),
 * elevation is above the horizontal, fov is vertical in degrees.
 */
export interface Pose {
  target: Vec3;
  azimuth: number;
  elevation: number;
  distance: number;
  fov: number;
  /** The famous view's sway either side, in radians (see driftFor). */
  drift?: number;
}

/** The camera never gets closer to the ground than this (world units, about 100 m). */
export const CLEARANCE = 0.12;

const deg = (rad: number) => (rad * 180) / Math.PI;

export function poseToPosition(p: Pose): Vec3 {
  const h = Math.cos(p.elevation) * p.distance;
  return [
    p.target[0] + Math.sin(p.azimuth) * h,
    p.target[1] + Math.sin(p.elevation) * p.distance,
    p.target[2] + Math.cos(p.azimuth) * h,
  ];
}

export function poseFrom(position: Vec3, target: Vec3, fov: number): Pose {
  const dx = position[0] - target[0];
  const dy = position[1] - target[1];
  const dz = position[2] - target[2];
  const h = Math.hypot(dx, dz);
  return {
    target,
    azimuth: Math.atan2(dx, dz),
    elevation: Math.atan2(dy, h),
    distance: Math.hypot(h, dy),
    fov,
  };
}

/**
 * The famous view, exactly as FORMAT.md defines it: the camera stands
 * distance_km from the summit on the bearing to the viewpoint, at
 * camera_elevation_m (raised if the ground there is higher), looks at
 * target_elevation_m on the summit's axis, and the field of view is whatever
 * fits frame_width × frame_height at the summit for this container's shape.
 */
export function famousPose(terrain: Terrain, view: MountainView, aspect: number): Pose {
  const mpu = terrain.metresPerUnit;
  const vp = latLonToWorld(terrain, view.viewpoint.lat, view.viewpoint.lon);
  const bearing = Math.hypot(vp.x, vp.z) > 1e-6 ? Math.atan2(vp.x, vp.z) : 0;
  const horizontal = (view.distance_km * 1000) / mpu;
  const x = Math.sin(bearing) * horizontal;
  const z = Math.cos(bearing) * horizontal;
  let y = Math.max(metresToY(terrain, view.camera_elevation_m), groundY(terrain, x, z) + CLEARANCE);
  const target: Vec3 = [0, metresToY(terrain, view.target_elevation_m), 0];
  // The summit must stay in sight across the whole drift: if a ridge in
  // front hides it from the given height, rise until it doesn't.
  const summit: Vec3 = [0, groundY(terrain, 0, 0), 0];
  const drift = driftFor(terrain, horizontal);
  const step = 50 / (mpu / terrain.heightScale);
  for (let k = 0; k < 60 && !summitInSight(terrain, x, y, z, summit, drift); k++) y += step;
  const pose = poseFrom([x, y, z], target, 40);
  const halfW = (view.frame_width_km * 500) / mpu;
  const halfH = (view.frame_height_km * 500 * terrain.heightScale) / mpu;
  const tanV = Math.max(halfH, halfW / aspect) / pose.distance;
  return { ...pose, fov: deg(2 * Math.atan(tanV)), drift };
}

// The famous view sways up to 5 degrees either side, but never more than
// 800 m sideways: from 18 km out, 5 degrees would carry a camera standing in
// a valley (Laguna de Horcones) into its walls.
const DRIFT_RAD = (5 * Math.PI) / 180;
const DRIFT_SIDEWAYS_M = 800;
const SIGHT_STEPS = 96;
// The summit's own massif may hide part of the top (Kilimanjaro's crater
// rim, Denali's North Peak in front of the South Peak): only ground in the
// first 85% of the line of sight counts as something in the way.
const SIGHT_UNTIL = 0.85;

function driftFor(terrain: Terrain, horizontal: number): number {
  return Math.min(DRIFT_RAD, DRIFT_SIDEWAYS_M / (horizontal * terrain.metresPerUnit));
}

/** True when no ground rises above the line from the camera to the summit, at either end of the drift or between. */
function summitInSight(terrain: Terrain, x: number, y: number, z: number, summit: Vec3, drift: number): boolean {
  const r = Math.hypot(x, z);
  const az = Math.atan2(x, z);
  for (const d of [-drift, -drift / 2, 0, drift / 2, drift]) {
    const cx = Math.sin(az + d) * r;
    const cz = Math.cos(az + d) * r;
    // The drifting camera is lifted off the ground by the rig as well.
    const cy = Math.max(y, groundY(terrain, cx, cz) + CLEARANCE);
    for (let k = 1; k <= SIGHT_STEPS * SIGHT_UNTIL; k++) {
      const t = k / SIGHT_STEPS;
      const px = cx + (summit[0] - cx) * t;
      const py = cy + (summit[1] - cy) * t;
      const pz = cz + (summit[2] - cz) * t;
      if (groundY(terrain, px, pz) > py) return false;
    }
  }
  return true;
}

const ROUTE_FOV = 38;
// The share of the half-frame the route may reach in each direction. The top
// keeps room for the summit's label and the view switch; the sides for camp
// labels, which sit beside their dots.
const FIT = { side: 0.66, top: 0.58, bottom: 0.84 };
const ROUTE_ELEVATIONS = [0.32, 0.4, 0.48];
// The elevation that shows relief and still lays the route out: lower and a
// climbing route runs into the camera, higher and the mountain is a map.
const ROUTE_ELEVATION_BEST = 0.42;
const ROUTE_AZIMUTH_STEP = (10 * Math.PI) / 180;
const ROUTE_AZIMUTH_RANGE = (100 * Math.PI) / 180;

type Basis = { back: Vec3; right: Vec3; up: Vec3 };

function basis(azimuth: number, elevation: number): Basis {
  const ce = Math.cos(elevation);
  const se = Math.sin(elevation);
  const back: Vec3 = [Math.sin(azimuth) * ce, se, Math.cos(azimuth) * ce];
  const right: Vec3 = [Math.cos(azimuth), 0, -Math.sin(azimuth)];
  const up: Vec3 = [
    back[1] * right[2] - back[2] * right[1],
    back[2] * right[0] - back[0] * right[2],
    back[0] * right[1] - back[1] * right[0],
  ];
  return { back, right, up };
}

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/**
 * Target and distance that fit every point inside the FIT window, the
 * target shifted across the frame so the route sits in the window's middle.
 */
function fit(pts: Vec3[], centre: Vec3, b: Basis, aspect: number): { target: Vec3; distance: number } {
  const tanV = Math.tan((ROUTE_FOV * Math.PI) / 360);
  const tanH = tanV * aspect;
  let target = centre;
  let distance = 1.5;
  for (let pass = 0; pass < 3; pass++) {
    // Distance first, from the target as it stands.
    let need = 1.5;
    for (const p of pts) {
      const d: Vec3 = [p[0] - target[0], p[1] - target[1], p[2] - target[2]];
      const t = dot(d, b.back);
      const r = Math.abs(dot(d, b.right));
      const u = dot(d, b.up);
      need = Math.max(need, t + r / (FIT.side * tanH), t + (u > 0 ? u / (FIT.top * tanV) : -u / (FIT.bottom * tanV)));
    }
    distance = need;
    // Then centre the projected route in the window.
    let xl = Infinity, xh = -Infinity, yl = Infinity, yh = -Infinity;
    for (const p of pts) {
      const d: Vec3 = [p[0] - target[0], p[1] - target[1], p[2] - target[2]];
      const depth = distance - dot(d, b.back);
      const x = dot(d, b.right) / depth / tanH;
      const y = dot(d, b.up) / depth / tanV;
      xl = Math.min(xl, x); xh = Math.max(xh, x); yl = Math.min(yl, y); yh = Math.max(yh, y);
    }
    const dx = ((xl + xh) / 2) * distance * tanH;
    const dy = ((yl + yh) / 2 - (FIT.top - FIT.bottom) / 2) * distance * tanV;
    target = [
      target[0] + b.right[0] * dx + b.up[0] * dy,
      target[1] + b.right[1] * dx + b.up[1] * dy,
      target[2] + b.right[2] * dx + b.up[2] * dy,
    ];
  }
  return { target, distance };
}

/** Share of the points the ground hides from the camera. */
function hidden(terrain: Terrain, eye: Vec3, pts: Vec3[]): number {
  let n = 0;
  for (const p of pts) {
    for (let k = 1; k < 24; k++) {
      const t = k / 24;
      const x = eye[0] + (p[0] - eye[0]) * t;
      const y = eye[1] + (p[1] - eye[1]) * t;
      const z = eye[2] + (p[2] - eye[2]) * t;
      if (groundY(terrain, x, z) > y + 0.02) {
        n++;
        break;
      }
    }
  }
  return n / Math.max(1, pts.length);
}

/**
 * Start to summit, every camp and the climber in frame. Of the sides that
 * do that, it prefers the one most like the famous view (the shape people
 * know), lit by the sun rather than in the mountain's own shadow, low
 * enough to show relief rather than a map, and with the route spread across
 * the frame rather than foreshortened.
 */
export function routePose(
  terrain: Terrain,
  data: SceneData,
  famous: Pose,
  aspect: number,
  sun: { azimuth_deg: number }
): Pose {
  const pts = data.segments.flat();
  if (pts.length < 2) return famous;
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (const p of pts) {
    for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k], p[k]);
      hi[k] = Math.max(hi[k], p[k]);
    }
  }
  const centre: Vec3 = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
  // Every camp, plus a thinned route for the frame fit.
  const keyPts = [...data.camps.map((c) => c.position), ...pts.filter((_, i) => i % 4 === 0)];
  const camps = data.camps.map((c) => [c.position[0], c.position[1] + 0.01, c.position[2]] as Vec3);
  const routeSample = pts.filter((_, i) => i % 6 === 0).map((p) => [p[0], p[1] + 0.01, p[2]] as Vec3);
  // Compass bearing the light comes from, as an azimuth in this frame (x east, z south).
  const sunAz = Math.atan2(Math.sin((sun.azimuth_deg * Math.PI) / 180), -Math.cos((sun.azimuth_deg * Math.PI) / 180));
  const leash = 0.75 * (terrain.tiers.far.width / 2);

  let best: Pose | null = null;
  let bestScore = -Infinity;
  for (let off = -ROUTE_AZIMUTH_RANGE; off <= ROUTE_AZIMUTH_RANGE + 1e-6; off += ROUTE_AZIMUTH_STEP) {
    const azimuth = famous.azimuth + off;
    for (const elevation of ROUTE_ELEVATIONS) {
      const b = basis(azimuth, elevation);
      const { target, distance } = fit(keyPts, centre, b, aspect);
      const eye: Vec3 = [
        target[0] + b.back[0] * distance,
        target[1] + b.back[1] * distance,
        target[2] + b.back[2] * distance,
      ];
      if (Math.hypot(eye[0], eye[2]) > leash) continue;
      if (groundY(terrain, eye[0], eye[2]) + CLEARANCE > eye[1]) continue;
      const blocked = hidden(terrain, eye, camps);
      const lineHidden = hidden(terrain, eye, routeSample);
      // How much of the frame the route's line covers once drawn (a
      // foreshortened route is a short scribble), and how side-on its
      // overall direction is to the camera.
      const tanV = Math.tan((ROUTE_FOV * Math.PI) / 360);
      let drawn = 0;
      let prev: number[] | null = null;
      for (const p of keyPts.slice(data.camps.length)) {
        const d: Vec3 = [p[0] - target[0], p[1] - target[1], p[2] - target[2]];
        const depth = distance - dot(d, b.back);
        const q = [dot(d, b.right) / depth / (tanV * aspect), dot(d, b.up) / depth / tanV];
        if (prev) drawn += Math.hypot(q[0] - prev[0], q[1] - prev[1]);
        prev = q;
      }
      const first = pts[0];
      const last = pts[pts.length - 1];
      const cx = last[0] - first[0];
      const cz = last[2] - first[2];
      const sideOn = Math.abs(b.back[0] * cz - b.back[2] * cx) / (Math.hypot(cx, cz) * Math.hypot(b.back[0], b.back[2]) || 1);
      const score =
        1.2 * Math.cos(off) + // like the famous view: the shape people know
        // The lit side; light from up to 60 degrees off the view's axis is
        // as good as from behind (it models the relief better).
        0.4 * Math.cos(Math.max(0, Math.abs(Math.atan2(Math.sin(azimuth - sunAz), Math.cos(azimuth - sunAz))) - Math.PI / 3)) +
        0.25 * Math.min(drawn, 3) + // the route drawn out, not a scribble
        0.6 * sideOn +
        -1.0 * Math.abs(elevation - ROUTE_ELEVATION_BEST) +
        -4 * blocked + // every camp in sight
        -2 * lineHidden; // and the line between them
      if (score > bestScore) {
        bestScore = score;
        best = { target, azimuth, elevation, distance, fov: ROUTE_FOV };
      }
    }
  }
  return best ?? famous;
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** Interpolate the orbit, not the positions, so a move swings round rather than cutting through rock. */
export function lerpPose(a: Pose, b: Pose, t: number): Pose {
  let dAz = b.azimuth - a.azimuth;
  dAz = Math.atan2(Math.sin(dAz), Math.cos(dAz));
  return {
    target: [lerp(a.target[0], b.target[0], t), lerp(a.target[1], b.target[1], t), lerp(a.target[2], b.target[2], t)],
    azimuth: a.azimuth + dAz * t,
    elevation: lerp(a.elevation, b.elevation, t),
    // Geometric, so a zoom feels even.
    distance: a.distance * (b.distance / a.distance) ** t,
    fov: lerp(a.fov, b.fov, t),
  };
}

/**
 * The caption under a famous view, kept true: "Seen from Kala Patthar" only
 * when the camera really stands about there (within 15% of its distance and
 * 400 m of its height); otherwise the place gives the side, not the spot.
 */
export function viewCaption(terrain: Terrain, view: MountainView): string {
  const name = view.viewpoint.name;
  const vp = latLonToWorld(terrain, view.viewpoint.lat, view.viewpoint.lon);
  const realKm = (Math.hypot(vp.x, vp.z) * terrain.metresPerUnit) / 1000;
  const groundM = ((groundY(terrain, vp.x, vp.z) + terrain.floorY) * terrain.metresPerUnit) / terrain.heightScale;
  const there =
    Math.abs(view.distance_km - realKm) <= 0.15 * realKm && Math.abs(view.camera_elevation_m - groundM) <= 400;
  return there ? `Seen from ${name}` : `Seen from the ${name} side`;
}

type Sun = { azimuth_deg: number; elevation_deg: number };

/** Share of the route's points that ground between them and the sun puts in shadow. */
function shadowed(terrain: Terrain, pts: Vec3[], sun: Sun): number {
  const az = (sun.azimuth_deg * Math.PI) / 180;
  const el = (sun.elevation_deg * Math.PI) / 180;
  const d: Vec3 = [Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el)];
  let n = 0;
  for (const p of pts) {
    for (let k = 1; k <= 40; k++) {
      const t = k * 0.1;
      if (groundY(terrain, p[0] + d[0] * t, p[2] + d[2] * t) > p[1] + d[1] * t + 0.01) {
        n++;
        break;
      }
    }
  }
  return n / Math.max(1, pts.length);
}

/**
 * The light for the route view. The famous view's sun is chosen for the
 * famous face, and a route on another side can sit in that face's shadow
 * (Aconcagua's normal route, under a morning sun from the east-south-east).
 * If more than a third of the route is in shadow, the sun moves round, as
 * little as it takes, to a time of day that lights it.
 */
export function routeSun(terrain: Terrain, data: SceneData, sun: Sun): Sun {
  const pts = data.segments.flat().filter((_, i) => i % 3 === 0);
  if (pts.length === 0 || shadowed(terrain, pts, sun) <= 1 / 3) return sun;
  let best = sun;
  let bestShade = shadowed(terrain, pts, sun);
  for (const turn of [30, -30, 60, -60, 90, -90, 120, -120, 150, -150, 180]) {
    const s = { azimuth_deg: (sun.azimuth_deg + turn + 360) % 360, elevation_deg: Math.max(sun.elevation_deg, 30) };
    const shade = shadowed(terrain, pts, s);
    // A further turn has to earn its keep: a clearly lighter route.
    if (shade < bestShade - 0.1) {
      best = s;
      bestShade = shade;
    }
    if (bestShade <= 1 / 6) break;
  }
  return best;
}
