/**
 * "Edit fund" (docs/DESIGN.md §10.x) — name/icon/goal/monthly contribution,
 * all together. The monthly contribution is deliberately NOT editable
 * anywhere else on the fund card — only from within this explicit "editing
 * the fund" moment, so the number can't be nudged by accident while just
 * glancing at the card. Also how a pre-existing icon-less sinking fund
 * (Christmas, Vacation, seeded before this feature existed) gets its first
 * icon+goal.
 *
 * Reached via a small pencil icon button in the fund card's corner, opening
 * a full-screen modal — a pure-CSS :target-activated overlay (no JS needed
 * for open/close), matching NewFundForm.tsx's same pattern. Previously an
 * inline <details> disclosure that pushed the rest of the card's content
 * down when opened; this reads as a deliberate, separate action instead.
 */
import { Pencil, X } from "lucide-react";
import { DollarInput } from "../DollarInput";
import { updateFundAction } from "./actions";
import { IconPicker } from "./IconPicker";
import type { FundIconKey } from "@/server/budget/fundIcons";

export function EditFundForm({
  budgetLineId,
  name,
  icon,
  hasImage,
  targetCents,
  plannedCents,
}: {
  budgetLineId: string;
  name: string;
  icon: FundIconKey | null;
  /** Whether a custom photo is currently set — drives the "Remove photo" option. */
  hasImage: boolean;
  targetCents: number | null;
  plannedCents: number;
}) {
  const modalId = `edit-fund-${budgetLineId}`;

  return (
    <>
      <a
        href={`#${modalId}`}
        aria-label={`Edit ${name}`}
        className="btn-icon absolute right-3 top-3"
      >
        <Pencil size={14} strokeWidth={2} />
      </a>

      <div
        id={modalId}
        className="fixed inset-0 z-40 hidden items-center justify-center bg-overlay p-4 transition-opacity duration-150 starting:opacity-0 [&:target]:flex"
      >
        <div className="max-h-[90vh] w-full max-w-sm overflow-y-auto rounded-3xl border-2 border-line bg-card p-5 shadow-lg transition-all duration-200 ease-springy starting:scale-95 starting:opacity-0">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="font-display text-lg font-extrabold text-ink">Edit {name}</h2>
            <a
              href="#"
              aria-label="Close"
              className="btn-icon"
            >
              <X size={18} strokeWidth={2} />
            </a>
          </div>

          <form action={updateFundAction} noValidate className="flex flex-col gap-4">
            <input type="hidden" name="budgetLineId" value={budgetLineId} />

            <label className="flex flex-col gap-1 text-sm text-ink-soft">
              Name
              <input
                type="text"
                name="name"
                defaultValue={name}
                required
                className="input"
              />
            </label>

            <div className="flex flex-col gap-1.5">
              <span className="text-sm text-ink-soft">Icon</span>
              <IconPicker defaultValue={icon ?? undefined} />
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="flex flex-col gap-1 text-sm text-ink-soft">
                Photo
                <input
                  type="file"
                  name="image"
                  accept="image/jpeg,image/png,image/webp,image/gif"
                  className="input file:mr-3 file:rounded-full file:border-0 file:bg-accent-soft file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-accent"
                />
              </label>
              {hasImage && (
                <label className="flex items-center gap-2 text-xs text-ink-soft">
                  <input
                    type="checkbox"
                    name="removeImage"
                    className="h-4 w-4 rounded border-2 border-line accent-accent"
                  />
                  Remove photo and use the icon instead
                </label>
              )}
            </div>

            <label className="flex flex-col gap-1 text-sm text-ink-soft">
              Goal amount
              <span className="flex items-center gap-1">
                $
                <DollarInput
                  name="targetDollars"
                  defaultValue={targetCents !== null ? (targetCents / 100).toFixed(2) : ""}
                  required
                  min="0"
                  className="min-h-11 w-28 input"
                />
              </span>
            </label>

            <label className="flex flex-col gap-1 text-sm text-ink-soft">
              Monthly contribution
              <span className="flex items-center gap-1">
                $
                <DollarInput
                  name="monthlyContributionDollars"
                  defaultValue={(plannedCents / 100).toFixed(2)}
                  min="0"
                  className="min-h-11 w-28 input"
                />
              </span>
            </label>

            <button
              type="submit"
              className="btn btn-primary self-start"
            >
              Save changes
            </button>
          </form>
        </div>
      </div>
    </>
  );
}
