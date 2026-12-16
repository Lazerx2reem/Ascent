"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import Icon from "@/components/Icon";
import { Skeleton } from "@/components/Skeleton";
import { api } from "@/lib/api";
import { activeStage, stageLabel } from "@/lib/mountains";
import type { Expedition } from "@/lib/types";
import MountainSceneLoader from "./MountainSceneLoader";

/**
 * The dashboard's expedition card. Fetches on its own so a failure here stays
 * in this card (with a retry) instead of taking the stats down with it — and
 * never reads as "no expedition yet".
 */
export default function ExpeditionHero() {
  const [expedition, setExpedition] = useState<Expedition | null | undefined>(undefined);
  const [failed, setFailed] = useState(false);

  const load = useCallback(() => {
    setFailed(false);
    api
      .currentExpedition()
      .then(setExpedition)
      .catch(() => setFailed(true));
  }, []);

  useEffect(load, [load]);

  if (failed) {
    return (
      <section className="card flex flex-wrap items-center justify-between gap-3 p-5">
        <p className="text-sm text-steel-600">Could not load your expedition.</p>
        <button onClick={load} className="btn-secondary">
          Try again
        </button>
      </section>
    );
  }
  if (expedition === undefined) return <Skeleton className="h-44 w-full rounded-2xl" />;
  if (!expedition || expedition.status === "abandoned") return <ChooseMountain />;
  if (expedition.status === "summited") return <Summited expedition={expedition} />;

  const stage = activeStage(expedition);
  const plan = stage?.plan ?? null;
  const next = plan?.progress.next_slot ?? null;

  return (
    <section className="card overflow-hidden">
      <div className="grid grid-cols-1 lg:grid-cols-5">
        <div className="p-3 lg:col-span-3">
          <MountainSceneLoader
            mountain={expedition.mountain}
            expedition={expedition}
            className="h-52 sm:h-60 lg:h-64"
            labelMode="minimal"
            interactive={false}
          />
        </div>
        <div className="flex flex-col gap-4 p-5 pt-2 lg:col-span-2 lg:pt-5">
          <div>
            <p className="text-[11px] font-bold uppercase tracking-[0.15em] text-lake-600">
              Expedition
            </p>
            <h2 className="mt-1 text-xl font-bold leading-tight text-ink">
              {expedition.mountain.name}
            </h2>
            <p className="mt-1 text-sm text-steel-500">{stageLabel(expedition)}</p>
          </div>

          <ProgressBar value={expedition.progress.overall} />

          <p className="text-sm text-steel-600">
            {plan && next && (
              <>
                Next up:{" "}
                <span className="font-semibold text-ink">
                  Week {next.week} · Day {next.day} — {next.title}
                </span>
              </>
            )}
            {plan && !next && "Block complete — the next camp is yours."}
            {!plan && stage && (
              <>
                You reached <span className="font-semibold text-ink">{stage.from_point.name}</span>.
                Start the next block when you&apos;re ready.
              </>
            )}
          </p>

          <div className="mt-auto flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs tabular-nums text-steel-400">
              {plan && `${plan.progress.logged}/${plan.progress.total} sessions this block · `}
              {expedition.position.elevation_m.toLocaleString()} m
            </p>
            <Link href="/expedition" className="btn-primary">
              Open expedition
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}

/** Whole-expedition progress: camps reached plus the fraction of the current block. */
export function ProgressBar({ value, className = "" }: { value: number; className?: string }) {
  const pct = Math.round(Math.max(0, Math.min(1, value)) * 100);
  return (
    <div className={className}>
      <div
        role="progressbar"
        aria-valuenow={pct}
        aria-valuemin={0}
        aria-valuemax={100}
        className="h-2 overflow-hidden rounded-full bg-steel-50 ring-1 ring-inset ring-steel-100"
      >
        <div
          className="h-full origin-left animate-grow-x rounded-full bg-gradient-to-r from-lake-600 to-lake-500"
          style={{ width: `${pct}%` }}
        />
      </div>
      <p className="mt-1 text-[11px] font-medium text-steel-500">{pct}% of the way to the summit</p>
    </div>
  );
}

function ChooseMountain() {
  return (
    <section className="card relative overflow-hidden p-5 sm:p-6">
      <span className="pointer-events-none absolute -right-10 -top-10 h-40 w-40 rounded-full bg-gradient-to-br from-lake-100/70 to-sage-100/60 blur-2xl" />
      <div className="relative flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-start gap-4">
          <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-lake-100 to-sage-100 text-lake-600 ring-1 ring-inset ring-white/60">
            <Icon name="mountain" className="h-6 w-6" />
          </span>
          <div>
            <p className="text-[11px] font-bold uppercase tracking-[0.15em] text-lake-600">
              Expedition
            </p>
            <h2 className="mt-1 text-xl font-bold text-ink">Choose your mountain</h2>
            <p className="mt-1 max-w-md text-sm leading-relaxed text-steel-500">
              Pick a real peak and every training block you finish carries you to the next
              camp — all the way to the summit.
            </p>
          </div>
        </div>
        <Link href="/welcome" className="btn-primary">
          Choose a mountain
        </Link>
      </div>
    </section>
  );
}

function Summited({ expedition }: { expedition: Expedition }) {
  return (
    <section className="card overflow-hidden bg-gradient-to-br from-lake-50 to-sage-50 p-5 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="text-[11px] font-bold uppercase tracking-[0.15em] text-lake-600">
            Summited
          </p>
          <h2 className="mt-1 text-xl font-bold text-ink">
            You topped out on {expedition.mountain.name}
          </h2>
          <p className="mt-1 text-sm text-steel-600">
            {expedition.mountain.summit_elevation_m.toLocaleString()} m, every block logged.
            Where next?
          </p>
        </div>
        <div className="flex gap-2">
          <Link href="/expedition" className="btn-secondary">
            See the climb
          </Link>
          <Link href="/welcome" className="btn-primary">
            Choose your next mountain
          </Link>
        </div>
      </div>
    </section>
  );
}
