/**
 * Pacing-aware budget-line status (docs/DESIGN.md Phase 6 polish). Research
 * into how well-regarded budgeting apps (Copilot Money in particular) color
 * a category's progress found that a flat "spent > planned" binary trains
 * users to feel judged the moment they're a cent over, and that a
 * pacing-aware scale — "are you spending faster than the days elapsed would
 * justify" — reads as informative rather than punitive. This computes that
 * 3-tier status (matching the "Playful Partner" visual system in
 * globals.css: good/caution/over, never a flat red/green):
 *
 *   "good"    — spentCents is at or under the ideal pace for today's date
 *   "caution" — ahead of pace, but the line's total planned amount isn't
 *               exceeded yet
 *   "over"    — the line's total planned amount is exceeded
 *
 * Pure function: the caller supplies today's day-of-month and the month's
 * length (src/server/import/dateUtils.ts's currentDateInChicago/
 * lastDayOfMonth) rather than this module reading the clock itself.
 */
export type LineStatus = "good" | "caution" | "over";

export interface LineStatusInput {
  spentCents: number;
  plannedCents: number;
  /** 1-31, the current day of the displayed month (America/Chicago). */
  dayOfMonth: number;
  /** 28-31, the total number of days in the displayed month. */
  daysInMonth: number;
}

export function getLineStatus({
  spentCents,
  plannedCents,
  dayOfMonth,
  daysInMonth,
}: LineStatusInput): LineStatus {
  if (plannedCents <= 0) {
    return spentCents > 0 ? "over" : "good";
  }
  if (spentCents > plannedCents) {
    return "over";
  }

  const pace = Math.min(1, Math.max(0, dayOfMonth / daysInMonth));
  const idealSpentCents = plannedCents * pace;
  return spentCents > idealSpentCents ? "caution" : "good";
}
