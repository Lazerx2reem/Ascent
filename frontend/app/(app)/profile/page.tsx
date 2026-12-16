"use client";

import Link from "next/link";
import { FormEvent, useEffect, useState } from "react";
import FocusPicker from "@/components/FocusPicker";
import GradeRange, { joinRange, splitRange } from "@/components/GradeRange";
import PageHeader from "@/components/PageHeader";
import { SkeletonText } from "@/components/Skeleton";
import { api, ApiError } from "@/lib/api";
import { V_SCALE, YDS } from "@/lib/grades";
import { CLIMBING_STYLES } from "@/lib/profile";
import type { Expedition, UserProfile } from "@/lib/types";

export default function ProfilePage() {
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  // Fetched separately from the profile: a failure here hides the card and
  // nothing else, since the form doesn't depend on it.
  const [expedition, setExpedition] = useState<Expedition | null>(null);
  const [expeditionState, setExpeditionState] = useState<"loading" | "ready" | "failed">(
    "loading"
  );

  const [displayName, setDisplayName] = useState("");
  const [style, setStyle] = useState("");
  const [homeGym, setHomeGym] = useState("");
  const [boulderRange, setBoulderRange] = useState<[string, string]>(["", ""]);
  const [routeRange, setRouteRange] = useState<[string, string]>(["", ""]);
  const [goals, setGoals] = useState("");
  const [trainingFocus, setTrainingFocus] = useState<string[]>([]);

  function load(p: UserProfile) {
    setProfile(p);
    setDisplayName(p.display_name);
    setStyle(p.climbing_style ?? "");
    setHomeGym(p.home_gym ?? "");
    setBoulderRange(splitRange(p.grade_range_boulder, V_SCALE));
    setRouteRange(splitRange(p.grade_range_route, YDS));
    setGoals(p.goals ?? "");
    setTrainingFocus(p.training_focus ?? []);
  }

  useEffect(() => {
    api
      .me()
      .then(load)
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load your profile"));
  }, []);

  useEffect(() => {
    api
      .currentExpedition()
      .then((current) => {
        setExpedition(current);
        setExpeditionState("ready");
      })
      .catch(() => setExpeditionState("failed"));
  }, []);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      load(
        await api.updateProfile({
          display_name: displayName.trim(),
          climbing_style: style || null,
          home_gym: homeGym.trim() || null,
          grade_range_boulder: joinRange(...boulderRange),
          grade_range_route: joinRange(...routeRange),
          goals: goals.trim() || null,
          training_focus: trainingFocus.length > 0 ? trainingFocus : null,
        })
      );
      setSaved(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save your profile");
    } finally {
      setBusy(false);
    }
  }

  const activeExpedition = expedition?.status === "active" ? expedition : null;

  return (
    <div>
      <PageHeader
        eyebrow="Your account"
        title="Profile"
        description="The coach reads this before every answer, so the more it knows about how and where you climb, the more specific its advice gets."
      />

      {error && <p className="mt-3 text-sm text-red-600">{error}</p>}

      {expeditionState === "loading" && (
        <div className="card mt-4 p-5">
          <SkeletonText lines={2} />
        </div>
      )}
      {expeditionState === "ready" && (
        <section className="card mt-4 flex flex-wrap items-center justify-between gap-3 p-5">
          <div className="min-w-0">
            <h2 className="font-semibold text-ink">Expedition</h2>
            <p className="mt-1 text-sm text-steel-600">
              {activeExpedition
                ? `${activeExpedition.mountain.name} · Stage ${
                    (activeExpedition.current_stage_index ?? 0) + 1
                  } of ${activeExpedition.mountain.stages}`
                : "No expedition under way"}
            </p>
          </div>
          {activeExpedition ? (
            <Link href="/expedition" className="btn-secondary">
              Open expedition
            </Link>
          ) : (
            <Link href="/welcome" className="btn-primary">
              Choose a mountain
            </Link>
          )}
        </section>
      )}

      {!profile ? (
        <div className="card mt-4 p-5">
          <SkeletonText lines={6} />
        </div>
      ) : (
        <form onSubmit={onSubmit} className="card mt-4 grid grid-cols-1 gap-4 p-5 sm:grid-cols-2">
          <label className="block">
            <span className="label">Name</span>
            <input
              required
              maxLength={100}
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              className="field"
            />
          </label>
          <label className="block">
            <span className="label">Email</span>
            <input value={profile.email} disabled className="field bg-steel-50 text-steel-500" />
          </label>
          <label className="block">
            <span className="label">Primary discipline</span>
            <select value={style} onChange={(e) => setStyle(e.target.value)} className="field">
              <option value="">—</option>
              {CLIMBING_STYLES.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="label">Home gym</span>
            <input
              value={homeGym}
              onChange={(e) => setHomeGym(e.target.value)}
              placeholder="where you climb most"
              className="field"
            />
          </label>
          <GradeRange
            label="Boulder grade range"
            scale={V_SCALE}
            value={boulderRange}
            onChange={setBoulderRange}
          />
          <GradeRange
            label="Route grade range"
            scale={YDS}
            value={routeRange}
            onChange={setRouteRange}
          />
          <div className="sm:col-span-2">
            <p className="label">Training focus</p>
            <p className="mb-2 text-xs text-steel-500">
              Up to three things your training blocks should work on.
            </p>
            <FocusPicker value={trainingFocus} onChange={setTrainingFocus} />
          </div>
          <label className="block sm:col-span-2">
            <span className="label">Goals</span>
            <textarea
              value={goals}
              onChange={(e) => setGoals(e.target.value)}
              rows={3}
              placeholder="e.g. Send V7 outdoors by end of season; build finger strength."
              className="field"
            />
          </label>
          <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
            <button type="submit" disabled={busy} className="btn-primary">
              {busy ? "Saving…" : "Save profile"}
            </button>
            {saved && <span className="text-sm text-sage-700">Saved.</span>}
          </div>
        </form>
      )}
    </div>
  );
}
