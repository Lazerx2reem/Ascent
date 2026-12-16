"use client";

import { useEffect, useState } from "react";
import { useConfirm } from "@/components/ConfirmDialog";
import EmptyState from "@/components/EmptyState";
import IconButton from "@/components/IconButton";
import PageHeader from "@/components/PageHeader";
import SessionForm from "@/components/SessionForm";
import { SkeletonRows } from "@/components/Skeleton";
import { formatDate } from "@/lib/format";
import { api, ApiError } from "@/lib/api";
import type { SessionCreate, SessionType, TrainingSession } from "@/lib/types";

const TYPE_LABELS: Record<SessionType, string> = {
  gym: "Gym",
  board: "Board",
  outdoor: "Outdoor",
  hangboard: "Hangboard",
  other: "Other",
};

export default function SessionsPage() {
  const confirm = useConfirm();
  const [sessions, setSessions] = useState<TrainingSession[] | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.listSessions().then(setSessions).catch((e) => setError(String(e.message)));
  }, []);

  async function onSubmit(values: SessionCreate) {
    setBusy(true);
    setError(null);
    try {
      const created = await api.createSession(values);
      setSessions((prev) => [created, ...(prev ?? [])]);
      setShowForm(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  async function onDelete(session: TrainingSession) {
    const ok = await confirm({
      title: "Delete this session?",
      body:
        session.plan_id != null
          ? `This session is logged against Week ${session.plan_week} · Day ${session.plan_day} of a training block. Deleting it un-logs that slot and moves your climber back.`
          : "It stops counting toward your volume, consistency, and load.",
      confirmLabel: "Delete session",
      danger: true,
    });
    if (!ok) return;
    await api.deleteSession(session.id);
    setSessions((prev) => (prev ?? []).filter((s) => s.id !== session.id));
  }

  return (
    <div>
      <PageHeader
        eyebrow="Your training"
        title="Training sessions"
        description="Gym days, board sessions, and hangboard work — duration, effort, and what you actually did."
        action={
          <button
            onClick={() => setShowForm((s) => !s)}
            className={showForm ? "btn-secondary" : "btn-primary"}
          >
            {showForm ? "Cancel" : "Log a session"}
          </button>
        }
      />

      {error && <p className="mt-3 text-sm text-red-600">{error}</p>}

      {showForm && (
        <SessionForm
          busy={busy}
          onSubmit={(values) => void onSubmit(values)}
          className="mt-4"
        />
      )}

      <div className="mt-4 space-y-2">
        {sessions === null && <SkeletonRows rows={4} />}
        {sessions?.length === 0 && (
          <EmptyState
            icon="sessions"
            title="No sessions logged yet"
            hint="Logging duration and RPE is what lets the training page spot consistency and recovery problems."
            action={
              <button onClick={() => setShowForm(true)} className="btn-primary">
                Log a session
              </button>
            }
          />
        )}
        {sessions?.map((session) => (
          <div
            key={session.id}
            className="card card-hover flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3"
          >
            <span className="rounded-full bg-sage-100 px-2.5 py-0.5 text-xs font-semibold text-sage-800">
              {TYPE_LABELS[session.session_type]}
            </span>
            <div className="min-w-0 flex-1">
              <p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-ink">
                <span>
                  {session.duration_minutes} min
                  {session.rpe != null && (
                    <span className="font-normal text-steel-500"> · RPE {session.rpe}</span>
                  )}
                </span>
                {session.plan_week != null && (
                  <span className="badge bg-lake-50 text-lake-700">
                    Plan W{session.plan_week}·D{session.plan_day}
                  </span>
                )}
              </p>
              {(session.workout_details?.length ?? 0) > 0 && (
                <p className="truncate text-xs text-steel-500">
                  {session.workout_details!
                    .map((w) => `${w.exercise}: ${w.detail || "—"} ×${w.sets}`)
                    .join(" · ")}
                </p>
              )}
              {session.notes && (
                <p className="truncate text-xs text-steel-500">{session.notes}</p>
              )}
            </div>
            <span className="text-xs tabular-nums text-steel-400">
              {formatDate(session.session_date)}
            </span>
            <IconButton
              icon="trash"
              label="Delete session"
              onClick={() => void onDelete(session)}
              tone="danger"
            />
          </div>
        ))}
      </div>
    </div>
  );
}
