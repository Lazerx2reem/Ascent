"use client";

import { useEffect, useRef, type MutableRefObject } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { BackSide, type Group, type PerspectiveCamera } from "three";
import { SCENE_PALETTE } from "@/lib/mountains";
import { locateOnRoute, pointAlong, type Vec3 } from "./sceneData";
import { screenScale } from "./screenSize";

const DURATION_MS = 900;
const SETTLE = 1e-4;
const RADIUS_PX = 7;

const easeOutCubic = (t: number) => 1 - (1 - t) ** 3;

interface Tween {
  from: number;
  to: number;
  start: number;
}

/**
 * The climber: eases along the route whenever the expedition's position
 * changes and writes its progress into the shared ref so the route line can
 * split at the same spot.
 */
export default function ClimberMarker({
  segments,
  target,
  progress,
  reducedMotion,
}: {
  segments: Vec3[][];
  target: { segment: number; fraction: number } | null;
  progress: MutableRefObject<number>;
  reducedMotion: boolean;
}) {
  const group = useRef<Group>(null);
  const invalidate = useThree((s) => s.invalidate);
  const tween = useRef<Tween | null>(null);
  const scalar = target ? target.segment + target.fraction : null;

  useEffect(() => {
    if (scalar === null) return;
    if (reducedMotion) {
      progress.current = scalar;
      tween.current = null;
    } else {
      tween.current = { from: progress.current, to: scalar, start: performance.now() };
    }
    // Demand-mode rendering needs a nudge to run the first frame of the move.
    invalidate();
  }, [scalar, reducedMotion, progress, invalidate]);

  // A re-draped route moves the surface under the marker without changing
  // the scalar; one frame re-seats it.
  useEffect(() => {
    invalidate();
  }, [segments, invalidate]);

  useFrame(({ camera, size }) => {
    const g = group.current;
    if (!g || scalar === null) return;

    const t = tween.current;
    if (t) {
      const u = Math.min(1, (performance.now() - t.start) / DURATION_MS);
      progress.current = t.from + (t.to - t.from) * easeOutCubic(u);
      if (u >= 1 || Math.abs(t.to - progress.current) <= SETTLE) {
        progress.current = t.to;
        tween.current = null;
      } else {
        invalidate();
      }
    }

    const { segment, fraction } = locateOnRoute(segments.length, progress.current);
    const [x, y, z] = pointAlong(segments[segment] ?? [], fraction);
    g.position.set(x, y, z);
    const s = screenScale(g, camera as PerspectiveCamera, size.height, RADIUS_PX);
    g.scale.setScalar(s);
    // Sit on the line, not through it.
    g.position.y = y + s;
  });

  if (target === null) return null;

  return (
    <group ref={group}>
      <mesh renderOrder={3}>
        <sphereGeometry args={[1.35, 20, 14]} />
        <meshBasicMaterial color="#ffffff" side={BackSide} toneMapped={false} />
      </mesh>
      <mesh renderOrder={3}>
        <sphereGeometry args={[1, 24, 16]} />
        <meshStandardMaterial
          color={SCENE_PALETTE.climber}
          emissive={SCENE_PALETTE.climberGlow}
          emissiveIntensity={0.35}
          roughness={0.5}
        />
      </mesh>
    </group>
  );
}
