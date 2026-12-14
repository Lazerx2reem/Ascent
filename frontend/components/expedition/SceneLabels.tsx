"use client";

import { type MutableRefObject } from "react";
import { type Camera, Vector3 } from "three";
import { useFrame } from "@react-three/fiber";
import { groundY, type Terrain } from "@/lib/terrain";
import { locateOnRoute, pointAlong, type SceneCamp, type Vec3 } from "./sceneData";

/**
 * Camp labels as one DOM layer over the canvas, placed by a projector inside
 * it. Seeing every label at once is what lets them avoid each other, stay
 * inside the frame and hide when a ridge is in front of their camp; it also
 * replaces drei's Html, whose per-label React roots broke on remount.
 */

export interface LabelItem {
  key: string;
  text: string;
  tone: string;
  position: Vec3;
  /** Higher wins a contested spot. */
  priority: number;
  /** The summit: named even when its own crater rim or a shoulder grazes the line of sight. */
  summit?: boolean;
}

const TONE: Record<SceneCamp["status"], string> = {
  complete: "text-lake-700",
  active: "text-ink ring-1 ring-lake-300",
  locked: "text-steel-500",
  start: "text-steel-500",
};

export function labelItems(camps: SceneCamp[], show: (camp: SceneCamp) => boolean): LabelItem[] {
  return camps.filter(show).map((camp) => ({
    key: String(camp.pointIndex),
    text: `${camp.name} · ${camp.elevation_m.toLocaleString()} m`,
    tone: TONE[camp.status],
    position: camp.position,
    priority: camp.status === "active" ? 4 : camp.kind === "summit" ? 3 : camp.kind === "start" ? 2 : 1,
    summit: camp.kind === "summit",
  }));
}

type Nodes = MutableRefObject<Map<string, HTMLSpanElement>>;

/** The DOM half: absolutely positioned spans the projector moves. */
export function LabelLayer({ items, nodes }: { items: LabelItem[]; nodes: Nodes }) {
  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden>
      {items.map((item) => (
        <span
          key={item.key}
          ref={(el) => {
            if (el) nodes.current.set(item.key, el);
            else nodes.current.delete(item.key);
          }}
          style={{ opacity: 0 }}
          className={`absolute left-0 top-0 whitespace-nowrap rounded-full bg-white/90 px-2 py-0.5 text-[11px] font-semibold shadow-card transition-opacity duration-200 will-change-transform ${item.tone}`}
        >
          {item.text}
        </span>
      ))}
    </div>
  );
}

/**
 * A small chip on the frame's edge pointing at the climber when the view
 * leaves them out (early in a climb the famous view often starts above the
 * trailhead). It costs the mountain's framing nothing: hidden whenever the
 * climber is in frame.
 */
export function ClimberPointer({ node }: { node: MutableRefObject<HTMLSpanElement | null> }) {
  return (
    <span
      ref={node}
      aria-hidden
      style={{ opacity: 0 }}
      className="pointer-events-none absolute left-0 top-0 inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-lake-700 px-2 py-0.5 text-[11px] font-semibold text-white shadow-card transition-opacity duration-200 will-change-transform"
    >
      You <span data-arrow>↓</span>
    </span>
  );
}

export interface ClimberTrack {
  node: MutableRefObject<HTMLSpanElement | null>;
  segments: Vec3[][];
  /** Animated segment + fraction, as the climber marker writes it. */
  progress: MutableRefObject<number>;
}

// Gap between a camp's dot and its label, and kept around each label.
const GAP = 12;
const PAD = 4;
const OCCLUSION_STEPS = 20;
const v = new Vector3();

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

const overlaps = (a: Box, b: Box) =>
  a.x < b.x + b.w + PAD && b.x < a.x + a.w + PAD && a.y < b.y + b.h + PAD && b.y < a.y + a.h + PAD;

/** The canvas half: projects, tests and places every label each drawn frame. */
export function LabelProjector({
  items,
  nodes,
  terrain,
  axis,
  obstacles,
  climber,
}: {
  items: LabelItem[];
  nodes: Nodes;
  terrain: Terrain;
  /** The summit: labels left of it sit to the left of their camp, and vice versa, off the mountain. */
  axis: Vec3;
  /** Other overlay elements (caption, view switch) labels must not cover. */
  obstacles: MutableRefObject<(HTMLElement | null)[]>;
  /** Set when there is a climber to point at once they leave the frame. */
  climber?: ClimberTrack;
}) {
  useFrame(({ camera, size }) => {
    const placed: Box[] = obstacles.current.flatMap((el) =>
      el ? [{ x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight }] : []
    );
    // Every read before any write, so moving one label never forces a
    // layout to measure the next.
    const chip = climber?.node.current;
    const chipSize = chip ? { w: chip.offsetWidth, h: chip.offsetHeight } : null;
    const order = [...items]
      .sort((a, b) => b.priority - a.priority)
      .flatMap((item) => {
        const el = nodes.current.get(item.key);
        return el ? [{ item, el, w: el.offsetWidth, h: el.offsetHeight }] : [];
      });
    if (climber && chip && chipSize) {
      const box = pointAtClimber(climber, chip, chipSize, camera, size, placed);
      if (box) placed.push(box);
    }
    v.set(...axis).project(camera);
    const axisX = ((v.x + 1) / 2) * size.width;
    for (const { item, el, w, h } of order) {
      const box = place(item, w, h, camera, size, placed, terrain, axisX);
      if (box) {
        placed.push(box);
        el.style.transform = `translate3d(${Math.round(box.x)}px, ${Math.round(box.y)}px, 0)`;
        el.style.opacity = "1";
      } else {
        el.style.opacity = "0";
      }
    }
  });
  return null;
}

