import { formatDate, formatTimestamp } from "@/lib/format";
import { campStatus, STAGE_STYLES } from "@/lib/mountains";
import type { Expedition } from "@/lib/types";

/**
 * The route as a vertical list: where you set off, each camp, the summit.
 * The connector between a reached camp and the next one fills with the
 * current block's progress, so the list tells the same story as the climber
 * on the mountain.
 */
export default function CampTimeline({ expedition }: { expedition: Expedition }) {
  const points = expedition.mountain.route_points;

  return (
    <ol className="relative">
      {points.map((point, index) => {
        const status = campStatus(expedition, index);
        const style = STAGE_STYLES[status];
        // The stage that arrives here, and the one that leaves from here.
        const arriving = index > 0 ? expedition.stages[index - 1] : null;
        const leaving = expedition.stages[index] ?? null;
        const last = index === points.length - 1;
        const fill =
          leaving?.status === "complete"
            ? 1
            : leaving?.status === "active"
              ? leaving.plan?.progress.fraction ?? 0
              : 0;

        let detail: string;
        if (status === "start") {
          detail = `Set off ${formatTimestamp(expedition.started_at)}`;
        } else if (status === "complete") {
          detail = arriving?.reached_on
            ? `Reached ${formatDate(arriving.reached_on)}`
            : "Reached";
        } else if (status === "active") {
          const logged = arriving?.plan?.progress;
          detail = logged
            ? `Climbing here — ${logged.logged}/${logged.total} sessions logged`
            : "Climbing here — start the block to set off";
        } else {
          detail = `Stage ${index} of ${expedition.mountain.stages}`;
        }

        return (
          <li key={`${point.name}-${index}`} className="relative flex gap-3 pb-6 last:pb-0">
            {!last && (
              <span
                aria-hidden
                className="absolute left-[7px] top-5 h-[calc(100%-0.5rem)] w-0.5 overflow-hidden rounded-full bg-steel-200"
              >
                <span
                  className="block w-full rounded-full bg-lake-500 transition-[height] duration-700 ease-out"
                  style={{ height: `${Math.round(fill * 100)}%` }}
                />
              </span>
            )}
            <span className={`relative mt-1 h-4 w-4 shrink-0 rounded-full ${style.dot}`} />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                <p className={`text-sm font-semibold ${style.text}`}>
                  {point.name}
                  {point.kind === "summit" && status === "complete" && " · summited"}
                </p>
                <p className="text-xs tabular-nums text-steel-400">
                  {point.elevation_m.toLocaleString()} m
                </p>
              </div>
              <p className="mt-0.5 text-xs text-steel-500">{detail}</p>
            </div>
          </li>
        );
      })}
    </ol>
  );
}
