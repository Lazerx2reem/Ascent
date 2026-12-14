import { campStatus, routeDistancesKm, SCENE_PALETTE, stageLabel } from "@/lib/mountains";
import type { Expedition, Mountain } from "@/lib/types";
import { campColor, locateOnRoute } from "./sceneData";

interface Box {
  w: number;
  h: number;
  pad: { top: number; right: number; bottom: number; left: number };
}

// Top padding leaves room for the summit label; the sides keep the end labels
// from clipping once the first and last are anchored outward.
const FULL: Box = { w: 600, h: 220, pad: { top: 34, right: 28, bottom: 26, left: 28 } };
const COMPACT: Box = { w: 300, h: 110, pad: { top: 12, right: 12, bottom: 10, left: 12 } };

const GRID_LINES = 4;
const LAKE_100 = "#D7E4F0";
const LAKE_600 = "#3A6A9B";
const STEEL_200 = "#D4DDE1";

type XY = readonly [number, number];

const toPath = (pts: readonly XY[]) =>
  pts.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`).join(" ");

/**
 * Elevation profile of the route: the 2D stand-in for the 3D scene when WebGL
 * is unavailable or fails. Reads the same way — reached in lake, remaining
 * dashed in steel, the climber between them — so nobody loses information.
 */
export default function MountainFallback({
  mountain,
  expedition = null,
  compact = false,
  className = "aspect-[30/11] w-full",
}: {
  mountain: Mountain;
  expedition?: Expedition | null;
  compact?: boolean;
  className?: string;
}) {
  const box = compact ? COMPACT : FULL;
  const points = mountain.route_points;
  const dists = routeDistancesKm(points);
  const total = dists[dists.length - 1] || 1;
  const elevations = points.map((p) => p.elevation_m);
  const eMin = Math.min(...elevations);
  const span = Math.max(...elevations) - eMin || 1;

  const innerW = box.w - box.pad.left - box.pad.right;
  const innerH = box.h - box.pad.top - box.pad.bottom;
  const baseline = box.h - box.pad.bottom;
  const xAt = (km: number) => box.pad.left + (km / total) * innerW;
  const yAt = (m: number) => box.pad.top + (1 - (m - eMin) / span) * innerH;
  const xy: XY[] = points.map((p, i) => [xAt(dists[i]), yAt(p.elevation_m)]);
  const first = xy[0];
  const last = xy[xy.length - 1];

  let climber: XY | null = null;
  let done: readonly XY[] = xy;
  let remaining: readonly XY[] = [];
  if (expedition && xy.length >= 2) {
    const { segment, fraction } = locateOnRoute(
      xy.length - 1,
      expedition.position.segment_index + expedition.position.fraction
    );
    const [ax, ay] = xy[segment];
    const [bx, by] = xy[segment + 1];
    climber = [ax + (bx - ax) * fraction, ay + (by - ay) * fraction];
    done = [...xy.slice(0, segment + 1), climber];
    remaining = [climber, ...xy.slice(segment + 1)];
  }

  const start = points[0];
  const summit = points[points.length - 1];
  const label = expedition
    ? `${mountain.name} elevation profile. ${stageLabel(expedition)}. ${expedition.progress.stages_complete} of ${expedition.progress.stages_total} stages complete.`
    : `${mountain.name} elevation profile: ${mountain.route_name}, ${mountain.stages} stages from ${start.name} at ${start.elevation_m.toLocaleString()} m to ${summit.name} at ${summit.elevation_m.toLocaleString()} m.`;

  const dotR = compact ? 3 : 4.5;

  return (
    <div className={className}>
      <svg
        viewBox={`0 0 ${box.w} ${box.h}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={label}
        className="h-full w-full"
      >
        {Array.from({ length: GRID_LINES + 1 }, (_, k) => {
          const y = box.pad.top + (innerH * k) / GRID_LINES;
          return (
            <line
              key={k}
              x1={box.pad.left}
              x2={box.w - box.pad.right}
              y1={y}
              y2={y}
              stroke={STEEL_200}
              strokeWidth={1}
              vectorEffect="non-scaling-stroke"
            />
          );
        })}

        <path
          d={`${toPath(xy)} L${last[0].toFixed(1)} ${baseline} L${first[0].toFixed(1)} ${baseline} Z`}
          fill={LAKE_100}
        />

        {climber ? (
          <>
            <path
              d={toPath(done)}
              fill="none"
              stroke={SCENE_PALETTE.routeDone}
              strokeWidth={2.5}
              strokeLinejoin="round"
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
            />
            <path
              d={toPath(remaining)}
              fill="none"
              stroke={SCENE_PALETTE.routeRemaining}
              strokeWidth={2}
              strokeDasharray="6 4"
              strokeLinejoin="round"
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
            />
          </>
        ) : (
          <path
            d={toPath(xy)}
            fill="none"
            stroke={LAKE_600}
            strokeWidth={2.5}
            strokeLinejoin="round"
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
          />
        )}

        {points.map((point, i) => {
          // Same rule as the scene: no expedition means the picker, where the
          // whole route reads as reached.
          const status = expedition ? campStatus(expedition, i) : i === 0 ? "start" : "complete";
          const [x, y] = xy[i];
          const anchor = i === 0 ? "start" : i === points.length - 1 ? "end" : "middle";
          return (
            <g key={i}>
              {status === "active" && (
                <circle
                  cx={x}
                  cy={y}
                  r={dotR + 3.5}
                  fill="none"
                  stroke={SCENE_PALETTE.campCurrentRing}
                  strokeWidth={2.5}
                  vectorEffect="non-scaling-stroke"
                />
              )}
              <circle
                cx={x}
                cy={y}
                r={dotR}
                fill={campColor({ status, kind: point.kind })}
                stroke="white"
                strokeWidth={1.5}
                vectorEffect="non-scaling-stroke"
              />
              {!compact && (
                <>
                  <text
                    x={x}
                    y={y - 11}
                    textAnchor={anchor}
                    className="fill-steel-500 text-[10px] font-medium"
                  >
                    {point.name}
                  </text>
                  <text
                    x={x}
                    y={y + 16}
                    textAnchor={anchor}
                    className="fill-steel-500 text-[10px] tabular-nums"
                  >
                    {point.elevation_m.toLocaleString()} m
                  </text>
                </>
              )}
            </g>
          );
        })}

        {climber && (
          <circle
            cx={climber[0]}
            cy={climber[1]}
            r={dotR + 0.5}
            fill={SCENE_PALETTE.climber}
            stroke="white"
            strokeWidth={1.5}
            vectorEffect="non-scaling-stroke"
          />
        )}
      </svg>
    </div>
  );
}
