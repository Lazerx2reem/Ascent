"use client";

import dynamic from "next/dynamic";
import { useEffect, useMemo, useRef, useState } from "react";
import { Skeleton } from "@/components/Skeleton";
import { usePrefersReducedMotion } from "@/lib/motion";
import { loadTerrain, type Terrain, TerrainMissing } from "@/lib/terrain";
import type { Expedition, Mountain } from "@/lib/types";
import { hasWebGL2 } from "@/lib/webgl";
import MountainFallback from "./MountainFallback";
import SceneErrorBoundary from "./SceneErrorBoundary";
import { buildSceneData } from "./sceneData";
import { detailFor, loadSurface, type Surface } from "./terrainGrid";

// The only import of the three.js bundle, and never on the server: a large
// chunk that only pays for itself once we know WebGL and the terrain are there.
const Scene = dynamic(() => import("./MountainScene"), {
  ssr: false,
  loading: () => <Skeleton className="h-full w-full rounded-2xl" />,
});

const DEFAULT_HEIGHT = "h-64 sm:h-[22rem] lg:h-[26rem]";

/**
 * Decides what to show for a mountain — the 3D scene, a skeleton while the
 * terrain loads, or the SVG profile when WebGL is missing or has failed —
 * and keeps the scene mounted across expedition updates.
 */
export default function MountainSceneLoader({
  mountain,
  expedition = null,
  className,
  labelMode = "all",
  interactive: interactiveProp,
  showAttribution = true,
}: {
  mountain: Mountain;
  expedition?: Expedition | null;
  /** Controls the container's height; defaults to a responsive hero size. */
  className?: string;
  labelMode?: "all" | "minimal";
  interactive?: boolean;
  showAttribution?: boolean;
}) {
  const container = useRef<HTMLDivElement>(null);
  // Terrain, its mesh and the mountain they belong to, as one value: while the
  // next mountain loads, the scene keeps drawing the previous set rather than
  // the old terrain under the new mountain's settings.
  const [shown, setShown] = useState<{ terrain: Terrain; surface: Surface; mountain: Mountain } | null>(null);
  // A mountain without v2 terrain yet is expected, not an error: it shows the
  // profile quietly. Anything else is logged for us, and still shows the profile.
  const [failed, setFailed] = useState(false);
  const [webgl, setWebgl] = useState<boolean | null>(null);
  const [contextLost, setContextLost] = useState(false);
  const [coarse, setCoarse] = useState(false);
  const [tapped, setTapped] = useState(false);
  const [inView, setInView] = useState(true);
  const reducedMotion = usePrefersReducedMotion();

  useEffect(() => {
    setWebgl(hasWebGL2());
    setCoarse(window.matchMedia("(pointer: coarse)").matches);
  }, []);

  // The previous pair stays up while the next one loads, so switching
  // mountains cross-fades rather than flashing a skeleton.
  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    loadTerrain(mountain.key, mountain.view.height_scale)
      .then(async (terrain) => {
        const surface = await loadSurface(terrain, detailFor());
        if (!cancelled) setShown({ terrain, surface, mountain });
      })
      .catch((e: unknown) => {
        if (!(e instanceof TerrainMissing)) console.warn(e);
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
    // The route points of a mountain never change under the same key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mountain.key]);

  // Off-screen scenes stop rendering entirely; a page of picker cards would
  // otherwise run eight render loops at once.
  useEffect(() => {
    const el = container.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      ([entry]) => setInView(entry.isIntersecting),
      { rootMargin: "80px" }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // The expedition drives marker state; it belongs to the shown mountain in
  // every flow that passes one (the picker passes null).
  const data = useMemo(
    () => (shown ? buildSceneData(shown.terrain, shown.surface, shown.mountain, expedition) : null),
    [shown, expedition]
  );

  // An explicit prop wins; otherwise touch devices start passive so the page
  // still scrolls, and a tap opts in.
  const interactive = interactiveProp ?? (tapped || !coarse);
  const showTap = interactiveProp === undefined && coarse && !interactive;

  const fallback = (
    <MountainFallback mountain={mountain} expedition={expedition} className="h-full w-full p-4" />
  );

  let body;
  if (webgl === false || failed || contextLost) {
    body = fallback;
  } else if (shown === null || data === null || webgl === null) {
    body = <Skeleton className="h-full w-full rounded-2xl" />;
  } else {
    body = (
      <SceneErrorBoundary resetKey={shown.mountain.key} fallback={fallback}>
        <Scene
          terrain={shown.terrain}
          surface={shown.surface}
          mountain={shown.mountain}
          data={data}
          reducedMotion={reducedMotion}
          interactive={interactive}
          labelMode={labelMode}
          inView={inView}
          onContextLost={() => setContextLost(true)}
        />
      </SceneErrorBoundary>
    );
  }

  return (
    <div>
      <div
        ref={container}
        className={`relative overflow-hidden rounded-2xl bg-gradient-to-b from-lake-50 to-mist ${className ?? DEFAULT_HEIGHT}`}
      >
        {body}
        {showTap && (
          <button
            type="button"
            onClick={() => setTapped(true)}
            className="btn-secondary absolute bottom-3 right-3 px-3 py-1.5 text-xs"
          >
            Tap to explore
          </button>
        )}
      </div>
      {showAttribution && (
        // One short line that opens to the full credits; the wording of each
        // credit is kept exactly as the registry gives it.
        <details className="group mt-0.5 text-[10px] leading-snug text-steel-400">
          <summary className="inline-flex min-h-6 cursor-pointer list-none items-center gap-1 rounded py-1 hover:text-steel-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-lake-500/40 [&::-webkit-details-marker]:hidden">
            <span
              aria-hidden="true"
              className="inline-block transition-transform group-open:rotate-90 motion-reduce:transition-none"
            >
              ›
            </span>
            Terrain &amp; imagery credits
          </summary>
          <p className="mt-0.5">{mountain.attribution.join(" · ")}</p>
        </details>
      )}
    </div>
  );
}
