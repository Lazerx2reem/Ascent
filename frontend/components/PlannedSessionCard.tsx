import type { ReactNode } from "react";
import { formatDate } from "@/lib/format";
import { SESSION_TYPE_STYLES } from "@/lib/training";
import type { LoggedSlot, PlannedSession } from "@/lib/types";

/**
 * One slot of a training block. Shared by the training page and the
 * expedition stage view, so a logged slot reads the same everywhere. The
 * inline "log it" form goes in `children`, under the card body.
 */
export default function PlannedSessionCard({
  session,
  logged,
  onLog,
  logLabel = "Log this session",
  busy = false,
  highlight = false,
  children,
}: {
  session: PlannedSession;
  logged?: LoggedSlot | null;
  onLog?: () => void;
  logLabel?: string;
  busy?: boolean;
  /** Marks the next slot to do. */
  highlight?: boolean;
  children?: ReactNode;
}) {
  return (
    <div
      className={`rounded-xl border p-3 ${
        logged ? "border-sage-200 bg-sage-50/40" : "border-steel-200"
      } ${highlight ? "ring-1 ring-lake-300 shadow-glow" : ""}`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-semibold text-ink">
          Day {session.day} · {session.title}
        </span>
        <span className={`badge ${SESSION_TYPE_STYLES[session.session_type]}`}>
          {session.session_type}
        </span>
        {logged && (
          <span className="badge bg-sage-200 text-sage-800">
            Logged · {formatDate(logged.session_date)}
          </span>
        )}
      </div>
      <ul className="mt-2 space-y-1">
        {session.blocks.map((block, i) => (
          <li key={`${i}-${block.exercise}`} className="text-sm text-steel-600">
            <span className="font-medium text-steel-700">{block.sets}×</span>{" "}
            {block.exercise} — {block.detail}
          </li>
        ))}
      </ul>
      {session.notes && <p className="mt-2 text-xs text-steel-500">{session.notes}</p>}
      {!logged && onLog && (
        <div className="mt-3">
          <button type="button" onClick={onLog} disabled={busy} className="btn-secondary">
            {logLabel}
          </button>
        </div>
      )}
      {children && <div className="mt-3">{children}</div>}
    </div>
  );
}
