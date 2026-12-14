"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Skeleton } from "@/components/Skeleton";
import type { Terrain } from "@/lib/terrain";
import type { Mountain } from "@/lib/types";
import CameraRig, { type ViewMode } from "./CameraRig";
import CampMarker from "./CampMarker";
import ClimberMarker from "./ClimberMarker";
import RouteLine from "./RouteLine";
import { LabelLayer, labelItems, LabelProjector, ClimberPointer } from "./SceneLabels";
import TerrainMesh from "./TerrainMesh";
import type { SceneCamp, SceneData } from "./sceneData";
import type { Surface } from "./terrainGrid";
import { atmosphere, type Atmosphere, skyMaterial, sunVector } from "./terrainShader";
import { famousPose, type Pose, routePose, routeSun, viewCaption } from "./view";

export interface MountainSceneProps {
  terrain: Terrain;
  surface: Surface;
  mountain: Mountain;
  data: SceneData;
  reducedMotion: boolean;
  interactive: boolean;
  labelMode: "all" | "minimal";
  inView: boolean;
  onContextLost?: () => void;
}

// Static: the shadow map is redrawn only when the terrain changes (TerrainMesh).
const SHADOWS = { enabled: true, type: THREE.PCFShadowMap, autoUpdate: false };
const GL = {
  antialias: true,
  toneMapping: THREE.NeutralToneMapping,
  toneMappingExposure: 1.15,
};
// World units; the sky sphere sits inside the far plane.
const SKY_RADIUS = 90;
const FAR = 140;
const SUN_INTENSITY = 5;

/** The sky follows the camera, so it is always "at infinity". */
function Sky({ atmo }: { atmo: Atmosphere }) {
  const mesh = useRef<THREE.Mesh>(null);
  const material = useMemo(() => skyMaterial(atmo), [atmo]);
  useEffect(() => () => material.dispose(), [material]);
  useFrame(({ camera }) => mesh.current?.position.copy(camera.position));
  return (
    <mesh ref={mesh} material={material} renderOrder={-1} frustumCulled={false}>
      <sphereGeometry args={[SKY_RADIUS, 32, 16]} />
    </mesh>
  );
}

/**
 * One sun from the view's azimuth and elevation, its shadow box covering the
 * peak and near tiers (beyond them haze hides any shadow), and a cool fill
 * from the sky so faces turned away from the sun stay readable.
 */
function Lights({
  atmo,
  terrain,
  sharp,
  sun,
}: {
  atmo: Atmosphere;
  terrain: Terrain;
  sharp: boolean;
  sun: { azimuth_deg: number; elevation_deg: number };
}) {
  const light = useRef<THREE.DirectionalLight>(null);
  const gl = useThree((s) => s.gl);
  const invalidate = useThree((s) => s.invalidate);
  const half = terrain.tiers.near.width / 2 + 1;
  useEffect(() => {
    const l = light.current;
    if (!l) return;
    // The shared vector the sky and terrain shaders read: moved in place.
    sunVector(sun, atmo.sunDir);
    l.position.copy(atmo.sunDir).multiplyScalar(40);
    l.target.position.set(0, 0, 0);
    l.target.updateMatrixWorld();
    const cam = l.shadow.camera;
    cam.left = cam.bottom = -half;
    cam.right = cam.top = half;
    cam.near = 1;
    cam.far = 90;
    cam.updateProjectionMatrix();
    gl.shadowMap.needsUpdate = true;
    invalidate();
  }, [atmo, sun, half, gl, invalidate]);
  return (
    <>
      <directionalLight
        ref={light}
        color="#fff6ee"
        intensity={SUN_INTENSITY}
        castShadow
        shadow-mapSize={sharp ? [3072, 3072] : [1024, 1024]}
        shadow-bias={-0.0004}
        shadow-normalBias={0.02}
        shadow-radius={2.5}
      />
      <hemisphereLight args={["#a9c4ea", "#6a645c", 1.3]} />
    </>
  );
}

/** Hands a lost GPU context to the loader, which swaps in the SVG profile. */
/**
 * Fades the close-up rock and snow detail in once the user takes the camera
 * and out again when a chosen view is asked for, rather than popping.
 */
function CloseUpFade({ atmo, on, instant }: { atmo: Atmosphere; on: boolean; instant: boolean }) {
  const invalidate = useThree((s) => s.invalidate);
  useEffect(() => invalidate(), [on, invalidate]);
  useFrame((_, dt) => {
    const u = atmo.uniforms.uCloseUp;
    const goal = on ? 1 : 0;
    if (u.value === goal) return;
    const step = instant ? 1 : Math.min(dt, 0.1) / 0.8;
    u.value = goal > u.value ? Math.min(goal, u.value + step) : Math.max(goal, u.value - step);
    invalidate();
  });
  return null;
}

function ContextLoss({ onLost }: { onLost: React.RefObject<(() => void) | undefined> }) {
  const gl = useThree((s) => s.gl);
  useEffect(() => {
    const el = gl.domElement;
    const handle = (e: Event) => {
      e.preventDefault();
      onLost.current?.();
    };
    el.addEventListener("webglcontextlost", handle);
    return () => el.removeEventListener("webglcontextlost", handle);
  }, [gl, onLost]);
  return null;
}

