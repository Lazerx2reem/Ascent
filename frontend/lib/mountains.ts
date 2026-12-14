import { todayIso } from "./format";
import type {
  Expedition,
  ExpeditionStage,
  PlannedSession,
  RoutePoint,
  SessionCreate,
  SessionType,
  StageStatus,
} from "./types";

/** A stage is a 3-5 week block, so a mountain's journey is stages × that. */
export function estimateWeeks(stages: number): [number, number] {
  return [stages * 3, stages * 5];
}

export function journeyLabel(stages: number): "Short" | "Medium" | "Long" {
  if (stages <= 3) return "Short";
  if (stages === 4) return "Medium";
  return "Long";
}

const EARTH_RADIUS_KM = 6371;

export function haversineKm(a: RoutePoint, b: RoutePoint): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(h));
}

/** Cumulative ground distance to each route point — the x axis of a profile. */
export function routeDistancesKm(points: RoutePoint[]): number[] {
  const out = [0];
  for (let i = 1; i < points.length; i++) {
    out.push(out[i - 1] + haversineKm(points[i - 1], points[i]));
  }
  return out;
}

/**
 * Marker colours for the 3D scene and its SVG fallback. Every value is a token
 * from tailwind.config.ts: the terrain is satellite colour now, but the route,
 * camps and climber are the product's own and must match the page around them.
 */
export const SCENE_PALETTE = {
  routeDone: "#4577A4", // lake-500
  routeRemaining: "#8B9AA3", // steel-400
  routeAhead: "#4B5B69", // steel-600 — the 3D line's dashes, dark enough for its white casing
  campReached: "#3A6A9B", // lake-600
  campCurrent: "#4577A4", // lake-500
  campCurrentRing: "#87ABC9", // lake-300
  campLocked: "#B7C3C9", // steel-300
  summitReached: "#305777", // lake-700
  climber: "#305777", // lake-700
  climberGlow: "#87ABC9", // lake-300
} as const;

/** Timeline styling per stage state; "start" is the trailhead row. */
export const STAGE_STYLES: Record<StageStatus | "start", { dot: string; text: string; badge: string }> = {
  start: { dot: "bg-steel-400", text: "text-steel-600", badge: "bg-steel-100 text-steel-600" },
  complete: { dot: "bg-lake-600", text: "text-ink", badge: "bg-lake-50 text-lake-700" },
  active: {
    dot: "bg-lake-500 ring-4 ring-lake-200",
    text: "text-ink",
    badge: "bg-lake-100 text-lake-800",
  },
  locked: { dot: "bg-steel-200", text: "text-steel-400", badge: "bg-steel-100 text-steel-400" },
};

/** Planned sessions carry no duration; these are the logbook's usual lengths. */
export const DEFAULT_DURATION: Record<SessionType, number> = {
  gym: 90,
  board: 75,
  outdoor: 180,
  hangboard: 45,
  other: 45,
};

/** Prefill for the session form when logging a planned session. */
export function plannedToSessionInitial(planId: number, session: PlannedSession): SessionCreate {
  return {
    session_date: todayIso(),
    session_type: session.session_type,
    duration_minutes: DEFAULT_DURATION[session.session_type] ?? 60,
    rpe: 6,
    notes: null,
    workout_details: session.blocks.map((b) => ({ ...b })),
    plan_id: planId,
    plan_week: session.week,
    plan_day: session.day,
  };
}

export function activeStage(expedition: Expedition | null): ExpeditionStage | null {
  if (!expedition || expedition.current_stage_index === null) return null;
  return expedition.stages[expedition.current_stage_index] ?? null;
}

/** "Stage 2 of 6 · Base Camp → Camp 1", or the summit line once it's done. */
export function stageLabel(expedition: Expedition): string {
  const stage = activeStage(expedition);
  if (!stage) {
    return expedition.status === "summited"
      ? `Summited · ${expedition.mountain.summit_elevation_m.toLocaleString()} m`
      : "Expedition ended";
  }
  return `Stage ${stage.index + 1} of ${expedition.mountain.stages} · ${stage.from_point.name} → ${stage.to_point.name}`;
}

/** Which point of the route a stage's camp marker is, as the timeline shows it. */
export function campStatus(expedition: Expedition | null, pointIndex: number): StageStatus | "start" {
  if (pointIndex === 0) return "start";
  const stage = expedition?.stages[pointIndex - 1];
  return stage ? stage.status : "locked";
}
