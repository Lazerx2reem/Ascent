import Link from "next/link";
import Logo from "@/components/Logo";
import { formatTimestamp } from "@/lib/format";
import type { Expedition } from "@/lib/types";

/**
 * Shown on the expedition page once the last block is logged. An inline card
 * rather than a fixed overlay: the app shell's <main> keeps a transform after
 * its entrance animation, which would pin a fixed overlay to the column.
 */
export default function SummitBanner({ expedition }: { expedition: Expedition }) {
  const sessions = expedition.stages.reduce(
    (sum, stage) => sum + (stage.plan?.progress.logged ?? 0),
    0
  );
  const weeks = expedition.stages.reduce((sum, stage) => sum + (stage.plan?.weeks ?? 0), 0);

  return (
    <section className="card relative overflow-hidden bg-gradient-to-br from-lake-50 via-white to-sage-50 p-6">
      <span className="pointer-events-none absolute -left-12 -top-12 h-48 w-48 rounded-full bg-lake-200/40 blur-3xl" />
      <span className="pointer-events-none absolute -bottom-12 -right-12 h-48 w-48 rounded-full bg-sage-200/50 blur-3xl" />
      <div className="relative">
        <div className="flex items-center gap-3">
          <Logo className="h-9 w-9" />
          <p className="text-[11px] font-bold uppercase tracking-[0.15em] text-lake-600">
            Summited
          </p>
        </div>
        <h2 className="mt-3 text-2xl font-bold leading-tight text-ink">
          {expedition.mountain.name}, {expedition.mountain.summit_elevation_m.toLocaleString()} m
        </h2>
        <p className="mt-2 max-w-xl text-sm leading-relaxed text-steel-600">
          Every planned session of every block, logged. You set off{" "}
          {formatTimestamp(expedition.started_at)}
          {expedition.completed_at && ` and topped out ${formatTimestamp(expedition.completed_at)}`}
          : {expedition.mountain.stages} stages, {weeks} weeks of training, {sessions} sessions.
        </p>
        <div className="mt-5 flex flex-wrap gap-2">
          <Link href="/welcome" className="btn-primary">
            Choose your next mountain
          </Link>
          <Link href="/training" className="btn-secondary">
            Review the blocks
          </Link>
        </div>
      </div>
    </section>
  );
}
