"use client";

import { useEffect, useRef, useState } from "react";
import IconButton from "@/components/IconButton";
import { estimateWeeks, journeyLabel } from "@/lib/mountains";
import type { Mountain } from "@/lib/types";
import MountainFallback from "./MountainFallback";
import MountainSceneLoader from "./MountainSceneLoader";

const JOURNEY_STYLES: Record<ReturnType<typeof journeyLabel>, string> = {
  Short: "bg-sage-200 text-sage-800",
  Medium: "bg-lake-100 text-lake-800",
  Long: "bg-lake-50 text-lake-700",
};

/**
 * Pick a mountain: the chosen one rendered large, the rest in a scrolling row.
 * Stage count and the weeks it implies are on every card, because choosing a
 * mountain is also choosing how long the journey is.
 */
export default function MountainPicker({
  mountains,
  value,
  onChange,
}: {
  mountains: Mountain[];
  value: string | null;
  onChange: (key: string) => void;
}) {
  const selected = mountains.find((m) => m.key === value) ?? mountains[0];
  const row = useRef<HTMLDivElement>(null);
  const [small, setSmall] = useState(false);

  // Seven labels in a phone-width scene is clutter; keep the big three there.
  useEffect(() => {
    const query = window.matchMedia("(max-width: 639px)");
    const update = () => setSmall(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  function step(direction: -1 | 1) {
    const index = mountains.findIndex((m) => m.key === selected?.key);
    const next = mountains[(index + direction + mountains.length) % mountains.length];
    onChange(next.key);
    row.current
      ?.querySelector(`[data-key="${next.key}"]`)
      ?.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
  }

  if (!selected) return null;
  const [low, high] = estimateWeeks(selected.stages);

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-[11px] font-bold uppercase tracking-[0.15em] text-lake-600">
            {selected.range} · {selected.country}
          </p>
          <h2 className="mt-1 text-2xl font-bold leading-tight text-ink">{selected.name}</h2>
          <p className="mt-1 text-sm text-steel-500">
            {selected.summit_elevation_m.toLocaleString()} m · {selected.route_name} ·{" "}
            {selected.stages} stages · about {low}–{high} weeks
          </p>
        </div>
        <div className="flex gap-1">
          <IconButton icon="chevronLeft" label="Previous mountain" onClick={() => step(-1)} />
          <IconButton icon="chevronRight" label="Next mountain" onClick={() => step(1)} />
        </div>
      </div>

      <div className="mt-3">
        {/* No key: the loader keeps the previous terrain up while the next loads. */}
        <MountainSceneLoader
          mountain={selected}
          expedition={null}
          className="h-64 sm:h-80 lg:h-96"
          labelMode={small ? "minimal" : "all"}
        />
      </div>

      <div
        ref={row}
        className="-mx-4 mt-3 flex snap-x snap-mandatory gap-3 overflow-x-auto px-4 pb-2 pt-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {mountains.map((mountain) => {
          const active = mountain.key === selected.key;
          const [a, b] = estimateWeeks(mountain.stages);
          const journey = journeyLabel(mountain.stages);
          return (
            <button
              key={mountain.key}
              type="button"
              data-key={mountain.key}
              onClick={() => onChange(mountain.key)}
              aria-pressed={active}
              className={`card card-hover w-56 shrink-0 snap-center p-3 text-left transition-shadow ${
                active ? "ring-2 ring-lake-500 shadow-glow" : ""
              }`}
            >
              <div className="aspect-video overflow-hidden rounded-lg bg-lake-50">
                <Thumb mountain={mountain} />
              </div>
              <div className="mt-2.5 flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-ink">{mountain.name}</p>
                  <p className="truncate text-xs text-steel-500">
                    {mountain.summit_elevation_m.toLocaleString()} m · {mountain.range}
                  </p>
                </div>
                <span className={`badge shrink-0 ${JOURNEY_STYLES[journey]}`}>{journey}</span>
              </div>
              <p className="mt-1.5 text-xs text-steel-500">
                {mountain.stages} stages · ≈ {a}–{b} weeks
              </p>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/**
 * The mountain's famous view (scripts/capture-thumbs.mjs), or its compact profile
 * if the picture can't load. Decorative: the card already names the mountain.
 */
function Thumb({ mountain }: { mountain: Mountain }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <MountainFallback mountain={mountain} compact className="h-full w-full" />;
  return (
    /* eslint-disable-next-line @next/next/no-img-element */
    <img
      src={`/terrain/${mountain.key}/thumb.webp`}
      alt=""
      loading="lazy"
      decoding="async"
      onError={() => setFailed(true)}
      className="h-full w-full object-cover"
    />
  );
}
