/**
 * WebGL2 availability, checked once per page. Kept free of three.js so the
 * scene loader can decide on a fallback before the 3D chunk is fetched.
 *
 * Only call from an effect or event handler — it touches `document`.
 */
let cached: boolean | null = null;

export function hasWebGL2(): boolean {
  if (cached !== null) return cached;
  try {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2");
    cached = gl !== null;
    // Browsers cap live contexts (Chrome warns past ~16); give the probe back.
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
  } catch {
    cached = false;
  }
  return cached;
}
