"use client";

import { useEffect, useRef } from "react";
import type { PerspectiveCamera } from "three";
import { useFrame, useThree } from "@react-three/fiber";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { groundY, type Terrain } from "@/lib/terrain";
import { CLEARANCE, lerpPose, type Pose, poseFrom, poseToPosition } from "./view";

export type ViewMode = "famous" | "route";

// The famous view sways (its pose's drift either way) rather than spins: the
// other sides of a mountain are exactly the views nobody recognises.
const DRIFT_PERIOD_S = 70;
const TRANSITION_MS = 1400;
// Orbiting stays inside this share of the far tier's half-width, where the
// ground is still drawn and the haze, not the tier's square edge, hides it.
const LEASH_SHARE = 0.75;

const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

/**
 * Owns the camera. Until the user takes over it holds the chosen view (with a
 * slow drift on the famous one) and glides between views; once they orbit,
 * three's OrbitControls drive and this only keeps the camera above ground and
 * over the terrain. The controls exist only while the scene is interactive,
 * so a passive scene never takes the page's touch scrolling.
 */
export default function CameraRig({
  terrain,
  mode,
  request,
  goal,
  interactive,
  reducedMotion,
  onUserMove,
}: {
  terrain: Terrain;
  mode: ViewMode;
  /** Bumped each time a view is asked for, even the current one. */
  request: number;
  /** The pose for `mode` at a given aspect ratio. */
  goal: (aspect: number) => Pose;
  interactive: boolean;
  reducedMotion: boolean;
  onUserMove: () => void;
}) {
  const camera = useThree((s) => s.camera) as PerspectiveCamera;
  const gl = useThree((s) => s.gl);
  const invalidate = useThree((s) => s.invalidate);
  const controls = useRef<OrbitControls | null>(null);
  const user = useRef(false);
  const current = useRef<Pose | null>(null);
  const transition = useRef<{ from: Pose; start: number } | null>(null);
  const goalRef = useRef(goal);
  goalRef.current = goal;
  const onUserMoveRef = useRef(onUserMove);
  onUserMoveRef.current = onUserMove;

  // A new mode or mountain glides there from wherever the camera is now.
  useEffect(() => {
    user.current = false;
    transition.current =
      current.current && !reducedMotion ? { from: current.current, start: performance.now() } : null;
    invalidate();
  }, [mode, request, terrain, reducedMotion, invalidate]);

  useEffect(() => {
    if (!interactive) return;
    const c = new OrbitControls(camera, gl.domElement);
    c.enablePan = false;
    c.enableDamping = true;
    c.dampingFactor = 0.09;
    c.rotateSpeed = 0.6;
    c.minDistance = 0.8;
    c.minPolarAngle = 0.15;
    // A little past horizontal: the famous views look up at their summits.
    c.maxPolarAngle = 1.75;
    if (current.current) c.target.set(...current.current.target);
    const onChange = () => invalidate();
    const onStart = () => {
      user.current = true;
      transition.current = null;
      onUserMoveRef.current();
    };
    c.addEventListener("change", onChange);
    c.addEventListener("start", onStart);
    controls.current = c;
    return () => {
      c.removeEventListener("change", onChange);
      c.removeEventListener("start", onStart);
      // dispose() disconnects, which also hands touch scrolling back.
      c.dispose();
      controls.current = null;
    };
  }, [interactive, camera, gl, invalidate]);

  useFrame(({ size }) => {
    const c = controls.current;
    const aspect = size.width / Math.max(1, size.height);
    const goalPose = goalRef.current(aspect);

    let target: Pose["target"];
    if (user.current && c) {
      if (c.update()) invalidate();
      target = [c.target.x, c.target.y, c.target.z];
    } else {
      let pose = goalPose;
      const t = transition.current;
      if (t) {
        const k = Math.min(1, (performance.now() - t.start) / TRANSITION_MS);
        pose = lerpPose(t.from, goalPose, ease(k));
        if (k >= 1) transition.current = null;
        invalidate();
      } else if (mode === "famous" && !reducedMotion) {
        const phase = (performance.now() / 1000 / DRIFT_PERIOD_S) * Math.PI * 2;
        pose = { ...pose, azimuth: pose.azimuth + (pose.drift ?? 0) * Math.sin(phase) };
        invalidate();
      }
      target = pose.target;
      camera.position.set(...poseToPosition(pose));
      if (camera.fov !== pose.fov) {
        camera.fov = pose.fov;
        camera.updateProjectionMatrix();
      }
      if (c) {
        c.target.set(...target);
        c.maxDistance = Math.max(goalPose.distance * 1.6, 4);
      }
    }

    // The leash only holds the user's orbit: a chosen view is placed by its
    // own maths and is never moved by it. It reaches at least as far as the
    // goal view, so letting go of an orbit never yanks the camera inward.
    const p = camera.position;
    if (user.current) {
      const g = poseToPosition(goalPose);
      const leash = Math.max(LEASH_SHARE * (terrain.tiers.far.width / 2), Math.hypot(g[0], g[2]) * 1.05);
      const r = Math.hypot(p.x, p.z);
      if (r > leash) {
        p.x *= leash / r;
        p.z *= leash / r;
      }
    }
    // The floor applies whoever is driving (the drift can swing a low
    // camera into a slope beside its view point).
    p.y = Math.max(p.y, groundY(terrain, p.x, p.z) + CLEARANCE);
    camera.lookAt(...target);
    // Markers and labels read the camera later this frame.
    camera.updateMatrixWorld();
    current.current = poseFrom([p.x, p.y, p.z], target, camera.fov);
    // Before every other frame callback (priority 0), so they all see this
    // frame's camera; a negative priority keeps R3F's own render.
  }, -1);

  return null;
}
