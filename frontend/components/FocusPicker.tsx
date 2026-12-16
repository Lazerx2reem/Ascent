"use client";

import { useEffect, useState } from "react";
import { Skeleton } from "@/components/Skeleton";
import { api, ApiError } from "@/lib/api";
import type { FocusArea } from "@/lib/types";

/** Fingers are the one focus that can hurt someone who picks it too early. */
const FINGER_WARNING =
  "Finger training suits climbers who already have a base (around V4+). Warm up thoroughly and progress by load, never by sets.";

/**
 * Chip picker for the plan generator's focus areas, capped so a block stays a
 * block rather than a wish list. Shared by the profile and onboarding.
 */
export default function FocusPicker({
  value,
  onChange,
  max = 3,
}: {
  value: string[];
  onChange: (keys: string[]) => void;
  max?: number;
}) {
  const [areas, setAreas] = useState<FocusArea[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .focusAreas()
      .then(setAreas)
      .catch((e) =>
        setError(e instanceof ApiError ? e.message : "Could not load the focus areas")
      );
  }, []);

  function toggle(key: string) {
    if (value.includes(key)) onChange(value.filter((k) => k !== key));
    else if (value.length < max) onChange([...value, key]);
  }

  if (error) return <p className="text-sm text-red-600">{error}</p>;
  if (areas === null) {
    return (
      <div className="flex flex-wrap gap-2">
        {Array.from({ length: 5 }, (_, i) => (
          <Skeleton key={i} className="h-7 w-24 rounded-full" />
        ))}
      </div>
    );
  }

  const atMax = value.length >= max;
  const selected = areas.filter((a) => value.includes(a.key));

  return (
    <div>
      <div className="flex flex-wrap gap-2">
        {areas.map((area) => {
          const on = value.includes(area.key);
          const locked = !on && atMax;
          return (
            <button
              key={area.key}
              type="button"
              aria-pressed={on}
              disabled={locked}
              title={locked ? `Pick up to ${max}` : undefined}
              onClick={() => toggle(area.key)}
              className={`rounded-full px-3 py-1 text-xs font-medium transition-colors ${
                on
                  ? "bg-lake-50 text-lake-700 ring-1 ring-lake-300"
                  : "bg-steel-100 text-steel-600 hover:bg-steel-200"
              } ${locked ? "cursor-not-allowed opacity-50" : ""}`}
            >
              {area.label}
            </button>
          );
        })}
      </div>

      {selected.length === 0 ? (
        <p className="mt-2 text-xs text-steel-500">
          Nothing picked — your block will be built around base mileage.
        </p>
      ) : (
        <ul className="mt-2 space-y-0.5">
          {selected.map((area) => (
            <li key={area.key} className="text-xs text-steel-500">
              <span className="font-medium text-steel-600">{area.label}:</span> {area.notes}
            </li>
          ))}
        </ul>
      )}

      {value.includes("finger_strength") && (
        <p className="mt-2 rounded-xl border border-amber-200 bg-amber-50 p-2 text-xs text-amber-800">
          {FINGER_WARNING}
        </p>
      )}
    </div>
  );
}