export default function MountainScene({
  terrain,
  surface,
  mountain,
  data,
  reducedMotion,
  interactive,
  labelMode,
  inView,
  onContextLost,
}: MountainSceneProps) {
  // A request, not just a mode: pressing the current view again after
  // orbiting away must still fly back to it.
  const [request, setRequest] = useState<{ mode: ViewMode; n: number }>({ mode: "famous", n: 0 });
  const mode = request.mode;
  const [moved, setMoved] = useState(false);
  // False until the first ground is on the GPU; a placeholder covers the
  // canvas so nobody sees markers hanging in an empty sky.
  const [ready, setReady] = useState(false);
  const nodes = useRef(new Map<string, HTMLSpanElement>());
  const obstacles = useRef<(HTMLElement | null)[]>([]);
  const pointer = useRef<HTMLSpanElement | null>(null);
  // Shared between the climber (writer) and the route line (reader) so both
  // move in the same frame without a React render per step.
  const progress = useRef(data.position ? data.position.segment + data.position.fraction : 0);
  const contextLost = useRef(onContextLost);
  contextLost.current = onContextLost;

  const view = mountain.view;
  const atmo = useMemo(() => atmosphere(terrain, view), [terrain, view]);

  // Passive scenes always show the famous view.
  const shownMode: ViewMode = interactive ? mode : "famous";
  useEffect(() => setMoved(false), [shownMode, request.n, terrain]);

  const routeLight = useMemo(() => routeSun(terrain, data, view.sun), [terrain, data, view.sun]);
  const sun = shownMode === "famous" ? view.sun : routeLight;

  // The rig asks every frame; the poses only change with the frame's shape,
  // and the route pose searches many sides, so each is worked out once.
  const goal = useMemo(() => {
    const cache = new Map<string, Pose>();
    return (aspect: number) => {
      const key = aspect.toFixed(3);
      let pose = cache.get(key);
      if (!pose) {
        const famous = famousPose(terrain, view, aspect);
        pose = shownMode === "famous" ? famous : routePose(terrain, data, famous, aspect, routeLight);
        cache.set(key, pose);
      }
      return pose;
    };
  }, [terrain, view, data, shownMode, routeLight]);

  // The famous view is about the mountain's shape; a label on every camp
  // would bury its ridges, so there only the goal and the summit speak.
  const showLabel = (camp: SceneCamp) =>
    shownMode === "famous"
      ? camp.status === "active" || camp.kind === "summit"
      : labelMode === "all" || camp.kind === "start" || camp.kind === "summit" || camp.status === "active";
  const items = labelItems(data.camps, showLabel);

  return (
    <div className="relative h-full w-full">
      <Canvas
        dpr={[1, surface.detail === "full" ? 2 : 1.5]}
        gl={GL}
        shadows={SHADOWS}
        camera={{ fov: 30, near: 0.03, far: FAR, position: [8, 6, 8] }}
        frameloop={inView ? "demand" : "never"}
      >
        <Sky atmo={atmo} />
        <Lights atmo={atmo} terrain={terrain} sharp={surface.detail === "full"} sun={sun} />
        <TerrainMesh terrain={terrain} surface={surface} atmo={atmo} onReady={() => setReady(true)} />
        <RouteLine segments={data.segments} progress={progress} hasExpedition={data.position !== null} />
        {data.camps.map((camp) => (
          <CampMarker key={camp.pointIndex} camp={camp} />
        ))}
        <ClimberMarker
          segments={data.segments}
          target={data.position}
          progress={progress}
          reducedMotion={reducedMotion}
        />
        <CameraRig
          terrain={terrain}
          mode={shownMode}
          request={request.n}
          goal={goal}
          interactive={interactive}
          reducedMotion={reducedMotion}
          onUserMove={() => setMoved(true)}
        />
        <LabelProjector
          items={items}
          nodes={nodes}
          terrain={terrain}
          axis={data.camps[data.camps.length - 1]?.position ?? [0, 0, 0]}
          obstacles={obstacles}
          climber={data.position ? { node: pointer, segments: data.segments, progress } : undefined}
        />
        <CloseUpFade atmo={atmo} on={moved} instant={reducedMotion} />
        <ContextLoss onLost={contextLost} />
      </Canvas>

      <LabelLayer items={items} nodes={nodes} />
      {data.position && <ClimberPointer node={pointer} />}
      {!ready && <Skeleton className="pointer-events-none absolute inset-0 rounded-2xl" />}

      {shownMode === "famous" && !moved && (
        <p
          ref={(el) => {
            obstacles.current[0] = el;
          }}
          className="pointer-events-none absolute left-3 top-2.5 text-[11px] font-medium text-white/90 [text-shadow:0_1px_2px_rgb(0_0_0/0.35)]"
        >
          {viewCaption(terrain, view)}
        </p>
      )}
      {interactive && (
        <div
          ref={(el) => {
            obstacles.current[1] = el;
          }}
          className="segment-group absolute right-3 top-2.5 bg-white/85 backdrop-blur-sm"
          role="group"
          aria-label="Camera view"
        >
          {(["famous", "route"] as const).map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={mode === m}
              onClick={() => setRequest((r) => ({ mode: m, n: r.n + 1 }))}
              className={`segment normal-case ${mode === m ? "segment-active" : ""}`}
            >
              {m === "famous" ? "Famous view" : "Route view"}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
