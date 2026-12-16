"use client";

import { FormEvent, ReactNode, useState } from "react";
import { todayIso } from "@/lib/format";
import type { SessionCreate, SessionType, WorkoutItem } from "@/lib/types";

const TYPE_LABELS: Record<SessionType, string> = {
  gym: "Gym",
  board: "Board",
  outdoor: "Outdoor",
  hangboard: "Hangboard",
  other: "Other",
};

/** Suggestions only — a planned block's name ("Steep bouldering") must survive. */
const EXERCISE_PRESETS = ["hangboard", "campus", "core", "other"];

/**
 * The session fields, shared by the sessions page and "log this planned
 * session" on the training page so the two can't drift. A plan slot passed in
 * `initial` isn't editable here: it rides through to the submitted values so
 * the logbook entry lands on the slot it was opened from.
 */
export default function SessionForm({
  initial,
  submitLabel = "Save session",
  busy,
  onSubmit,
  onCancel,
  heading,
  className = "",
}: {
  initial?: Partial<SessionCreate>;
  submitLabel?: string;
  busy: boolean;
  onSubmit: (values: SessionCreate) => void;
  onCancel?: () => void;
  heading?: ReactNode;
  className?: string;
}) {
  const [sessionDate, setSessionDate] = useState(
    () => initial?.session_date ?? todayIso()
  );
  const [sessionType, setSessionType] = useState<SessionType>(initial?.session_type ?? "gym");
  const [duration, setDuration] = useState(initial?.duration_minutes ?? 90);
  const [rpe, setRpe] = useState(initial?.rpe ?? 6);
  const [notes, setNotes] = useState(initial?.notes ?? "");
  const [workout, setWorkout] = useState<WorkoutItem[]>(
    () => initial?.workout_details?.map((w) => ({ ...w })) ?? []
  );

  const { plan_id, plan_week, plan_day } = initial ?? {};
  const fromPlan = plan_week != null && plan_day != null;

  function updateWorkoutItem(index: number, patch: Partial<WorkoutItem>) {
    setWorkout((items) =>
      items.map((item, i) => (i === index ? { ...item, ...patch } : item))
    );
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    onSubmit({
      session_date: sessionDate,
      session_type: sessionType,
      duration_minutes: duration,
      rpe,
      notes: notes.trim() || null,
      workout_details: workout.length > 0 ? workout : null,
      plan_id,
      plan_week,
      plan_day,
    });
  }

  return (
    <form
      onSubmit={submit}
      className={`card grid grid-cols-1 gap-4 p-5 sm:grid-cols-2 lg:grid-cols-4 ${className}`}
    >
      {(heading || fromPlan) && (
        <div className="flex flex-wrap items-center gap-2 sm:col-span-2 lg:col-span-4">
          {heading && <h3 className="text-sm font-semibold text-ink">{heading}</h3>}
          {fromPlan && (
            <span className="badge bg-lake-50 text-lake-700">
              From plan · W{plan_week} D{plan_day}
            </span>
          )}
        </div>
      )}
      <label className="block">
        <span className="label">Date</span>
        <input
          type="date"
          required
          value={sessionDate}
          onChange={(e) => setSessionDate(e.target.value)}
          className="field"
        />
      </label>
      <label className="block">
        <span className="label">Type</span>
        <select
          value={sessionType}
          onChange={(e) => setSessionType(e.target.value as SessionType)}
          className="field"
        >
          {Object.entries(TYPE_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label className="block">
        <span className="label">Duration (min)</span>
        <input
          type="number"
          min={1}
          value={duration}
          onChange={(e) => setDuration(Number(e.target.value))}
          className="field"
        />
      </label>
      <label className="block">
        <span className="label">RPE (1–10)</span>
        <input
          type="number"
          min={1}
          max={10}
          value={rpe}
          onChange={(e) => setRpe(Number(e.target.value))}
          className="field"
        />
      </label>

      <div className="sm:col-span-2 lg:col-span-4">
        <div className="flex items-center justify-between">
          <span className="text-sm font-medium">Hangboard / campus sets</span>
          <button
            type="button"
            onClick={() =>
              setWorkout((w) => [...w, { exercise: "hangboard", detail: "", sets: 3 }])
            }
            className="text-sm font-semibold text-lake-600 hover:text-lake-700 hover:underline"
          >
            + Add set group
          </button>
        </div>
        <datalist id="session-exercise-presets">
          {EXERCISE_PRESETS.map((preset) => (
            <option key={preset} value={preset} />
          ))}
        </datalist>
        {workout.map((item, i) => (
          <div key={i} className="mt-2 flex flex-wrap items-center gap-2">
            <input
              list="session-exercise-presets"
              aria-label="Exercise"
              value={item.exercise}
              onChange={(e) => updateWorkoutItem(i, { exercise: e.target.value })}
              placeholder="exercise"
              className="field mt-0 w-40"
            />
            <input
              aria-label="Detail"
              value={item.detail}
              onChange={(e) => updateWorkoutItem(i, { detail: e.target.value })}
              placeholder='e.g. "20mm 7/3 repeaters"'
              className="field mt-0 min-w-40 flex-1"
            />
            <input
              type="number"
              min={1}
              aria-label="Sets"
              value={item.sets}
              onChange={(e) => updateWorkoutItem(i, { sets: Number(e.target.value) })}
              className="field mt-0 w-20"
            />
            <span className="text-xs text-steel-500">sets</span>
            <button
              type="button"
              onClick={() => setWorkout((w) => w.filter((_, j) => j !== i))}
              className="text-xs text-steel-400 transition-colors hover:text-red-600"
            >
              remove
            </button>
          </div>
        ))}
      </div>

      <label className="block sm:col-span-2 lg:col-span-4">
        <span className="label">Notes</span>
        <textarea
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          rows={2}
          className="field"
        />
      </label>
      <div className="flex gap-3 sm:col-span-2 lg:col-span-4">
        <button type="submit" disabled={busy} className="btn-primary">
          {busy ? "Saving…" : submitLabel}
        </button>
        {onCancel && (
          <button type="button" onClick={onCancel} className="btn-secondary">
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}
