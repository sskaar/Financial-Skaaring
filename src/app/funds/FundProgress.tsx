/**
 * A Fund's goal progress (docs/DESIGN.md §10.x) — replaces the old
 * "fill up the icon" visual (see FundIcon.tsx's header for why).
 *
 * Shows the number and the bar together, because either alone is weak: the
 * bar gives an instant sense of how close the goal is, the percentage makes
 * it exact. A fund with no target has nothing to be a percentage OF, so this
 * renders nothing at all rather than a permanently-empty bar.
 */
export function FundProgress({
  percent,
  atGoal,
}: {
  /** 0-100, already clamped by the caller. */
  percent: number;
  /** Balance has reached/passed the target — the bar completes in the "good" color. */
  atGoal: boolean;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between text-xs font-semibold">
        <span className={atGoal ? "text-good" : "text-ink-soft"}>
          {atGoal ? "Goal reached" : "Progress"}
        </span>
        <span className={`tabular-nums ${atGoal ? "text-good" : "text-ink-soft"}`}>{percent}%</span>
      </div>
      <div
        className="track"
        role="progressbar"
        aria-valuenow={percent}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label="Progress toward goal"
      >
        <div
          className={atGoal ? "bg-good" : "bg-accent"}
          // Width is genuinely dynamic (a percentage of the goal), so it has
          // to be an inline style — Tailwind can only emit classes it can see
          // as literals at build time.
          style={{ width: `${percent}%` }}
        />
      </div>
    </div>
  );
}