function place(
  item: LabelItem,
  w: number,
  h: number,
  camera: Camera,
  size: { width: number; height: number },
  placed: Box[],
  terrain: Terrain,
  axisX: number
): Box | null {
  const [px, py, pz] = item.position;
  v.set(px, py, pz).project(camera);
  if (v.z > 1 || v.z < -1) return null;
  const sx = ((v.x + 1) / 2) * size.width;
  const sy = ((1 - v.y) / 2) * size.height;
  // A camp outside the frame keeps its label out of it too.
  if (sx < 0 || sx > size.width || sy < 0 || sy > size.height) return null;

  // Hidden behind terrain: walk from the eye to the camp and look for ground
  // above the line of sight (a few metres of slack for the camp's own slope).
  const c = camera.position;
  // The summit's slack grows with distance: from tens of kilometres a
  // grazing ray over its own rim (Kilimanjaro's crater) is not a ridge in
  // front of it.
  const slack = item.summit ? 0.01 + 0.03 * Math.hypot(px - c.x, py - c.y, pz - c.z) : 0.01;
  for (let k = 1; k < OCCLUSION_STEPS; k++) {
    const t = k / OCCLUSION_STEPS;
    const x = c.x + (px - c.x) * t;
    const y = c.y + (py - c.y) * t;
    const z = c.z + (pz - c.z) * t;
    if (groundY(terrain, x, z) > y + slack) return null;
  }

  const above = { x: sx - w / 2, y: sy - h - GAP, w, h };
  const right = { x: sx + GAP, y: sy - h / 2, w, h };
  const left = { x: sx - w - GAP, y: sy - h / 2, w, h };
  const below = { x: sx - w / 2, y: sy + GAP, w, h };
  // Off the mountain first: a label above a camp on a ridge would cover the
  // very skyline that makes the peak recognisable. A summit near the top
  // of the frame has no room above, so beside it comes next, never on it.
  const side = sx - axisX;
  const candidates =
    Math.abs(side) < 8 ? [above, right, left, below] : side < 0 ? [left, above, below, right] : [right, above, below, left];
  const fits = (b: Box) =>
    b.x >= PAD && b.y >= PAD && b.x + w <= size.width - PAD && b.y + h <= size.height - PAD;
  // The point the label names, with a dot's worth of room around it.
  const anchor = { x: sx - 6, y: sy - 6, w: 12, h: 12 };
  for (const b of candidates) {
    if (fits(b) && !placed.some((p) => overlaps(p, b))) return b;
  }
  for (const b of candidates) {
    // Then slide inward rather than clip at the frame's edge, as long as
    // the slide doesn't land the label on its own point.
    b.x = Math.min(Math.max(b.x, PAD), size.width - w - PAD);
    b.y = Math.min(Math.max(b.y, PAD), size.height - h - PAD);
    if (!overlaps(anchor, b) && !placed.some((p) => overlaps(p, b))) return b;
  }
  return null;
}

// How far outside the frame the climber's dot may sit before the chip shows:
// about its own radius, so a dot just on the edge doesn't flicker the chip.
const EDGE_SLACK = 6;

function pointAtClimber(
  climber: ClimberTrack,
  el: HTMLSpanElement,
  { w, h }: { w: number; h: number },
  camera: Camera,
  size: { width: number; height: number },
  placed: Box[]
): Box | null {
  const { segments, progress } = climber;
  if (segments.length === 0) {
    el.style.opacity = "0";
    return null;
  }
  const { segment, fraction } = locateOnRoute(segments.length, progress.current);
  v.set(...pointAlong(segments[segment], fraction)).project(camera);
  // Behind the camera the projection mirrors: flip it to point the right way.
  const behind = v.z > 1;
  const nx = behind ? -v.x : v.x;
  const ny = behind ? -v.y : v.y;
  const sx = ((nx + 1) / 2) * size.width;
  const sy = ((1 - ny) / 2) * size.height;
  const inside =
    !behind && sx > -EDGE_SLACK && sx < size.width + EDGE_SLACK && sy > -EDGE_SLACK && sy < size.height + EDGE_SLACK;
  if (inside) {
    el.style.opacity = "0";
    return null;
  }
  // Along the line from the frame's centre to the climber, stop at the edge.
  const cx = size.width / 2;
  const cy = size.height / 2;
  const dx = sx - cx;
  const dy = sy - cy;
  const reachX = (size.width / 2 - w / 2 - PAD) / Math.max(Math.abs(dx), 1e-6);
  const reachY = (size.height / 2 - h / 2 - PAD) / Math.max(Math.abs(dy), 1e-6);
  const t = Math.min(reachX, reachY);
  let box = { x: cx + dx * t - w / 2, y: cy + dy * t - h / 2, w, h };
  // Keep clear of the caption and view switch by sliding along the edge.
  for (const p of placed) {
    if (!overlaps(p, box)) continue;
    box = reachY <= reachX ? { ...box, x: p.x + p.w + PAD * 2 } : { ...box, y: p.y + p.h + PAD * 2 };
  }
  const arrow = el.querySelector<HTMLElement>("[data-arrow]");
  if (arrow) {
    const deg = (Math.atan2(dy, dx) * 180) / Math.PI - 90;
    arrow.style.display = "inline-block";
    arrow.style.transform = `rotate(${Math.round(deg)}deg)`;
  }
  el.style.transform = `translate3d(${Math.round(box.x)}px, ${Math.round(box.y)}px, 0)`;
  el.style.opacity = "1";
  return box;
}
