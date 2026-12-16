/** Grade ranges are stored as "V4-V6" / "5.10d-5.11b". Neither scale uses a
 * hyphen inside a grade, so splitting on the first one is unambiguous. */
export function splitRange(range: string | null, scale: string[]): [string, string] {
  if (!range) return ["", ""];
  const [lo, hi = lo] = range.split("-").map((g) => g.trim());
  return scale.includes(lo) && scale.includes(hi) ? [lo, hi] : ["", ""];
}

export function joinRange(lo: string, hi: string): string | null {
  if (!lo && !hi) return null;
  if (!lo || !hi || lo === hi) return lo || hi;
  return `${lo}-${hi}`;
}

/** Two linked selects for a floor and ceiling on one grade scale. */
export default function GradeRange({
  label,
  scale,
  value,
  onChange,
}: {
  label: string;
  scale: string[];
  value: [string, string];
  onChange: (v: [string, string]) => void;
}) {
  const [lo, hi] = value;
  return (
    <div>
      <p className="label">{label}</p>
      <div className="flex items-center gap-2">
        <select
          aria-label={`${label} — from`}
          value={lo}
          onChange={(e) => {
            const next = e.target.value;
            // Keep the range ordered: raising the floor past the ceiling drags it along.
            const bumped = hi && next && scale.indexOf(next) > scale.indexOf(hi) ? next : hi;
            onChange([next, bumped]);
          }}
          className="field"
        >
          <option value="">—</option>
          {scale.map((g) => (
            <option key={g}>{g}</option>
          ))}
        </select>
        <span className="mt-1 text-sm text-steel-400">to</span>
        <select
          aria-label={`${label} — to`}
          value={hi}
          onChange={(e) => onChange([lo, e.target.value])}
          className="field"
        >
          <option value="">—</option>
          {scale
            .filter((g) => !lo || scale.indexOf(g) >= scale.indexOf(lo))
            .map((g) => (
              <option key={g}>{g}</option>
            ))}
        </select>
      </div>
    </div>
  );
}
