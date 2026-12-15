"use client";

import { type ReactNode, useState } from "react";
import { EXPEDITION_WEEK_OPTIONS, PLAN_DAY_OPTIONS } from "@/lib/training";
import type { StageStart } from "@/lib/types";

/**
 * Shape of a block: how many weeks, how many sessions a week. Used to start
 * the next stage and to change a block nobody has logged against yet.
 */
export default function NextBlockPicker({
  title,
  description,
  submitLabel,
  defaults,
  busy,
  onSubmit,
  onCancel,
  compact = false,
}: {
  title: ReactNode;
  description?: ReactNode;
  submitLabel: string;
  defaults: StageStart;
  busy: boolean;
  onSubmit: (values: StageStart) => void;
  onCancel?: () => void;
  compact?: boolean;
}) {
  const [weeks, setWeeks] = useState(defaults.weeks);
  const [days, setDays] = useState(defaults.days_per_week);

  return (
    <div className={compact ? "" : "card p-5"}>
      <h2 className={compact ? "text-sm font-semibold text-ink" : "font-semibold text-ink"}>
        {title}
      </h2>
      {description && (
        <p className="mt-1 text-sm leading-relaxed text-steel-500">{description}</p>
      )}
      <div className="mt-4 flex flex-wrap items-end gap-5">
        <div>
          <p className="label">Weeks</p>
          <div className="segment-group mt-1 w-max">
            {EXPEDITION_WEEK_OPTIONS.map((w) => (
              <button
                key={w}
                type="button"
                onClick={() => setWeeks(w)}
                className={`segment ${weeks === w ? "segment-active" : ""}`}
              >
                {w}
              </button>
            ))}
          </div>
        </div>
        <div>
          <p className="label">Sessions a week</p>
          <div className="segment-group mt-1 w-max">
            {PLAN_DAY_OPTIONS.map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => setDays(d)}
                className={`segment ${days === d ? "segment-active" : ""}`}
              >
                {d}
              </button>
            ))}
          </div>
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => onSubmit({ weeks, days_per_week: days })}
            className="btn-primary"
          >
            {busy ? "Building…" : submitLabel}
          </button>
          {onCancel && (
            <button type="button" onClick={onCancel} className="btn-secondary">
              Cancel
            </button>
          )}
        </div>
      </div>
      <p className="mt-2 text-xs text-steel-400">
        {weeks * days} sessions · built from what you asked to improve and what your logbook
        shows{weeks >= 4 ? ` · week ${weeks} is a deload` : ""}.
      </p>
    </div>
  );
}
