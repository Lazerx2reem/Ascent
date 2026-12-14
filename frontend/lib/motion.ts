import { useEffect, useState } from "react";

/**
 * Whether the viewer asked for reduced motion. Starts false so the server and
 * first client render agree, then follows the media query — which means the
 * 3D scene must derive its auto-rotation from this each render, not read it
 * once into initial state.
 */
export function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduced(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return reduced;
}
