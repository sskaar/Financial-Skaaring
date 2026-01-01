/**
 * A Fund's avatar (docs/DESIGN.md §10.x): the household's own uploaded photo
 * when there is one, otherwise the chosen lucide icon.
 *
 * Previously this rendered the icon twice and clipped the top copy with
 * `clip-path: inset()` so the shape "filled up" as the balance grew. That was
 * replaced by an explicit progress bar on the fund card (FundProgress) —
 * a partially-filled icon reads as decoration, not data: it has no scale, no
 * numbers, and its apparent fill depends on the icon's own silhouette, so
 * 50% of a piggy bank and 50% of a plane look nothing alike. Progress is now
 * shown once, precisely, and this component is purely identity.
 */
import { FUND_ICON_COMPONENTS } from "./iconMap";
import type { FundIconKey } from "@/server/budget/fundIcons";

export function FundIcon({
  icon,
  imageSrc,
  name,
  size = 44,
}: {
  icon: FundIconKey;
  /** Route URL for a custom photo, or null to render the icon instead. */
  imageSrc?: string | null;
  /** Used for the photo's alt text; ignored for the icon (which is decorative). */
  name?: string;
  size?: number;
}) {
  if (imageSrc) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- served through a
      // private, auth-gated route, not a static/optimizable public asset
      <img
        src={imageSrc}
        alt={name ? `${name} fund` : "Fund image"}
        width={size}
        height={size}
        className="shrink-0 rounded-2xl border-2 border-line object-cover"
        style={{ width: size, height: size }}
      />
    );
  }

  const Icon = FUND_ICON_COMPONENTS[icon];
  return (
    <span
      className="flex shrink-0 items-center justify-center rounded-2xl border-2 border-line bg-card"
      style={{ width: size, height: size }}
    >
      <Icon size={Math.round(size * 0.55)} strokeWidth={2} />
    </span>
  );
}
