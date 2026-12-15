"use client";

import Link from "next/link";
import { useState } from "react";
import { useConfirm } from "@/components/ConfirmDialog";
import HBarChart from "@/components/HBarChart";
import PlannedSessionCard from "@/components/PlannedSessionCard";
import SessionForm from "@/components/SessionForm";
import { api, ApiError } from "@/lib/api";
import { plannedToSessionInitial } from "@/lib/mountains";
import { byWeek } from "@/lib/training";
import type { Expedition, ExpeditionStage, SessionCreate, StagePlan } from "@/lib/types";
import NextBlockPicker from "./NextBlockPicker";

/**
 * The current stage's training block: what to do next, the schedule week by
 * week, and a Log button on every planned session. Logging here is the same
 * logbook entry as the Sessions page makes — it just arrives pre-filled and
 * linked to its slot, which is what moves the climber.
 */
export default function StageBlock({
  expedition,
  stage,
  plan,
  onChanged,
  onError,
}: {
  expedition: Expedition;
  stage: ExpeditionStage;
  plan: StagePlan;
  /** Called after any change so the page refetches and the scene animates. */
  onChanged: () => Promise<void> | void;
  onError: (message: string) => void;
}) {
  const confirm = useConfirm();
  const [openSlot, setOpenSlot] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [changing, setChanging] = useState(false);

  const { progress } = plan;
  const next = progress.next_slot;
  const currentWeek = next?.week ?? plan.weeks;
  const isFinalStage = stage.index === expedition.mountain.stages - 1;
  const weeks = byWeek(plan.sessions);

  async function logSession(values: SessionCreate) {
    // The last slot of the last stage is the summit, and summits are final.
    if (isFinalStage && progress.total - progress.logged === 1) {
      const ok = await confirm({
        title: "This completes your summit push",
        body: `Logging this session puts you on top of ${expedition.mountain.name}. Summits can't be undone — ready?`,
        confirmLabel: "Log it — to the summit",
      });
      if (!ok) return;
    }
    setBusy(true);
    try {
      await api.createSession(values);
      setOpenSlot(null);
      await onChanged();
    } catch (err) {
      onError(err instanceof ApiError ? err.message : "Could not log that session");
    } finally {
      setBusy(false);
    }
  }

  async function rebuild(values: { weeks: number; days_per_week: number }) {
    setBusy(true);
    try {
      await api.rebuildCurrentStage(values);
      setChanging(false);
      await onChanged();
    } catch (err) {
      onError(err instanceof ApiError ? err.message : "Could not change the block");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      {/* Next up */}
      <section className="card p-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <p className="text-[11px] font-bold uppercase tracking-[0.15em] text-lake-600">
              {next ? "Next up" : "Block complete"}
            </p>
            <h2 className="mt-1 text-lg font-bold leading-tight text-ink">
              {next ? `Week ${next.week} · Day ${next.day} — ${next.title}` : `${stage.to_point.name} is yours`}
            </h2>
          </div>
          <p className="text-xs tabular-nums text-steel-500">
            Week {currentWeek} of {plan.weeks} · {progress.logged}/{progress.total} logged
          </p>
        </div>
        <p className="mt-2 text-sm leading-relaxed text-steel-600">{plan.summary}</p>
        {plan.cautions.map((caution) => (
          <p
            key={caution}
            className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800"
          >
            {caution}
          </p>
        ))}

        <div className="mt-4">
          <HBarChart
            ariaLabel="Sessions logged per week"
            data={weeks.map(([week, sessions]) => ({
              label: `Wk ${week}`,
              value: sessions.filter((s) => s.logged).length,
            }))}
            max={plan.days_per_week}
            format={(value) => `${value}/${plan.days_per_week}`}
          />
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-steel-200 pt-3 text-xs text-steel-400">
          <span>
            Block {stage.index + 1} of {expedition.mountain.stages} · {stage.from_point.name} →{" "}
            {stage.to_point.name}
          </span>
          {progress.logged === 0 && !changing && (
            <button onClick={() => setChanging(true)} className="font-medium text-lake-700 hover:underline">
              Change block length
            </button>
          )}
          <Link href="/training" className="ml-auto font-medium text-lake-700 hover:underline">
            See on Training →
          </Link>
        </div>

        {changing && (
          <div className="mt-4 rounded-xl border border-steel-200 bg-mist p-4">
            <NextBlockPicker
              compact
              title="Change this block"
              description="Nothing is logged yet, so the block can be rebuilt with a different length."
              submitLabel="Rebuild block"
              defaults={{ weeks: plan.weeks, days_per_week: plan.days_per_week }}
              busy={busy}
              onSubmit={(values) => void rebuild(values)}
              onCancel={() => setChanging(false)}
            />
          </div>
        )}
      </section>

      {/* Schedule */}
      <section className="card p-5">
        <h2 className="font-semibold text-ink">Schedule</h2>
        <p className="mt-0.5 text-xs text-steel-400">
          Log each planned session when you do it — any date is fine. The block is complete when
          every one is logged.
        </p>
        <div className="mt-4 space-y-4">
          {weeks.map(([week, sessions]) => {
            const done = sessions.every((s) => s.logged);
            const heading = (
              <p className="text-xs font-semibold uppercase tracking-wide text-steel-400">
                Week {week}
                {week === plan.weeks && plan.weeks >= 4 && " · deload"}
                {done && " · complete"}
              </p>
            );
            const cards = (
              <div className="mt-2 space-y-2">
                {sessions.map((session) => {
                  const key = `${session.week}-${session.day}`;
                  const isNext = next?.week === session.week && next?.day === session.day;
                  return (
                    <PlannedSessionCard
                      key={key}
                      session={session}
                      logged={session.logged}
                      highlight={isNext}
                      busy={busy}
                      onLog={() => setOpenSlot(openSlot === key ? null : key)}
                    >
                      {openSlot === key && (
                        <SessionForm
                          className="mt-3"
                          initial={plannedToSessionInitial(plan.id, session)}
                          submitLabel="Log session"
                          busy={busy}
                          heading={`Log Week ${session.week} · Day ${session.day}`}
                          onSubmit={(values) => void logSession(values)}
                          onCancel={() => setOpenSlot(null)}
                        />
                      )}
                    </PlannedSessionCard>
                  );
                })}
              </div>
            );
            // Finished weeks fold away so the schedule stays about what's left.
            return done ? (
              <details key={week} className="group">
                <summary className="cursor-pointer list-none [&::-webkit-details-marker]:hidden">
                  <span className="flex items-center gap-2">
                    {heading}
                    <span className="text-[10px] text-steel-400 group-open:hidden">show</span>
                  </span>
                </summary>
                {cards}
              </details>
            ) : (
              <div key={week}>
                {heading}
                {cards}
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
