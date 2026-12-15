"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { useConfirm } from "@/components/ConfirmDialog";
import EmptyState from "@/components/EmptyState";
import PageHeader from "@/components/PageHeader";
import { Skeleton, SkeletonRows } from "@/components/Skeleton";
import CampTimeline from "@/components/expedition/CampTimeline";
import { ProgressBar } from "@/components/expedition/ExpeditionHero";
import MountainFallback from "@/components/expedition/MountainFallback";
import MountainSceneLoader from "@/components/expedition/MountainSceneLoader";
import NextBlockPicker from "@/components/expedition/NextBlockPicker";
import StageBlock from "@/components/expedition/StageBlock";
import SummitBanner from "@/components/expedition/SummitBanner";
import { api, ApiError } from "@/lib/api";
import { formatTimestamp } from "@/lib/format";
import { activeStage, stageLabel } from "@/lib/mountains";
import type { Expedition, ExpeditionStatus, ExpeditionSummary, StageStart } from "@/lib/types";

const STATUS_STYLES: Record<ExpeditionStatus, string> = {
  active: "bg-lake-100 text-lake-800",
  summited: "bg-sage-200 text-sage-800",
  abandoned: "bg-steel-100 text-steel-600",
};

export default function ExpeditionPage() {
  const confirm = useConfirm();
  const [expedition, setExpedition] = useState<Expedition | null | undefined>(undefined);
  const [history, setHistory] = useState<ExpeditionSummary[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // A failed first load is not "no expedition": it gets its own retry state.
  const loaded = useRef(false);
  const [loadFailed, setLoadFailed] = useState(false);

  // Silent on purpose: logging a session refetches, and the scene must not
  // flash back to a skeleton while the climber is meant to be moving.
  const refresh = useCallback(async () => {
    try {
      const [current, past] = await Promise.all([api.currentExpedition(), api.listExpeditions()]);
      setExpedition(current);
      setHistory(past);
      loaded.current = true;
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not load your expedition");
      if (!loaded.current) setLoadFailed(true);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function startNext(values: StageStart) {
    setBusy(true);
    setError(null);
    try {
      await api.startNextStage(values);
      await refresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not start the next block");
    } finally {
      setBusy(false);
    }
  }

  async function abandon() {
    if (!expedition) return;
    const ok = await confirm({
      title: `Abandon ${expedition.mountain.name}?`,
      body: "Your training blocks and every logged session stay in your logbook. The expedition moves to your history and you can choose a new mountain.",
      confirmLabel: "Abandon expedition",
      danger: true,
    });
    if (!ok) return;
    try {
      await api.abandonExpedition();
      await refresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not abandon the expedition");
    }
  }

  if (loadFailed) {
    return (
      <div>
        <PageHeader eyebrow="Expedition" title="Your expedition" />
        <div className="mt-5">
          <EmptyState
            icon="mountain"
            title="Could not load your expedition"
            hint={error ?? "Check your connection and try again."}
            action={
              <button
                onClick={() => {
                  setLoadFailed(false);
                  setError(null);
                  void refresh();
                }}
                className="btn-primary"
              >
                Try again
              </button>
            }
          />
        </div>
      </div>
    );
  }

  if (expedition === undefined) {
    return (
      <div>
        <Skeleton className="h-3 w-24" />
        <Skeleton className="mt-3 h-8 w-64" />
        <Skeleton className="mt-5 h-72 w-full rounded-2xl" />
        <div className="mt-4">
          <SkeletonRows rows={3} />
        </div>
      </div>
    );
  }

  const active = expedition?.status === "active" ? expedition : null;
  const stage = active ? activeStage(active) : null;
  const past = history.filter((h) => h.id !== expedition?.id);

  return (
    <div>
      {expedition && expedition.status !== "abandoned" ? (
        <PageHeader
          eyebrow={expedition.status === "summited" ? "Summited" : "Expedition"}
          title={expedition.mountain.name}
          description={`${stageLabel(expedition)} · ${expedition.mountain.route_name}`}
          action={
            active && (
              <button onClick={() => void abandon()} className="btn-ghost">
                Abandon
              </button>
            )
          }
        />
      ) : (
        <PageHeader
          eyebrow="Expedition"
          title="Choose your mountain"
          description="Pick a real peak. Every training block you complete carries you to the next camp, all the way to the summit."
        />
      )}

      {error && <p className="mt-3 text-sm text-red-600">{error}</p>}

      {(!expedition || expedition.status === "abandoned") && (
        <div className="mt-5">
          <EmptyState
            icon="mountain"
            title={expedition ? `${expedition.mountain.name} is in your history` : "No expedition yet"}
            hint="Choose a mountain and answer a few questions — your first block is built from what you want to improve."
            action={
              <Link href="/welcome" className="btn-primary">
                Choose a mountain
              </Link>
            }
          />
        </div>
      )}

      {expedition && expedition.status !== "abandoned" && (
        <>
          <div className="mt-5">
            <MountainSceneLoader
              mountain={expedition.mountain}
              expedition={expedition}
              labelMode="all"
            />
          </div>

          <div className="mt-5 grid grid-cols-1 gap-4 lg:grid-cols-5">
            {/* The actionable part first on phones; the timeline leads on desktop. */}
            <div className="order-first space-y-4 lg:order-none lg:col-span-3">
              {expedition.status === "summited" && <SummitBanner expedition={expedition} />}
              {active && stage && stage.plan && (
                <StageBlock
                  expedition={active}
                  stage={stage}
                  plan={stage.plan}
                  onChanged={refresh}
                  onError={setError}
                />
              )}
              {active && stage && !stage.plan && (
                <NextBlockPicker
                  title={`You reached ${stage.from_point.name}`}
                  description={`Block ${stage.index + 1} of ${active.mountain.stages} takes you to ${stage.to_point.name} (${stage.to_point.elevation_m.toLocaleString()} m). Choose its shape to set off.`}
                  submitLabel="Start the next block"
                  defaults={previousShape(active)}
                  busy={busy}
                  onSubmit={(values) => void startNext(values)}
                />
              )}
            </div>

            <div className="space-y-4 lg:col-span-2">
              <section className="card p-5">
                <div className="flex items-baseline justify-between gap-2">
                  <h2 className="font-semibold text-ink">Camps</h2>
                  <span className="text-xs text-steel-400">
                    {expedition.progress.stages_complete}/{expedition.progress.stages_total} reached
                  </span>
                </div>
                <ProgressBar value={expedition.progress.overall} className="mt-3" />
                <div className="mt-5">
                  <CampTimeline expedition={expedition} />
                </div>
              </section>

              <section className="card p-5">
                <h2 className="font-semibold text-ink">Elevation profile</h2>
                <p className="mt-0.5 text-xs text-steel-400">
                  The route by distance and height, with you on it.
                </p>
                <div className="mt-3">
                  <MountainFallback
                    mountain={expedition.mountain}
                    expedition={expedition}
                    className="h-44 w-full"
                  />
                </div>
              </section>
            </div>
          </div>
        </>
      )}

      {past.length > 0 && (
        <section className="mt-8">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-steel-400">
            Past expeditions
          </h2>
          <div className="mt-3 space-y-2">
            {past.map((item) => (
              <div
                key={item.id}
                className="card flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3"
              >
                <p className="font-semibold text-ink">{item.mountain_name}</p>
                <span className={`badge ${STATUS_STYLES[item.status]}`}>{item.status}</span>
                <span className="text-xs text-steel-500">
                  {item.stages_complete}/{item.stages_total} camps
                </span>
                <span className="ml-auto text-xs tabular-nums text-steel-400">
                  {formatTimestamp(item.started_at)}
                  {item.completed_at && ` → ${formatTimestamp(item.completed_at)}`}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

/** The last block's shape is the natural default for the next one. */
function previousShape(expedition: Expedition): StageStart {
  const previous = [...expedition.stages].reverse().find((s) => s.plan)?.plan;
  return previous
    ? { weeks: Math.min(5, Math.max(3, previous.weeks)), days_per_week: previous.days_per_week }
    : { weeks: 4, days_per_week: 3 };
}
