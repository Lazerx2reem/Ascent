"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import FocusPicker from "@/components/FocusPicker";
import GradeRange, { joinRange, splitRange } from "@/components/GradeRange";
import Icon from "@/components/Icon";
import PageHeader from "@/components/PageHeader";
import { Skeleton } from "@/components/Skeleton";
import MountainPicker from "@/components/expedition/MountainPicker";
import { api, ApiError } from "@/lib/api";
import { V_SCALE, YDS } from "@/lib/grades";
import { estimateWeeks } from "@/lib/mountains";
import { CLIMBING_STYLES } from "@/lib/profile";
import { EXPEDITION_WEEK_OPTIONS, PLAN_DAY_OPTIONS } from "@/lib/training";
import type { Mountain, ProfileUpdate, UserProfile } from "@/lib/types";

const STEPS = ["Mountain", "You", "Set off"] as const;
const STORAGE_KEY = "ascent.welcome";

interface Draft {
  step: number;
  mountain: string | null;
  focus: string[];
  weeks: number;
  days: number;
}

const EMPTY_DRAFT: Draft = { step: 0, mountain: null, focus: [], weeks: 4, days: 3 };

function loadDraft(): Draft {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    return raw ? { ...EMPTY_DRAFT, ...(JSON.parse(raw) as Partial<Draft>) } : EMPTY_DRAFT;
  } catch {
    return EMPTY_DRAFT;
  }
}

/**
 * First-run flow: choose a mountain, say what you want to improve and how
 * often you can train, set off. The answers seed the first block — a new
 * account has no logbook for the weakness detectors to read, so this is how
 * the first plan knows what to be about.
 */
