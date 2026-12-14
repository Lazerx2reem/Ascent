"use client";

import { useRef } from "react";
import { BackSide, type Group, type PerspectiveCamera } from "three";
import { useFrame } from "@react-three/fiber";
import { SCENE_PALETTE } from "@/lib/mountains";
import { campColor, type SceneCamp } from "./sceneData";
import { screenScale } from "./screenSize";

// Radius in CSS pixels, whatever the zoom.
const RADIUS_PX = 5;

/**
 * A camp on the route: a dot coloured by status with a white casing so it
 * reads on dark rock and on snow, haloed when it is the goal. Its label is
 * drawn by SceneLabels, which can see all labels at once.
 */
export default function CampMarker({ camp }: { camp: SceneCamp }) {
  const dot = useRef<Group>(null);
  const halo = useRef<Group>(null);

  useFrame(({ camera, size }) => {
    const g = dot.current;
    if (!g) return;
    const s = screenScale(g, camera as PerspectiveCamera, size.height, RADIUS_PX);
    g.scale.setScalar(s);
    // Rest on the ground rather than half-buried in it.
    g.position.y = s;
    if (halo.current) halo.current.quaternion.copy(camera.quaternion);
  });

  return (
    <group position={camp.position}>
      <group ref={dot}>
        <mesh renderOrder={2}>
          <sphereGeometry args={[1.45, 16, 12]} />
          <meshBasicMaterial color="#ffffff" side={BackSide} toneMapped={false} />
        </mesh>
        <mesh renderOrder={2}>
          <sphereGeometry args={[1, 20, 14]} />
          <meshBasicMaterial color={campColor(camp)} toneMapped={false} />
        </mesh>
        {camp.status === "active" && (
          <group ref={halo}>
            <mesh renderOrder={2}>
              <ringGeometry args={[1.9, 2.5, 32]} />
              <meshBasicMaterial color={SCENE_PALETTE.campCurrentRing} transparent opacity={0.9} toneMapped={false} />
            </mesh>
          </group>
        )}
      </group>
    </group>
  );
}
