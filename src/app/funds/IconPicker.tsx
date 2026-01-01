/**
 * Shared icon-grid fragment for the create/edit Fund forms (docs/DESIGN.md
 * §10.x). Pure HTML/CSS single-select — native radio inputs visually hidden
 * (`peer sr-only`) behind a styled label, switching appearance via Tailwind's
 * `peer-checked:` variant — no client JS needed, matching this codebase's
 * preference for plain Server Components wherever a native HTML mechanism
 * already does the job (e.g. Review Queue's <details> sections).
 */
import { FUND_ICON_KEYS, type FundIconKey } from "@/server/budget/fundIcons";
import { FUND_ICON_COMPONENTS, FUND_ICON_LABELS } from "./iconMap";

export function IconPicker({ defaultValue }: { defaultValue?: FundIconKey }) {
  return (
    <div className="grid grid-cols-7 gap-2">
      {FUND_ICON_KEYS.map((key) => {
        const Icon = FUND_ICON_COMPONENTS[key];
        const isDefault = defaultValue ? defaultValue === key : key === FUND_ICON_KEYS[0];
        return (
          <label key={key} className="cursor-pointer">
            <input
              type="radio"
              name="icon"
              value={key}
              required
              defaultChecked={isDefault}
              aria-label={FUND_ICON_LABELS[key]}
              className="peer sr-only"
            />
            <span className="flex min-h-11 items-center justify-center rounded-xl border-2 border-line bg-surface p-2 text-ink-soft transition-all duration-100 active:scale-90 motion-reduce:transition-none peer-checked:border-accent peer-checked:bg-accent-soft peer-checked:text-accent peer-focus-visible:ring-2 peer-focus-visible:ring-accent/40">
              <Icon size={20} strokeWidth={2} />
            </span>
          </label>
        );
      })}
    </div>
  );
}