export default function WelcomePage() {
  const router = useRouter();
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [mountains, setMountains] = useState<Mountain[] | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  // The profile is the baseline the answers are saved against: without it
  // "Start" would silently skip saving the chosen focus.
  const [profileState, setProfileState] = useState<"loading" | "ready" | "failed">("loading");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Profile fields, prefilled so a returning climber never has theirs wiped.
  const [displayName, setDisplayName] = useState("");
  const [style, setStyle] = useState("");
  const [boulderRange, setBoulderRange] = useState<[string, string]>(["", ""]);
  const [routeRange, setRouteRange] = useState<[string, string]>(["", ""]);
  // Fields the climber has changed this visit: a late profile load must not
  // overwrite them.
  const touched = useRef(new Set<string>());
  const touch = (field: string) => touched.current.add(field);

  const loadProfile = useCallback(() => {
    setProfileState("loading");
    api
      .me()
      .then((me) => {
        const fresh = (field: string) => !touched.current.has(field);
        setProfile(me);
        if (fresh("name")) setDisplayName(me.display_name);
        if (fresh("style")) setStyle(me.climbing_style ?? "");
        if (fresh("boulder")) setBoulderRange(splitRange(me.grade_range_boulder, V_SCALE));
        if (fresh("route")) setRouteRange(splitRange(me.grade_range_route, YDS));
        setDraft((d) =>
          d.focus.length || !fresh("focus") || !me.training_focus
            ? d
            : { ...d, focus: me.training_focus }
        );
        setProfileState("ready");
      })
      .catch(() => setProfileState("failed"));
  }, []);

  useEffect(() => {
    setDraft(loadDraft());
    api
      .currentExpedition()
      .then((current) => {
        if (current?.status === "active") router.replace("/expedition");
      })
      .catch(() => {});
    api.listMountains().then(setMountains).catch((e) => setError(String(e.message)));
    loadProfile();
  }, [router, loadProfile]);

  function update(patch: Partial<Draft>) {
    if (patch.focus) touch("focus");
    setDraft((d) => {
      const next = { ...d, ...patch };
      try {
        sessionStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      } catch {
        /* a private window can refuse; the flow still works for this visit */
      }
      return next;
    });
  }

  const selected = mountains?.find((m) => m.key === draft.mountain) ?? mountains?.[0] ?? null;
  const returning = Boolean(
    profile && (profile.climbing_style || profile.grade_range_boulder || profile.grade_range_route)
  );

  /** Only what changed: PATCH applies every key it receives, nulls included. */
  function profileChanges(): ProfileUpdate {
    if (!profile) return {};
    const next: ProfileUpdate = {
      display_name: displayName.trim(),
      climbing_style: style || null,
      grade_range_boulder: joinRange(...boulderRange),
      grade_range_route: joinRange(...routeRange),
      training_focus: draft.focus.length ? draft.focus : null,
    };
    const current: ProfileUpdate = {
      display_name: profile.display_name,
      climbing_style: profile.climbing_style,
      grade_range_boulder: profile.grade_range_boulder,
      grade_range_route: profile.grade_range_route,
      training_focus: profile.training_focus,
    };
    const changed: ProfileUpdate = {};
    for (const key of Object.keys(next) as (keyof ProfileUpdate)[]) {
      if (JSON.stringify(next[key]) !== JSON.stringify(current[key])) {
        (changed as Record<string, unknown>)[key] = next[key];
      }
    }
    return changed;
  }

  async function setOff() {
    if (!selected || profileState !== "ready") return;
    setBusy(true);
    setError(null);
    try {
      const changes = profileChanges();
      if (Object.keys(changes).length) await api.updateProfile(changes);
      await api.startExpedition({
        mountain_key: selected.key,
        weeks: draft.weeks,
        days_per_week: draft.days,
      });
      try {
        sessionStorage.removeItem(STORAGE_KEY);
      } catch {
        /* ignore */
      }
      router.push("/expedition");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not start the expedition");
      setBusy(false);
    }
  }

  const step = draft.step;
  const [low, high] = selected ? estimateWeeks(selected.stages) : [0, 0];

  return (
    <div>
      <PageHeader
        eyebrow="Welcome to Ascent"
        title={step === 0 ? "Choose your mountain" : step === 1 ? "About your climbing" : "Set off"}
        description={
          step === 0
            ? "Every training block you finish carries you to the next camp. Picking a mountain is also picking how long the journey is."
            : step === 1
              ? "This shapes your first block. Everything here can be changed later on your profile."
              : "One last look before the first block is built."
        }
        action={
          <Link href="/dashboard" className="btn-ghost">
            Skip for now
          </Link>
        }
      />

      {/* Stepper */}
      <ol className="mt-4 flex items-center gap-2 text-xs font-medium">
        {STEPS.map((label, i) => (
          <li key={label} className="flex items-center gap-2">
            <span
              className={`flex h-6 w-6 items-center justify-center rounded-full ${
                i < step
                  ? "bg-lake-600 text-white"
                  : i === step
                    ? "bg-lake-100 text-lake-800 ring-2 ring-lake-300"
                    : "bg-steel-100 text-steel-400"
              }`}
            >
              {i < step ? <Icon name="check" className="h-3.5 w-3.5" /> : i + 1}
            </span>
            <span className={i === step ? "text-ink" : "text-steel-400"}>{label}</span>
            {i < STEPS.length - 1 && <span className="h-px w-6 bg-steel-200" />}
          </li>
        ))}
      </ol>

      {error && <p className="mt-3 text-sm text-red-600">{error}</p>}
      {profileState === "failed" && (
        <p className="mt-3 text-sm text-red-600">
          Could not load your profile, so your answers can&apos;t be saved yet.{" "}
          <button type="button" onClick={loadProfile} className="font-semibold underline">
            Try again
          </button>
        </p>
      )}

      {/* Step 1 — mountain */}
      {step === 0 && (
        <div className="mt-5">
          {mountains === null ? (
            <Skeleton className="h-80 w-full rounded-2xl" />
          ) : (
            <MountainPicker
              mountains={mountains}
              value={selected?.key ?? null}
              onChange={(key) => update({ mountain: key })}
            />
          )}
          <div className="mt-5 flex justify-end">
            <button
              onClick={() => update({ step: 1, mountain: selected?.key ?? null })}
              disabled={!selected}
              className="btn-primary"
            >
              Continue with {selected?.name ?? "…"}
            </button>
          </div>
        </div>
      )}

      {/* Step 2 — you */}
      {step === 1 && (
        <div className="card mt-5 p-5">
          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <p className="label">What do you want to improve?</p>
              <p className="mb-2 text-xs text-steel-400">Pick up to three. Your first block is built around them.</p>
              <FocusPicker value={draft.focus} onChange={(focus) => update({ focus })} />
            </div>
            <div>
              <p className="label">Sessions a week</p>
              <div className="segment-group mt-1 w-max">
                {PLAN_DAY_OPTIONS.map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => update({ days: d })}
                    className={`segment ${draft.days === d ? "segment-active" : ""}`}
                  >
                    {d}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <p className="label">Block length</p>
              <div className="segment-group mt-1 w-max">
                {EXPEDITION_WEEK_OPTIONS.map((w) => (
                  <button
                    key={w}
                    type="button"
                    onClick={() => update({ weeks: w })}
                    className={`segment ${draft.weeks === w ? "segment-active" : ""}`}
                  >
                    {w} weeks
                  </button>
                ))}
              </div>
            </div>
          </div>

          <details className="mt-5 border-t border-steel-200 pt-4" open={!returning}>
            <summary className="cursor-pointer text-sm font-semibold text-ink">
              About you{returning ? " · already filled in" : ""}
            </summary>
            <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2">
              <label className="block">
                <span className="label">Name</span>
                <input
                  value={displayName}
                  onChange={(e) => {
                    touch("name");
                    setDisplayName(e.target.value);
                  }}
                  maxLength={100}
                  className="field"
                />
              </label>
              <label className="block">
                <span className="label">Primary discipline</span>
                <select
                  value={style}
                  onChange={(e) => {
                    touch("style");
                    setStyle(e.target.value);
                  }}
                  className="field"
                >
                  <option value="">—</option>
                  {CLIMBING_STYLES.map((s) => (
                    <option key={s.value} value={s.value}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </label>
              <GradeRange
                label="Boulder grade range"
                scale={V_SCALE}
                value={boulderRange}
                onChange={(v) => {
                  touch("boulder");
                  setBoulderRange(v);
                }}
              />
              <GradeRange
                label="Route grade range"
                scale={YDS}
                value={routeRange}
                onChange={(v) => {
                  touch("route");
                  setRouteRange(v);
                }}
              />
            </div>
          </details>

          <div className="mt-5 flex justify-between">
            <button onClick={() => update({ step: 0 })} className="btn-secondary">
              Back
            </button>
            <button onClick={() => update({ step: 2 })} className="btn-primary">
              Review
            </button>
          </div>
        </div>
      )}

      {/* Step 3 — review */}
      {step === 2 && selected && (
        <div className="card mt-5 p-5">
          <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <dt className="text-xs font-semibold uppercase tracking-wide text-steel-400">Mountain</dt>
              <dd className="mt-1 font-semibold text-ink">
                {selected.name} · {selected.summit_elevation_m.toLocaleString()} m
              </dd>
              <dd className="text-sm text-steel-500">
                {selected.stages} stages · about {low}–{high} weeks
              </dd>
            </div>
            <div>
              <dt className="text-xs font-semibold uppercase tracking-wide text-steel-400">First block</dt>
              <dd className="mt-1 font-semibold text-ink">
                To {selected.route_points[1].name} ({selected.route_points[1].elevation_m.toLocaleString()} m)
              </dd>
              <dd className="text-sm text-steel-500">
                Requested {draft.weeks} weeks × {draft.days} sessions
              </dd>
            </div>
            <div className="sm:col-span-2">
              <dt className="text-xs font-semibold uppercase tracking-wide text-steel-400">Built around</dt>
              <dd className="mt-1 text-sm text-steel-600">
                {draft.focus.length ? draft.focus.map(humanise).join(", ") : "Base mileage — nothing picked"}
              </dd>
            </div>
          </dl>
          <p className="mt-4 text-xs text-steel-400">
            If your recent logbook shows you&apos;re already carrying a lot of load, the block steps
            down to two sessions a week and says so.
          </p>
          <div className="mt-5 flex justify-between">
            <button onClick={() => update({ step: 1 })} className="btn-secondary">
              Back
            </button>
            <button
              onClick={() => void setOff()}
              disabled={busy || profileState !== "ready"}
              className="btn-primary"
            >
              {busy
                ? "Building your first block…"
                : profileState === "loading"
                  ? "Loading your profile…"
                  : "Start the expedition"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function humanise(key: string): string {
  return key.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
}
