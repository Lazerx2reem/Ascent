"use client";

import { useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import { useFrame } from "@react-three/fiber";
import { Line } from "@react-three/drei";
import { SCENE_PALETTE } from "@/lib/mountains";
import { locateOnRoute, pointAlong, type Vec3 } from "./sceneData";

interface Parts {
  done: Vec3[];
  remaining: Vec3[];
}

// Re-splitting the line is a React render; skip it for sub-millimetre moves.
const SPLIT_EPSILON = 1e-3;

/** Join draped segments into one polyline, dropping each shared endpoint. */
function joinSegments(segments: Vec3[][]): Vec3[] {
  const out: Vec3[] = [];
  segments.forEach((s, i) => out.push(...(i === 0 ? s : s.slice(1))));
  return out;
}

function splitRoute(segments: Vec3[][], scalar: number): Parts {
  if (segments.length === 0) return { done: [], remaining: [] };
  const { segment, fraction } = locateOnRoute(segments.length, scalar);
  const current = segments[segment];
  const at = pointAlong(current, fraction);
  const k = Math.floor(fraction * (current.length - 1));
  // `head` ends where `current` starts and `tail` starts where it ends, so
  // each drops the duplicate join point.
  const head = joinSegments(segments.slice(0, segment));
  const tail = joinSegments(segments.slice(segment + 1));
  return {
    done: [...head, ...current.slice(head.length ? 1 : 0, k + 1), at],
    remaining: [at, ...current.slice(k + 1), ...tail.slice(1)],
  };
}

/**
 * The route, split at the climber into a solid reached part and a dashed
 * remaining part. The split follows the animated progress ref so the line
 * fills in as the climber moves, not after.
 */
export default function RouteLine({
  segments,
  progress,
  hasExpedition,
}: {
  segments: Vec3[][];
  /** Animated scalar (segment + fraction), driven each frame by ClimberMarker. */
  progress: MutableRefObject<number>;
  hasExpedition: boolean;
}) {
  const whole = useMemo(() => joinSegments(segments), [segments]);
  const [parts, setParts] = useState<Parts>(() => splitRoute(segments, progress.current));
  const shown = useRef(progress.current);

  // A new mountain or re-draped route needs a fresh split at the current progress.
  useEffect(() => {
    shown.current = progress.current;
    setParts(splitRoute(segments, progress.current));
  }, [segments, progress]);

  useFrame(() => {
    if (!hasExpedition) return;
    const s = progress.current;
    if (Math.abs(s - shown.current) > SPLIT_EPSILON) {
      shown.current = s;
      setParts(splitRoute(segments, s));
    }
  });

  const done = hasExpedition ? parts.done : whole;
  const remaining = hasExpedition ? parts.remaining : [];
  return (
    <>
      {/* A light casing under the whole line keeps it readable on dark rock
          and on snow alike; widths are in pixels, so it holds at any zoom.
          Drawn first without writing depth, so the coloured line on top
          isn't lost to it at equal depth. Kept thin (a half-pixel rim at
          1x) so the ridge the route follows still reads under it. */}
      {whole.length >= 2 && (
        <Line points={whole} color="#ffffff" lineWidth={3} toneMapped={false} renderOrder={1} depthWrite={false} />
      )}
      {done.length >= 2 && (
        <Line points={done} color={SCENE_PALETTE.routeDone} lineWidth={1.75} toneMapped={false} renderOrder={2} />
      )}
      {remaining.length >= 2 && (
        <Line
          points={remaining}
          color={SCENE_PALETTE.routeAhead}
          lineWidth={1.5}
          dashed
          dashSize={0.05}
          gapSize={0.035}
          toneMapped={false}
          renderOrder={2}
        />
      )}
    </>
  );
}
