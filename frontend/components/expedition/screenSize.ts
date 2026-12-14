import type { Object3D, PerspectiveCamera } from "three";
import { Vector3 } from "three";

const at = new Vector3();

/**
 * Scale for an object so one local unit is `px` CSS pixels on screen at its
 * distance: markers stay readable from the famous view and don't balloon
 * when zoomed in on the summit.
 */
export function screenScale(object: Object3D, camera: PerspectiveCamera, viewportHeight: number, px: number): number {
  object.getWorldPosition(at);
  const distance = at.distanceTo(camera.position);
  return (px * 2 * distance * Math.tan((camera.fov * Math.PI) / 360)) / Math.max(1, viewportHeight);
}
