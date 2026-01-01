// Site-wide bottom tab bar (Phase 6 polish, docs/DESIGN.md §13). Server
// Component — no client JS needed, just plain links. Deliberately omitted
// from src/app/login/page.tsx (no nav on the login screen, since there's
// nothing to navigate to before auth).
//
// Rebuilt from a top nav bar into a FIXED BOTTOM TAB BAR per the PWA design
// system: a bottom tab bar reads as far more "native app" than a top nav on
// a phone-first PWA. Rendered fresh per request (Server Component), so the
// active tab is passed in explicitly rather than detected from a client
// router.
//
// Budget added as its own top-level destination (docs/DESIGN.md §13) when
// the dashboard was split in two: Dashboard is read-only "where things
// stand right now," Budget (src/app/budget/page.tsx) is where planned
// amounts/income get set and the month gets confirmed/rolled forward —
// matching docs/DESIGN.md §4's original "Budget Builder" screen, which had
// drifted into being merged with Dashboard during Phase 5/6.
//
// Logout moved to the Settings page (docs/DESIGN.md §13) — no logout form
// here anymore.
import { ArrowLeftRight, Home, PiggyBank, Receipt, Settings as SettingsIcon, Target, Wallet } from "lucide-react";
import Link from "next/link";

// "review" has no tab of its own: it is reached from the Transactions screen ("to review" card) and
// the dashboard, which keeps the bar at seven. The Review page highlights the Activity tab.
type NavKey =
  | "dashboard"
  | "money"
  | "budget"
  | "funds"
  | "transactions"
  | "receipts"
  | "review"
  | "settings";

const NAV_LINKS: ReadonlyArray<{ key: NavKey; href: string; label: string; Icon: typeof Home; alsoActiveFor?: NavKey[] }> = [
  { key: "dashboard", href: "/", label: "Dashboard", Icon: Home },
  { key: "money", href: "/wealth", label: "Money", Icon: Wallet },
  { key: "budget", href: "/budget", label: "Budget", Icon: PiggyBank },
  { key: "funds", href: "/funds", label: "Funds", Icon: Target },
  { key: "transactions", href: "/transactions", label: "Activity", Icon: ArrowLeftRight, alsoActiveFor: ["review"] },
  { key: "receipts", href: "/receipts", label: "Receipts", Icon: Receipt },
  { key: "settings", href: "/settings", label: "Settings", Icon: SettingsIcon },
];

export function AppNav({ active }: { active: NavKey }) {
  return (
    <nav
      className="fixed inset-x-0 bottom-0 z-20 flex items-stretch justify-around border-t-2 border-line bg-card shadow-nav"
      style={{ paddingBottom: "max(0.5rem, env(safe-area-inset-bottom))" }}
    >
      {NAV_LINKS.map(({ key, href, label, Icon, alsoActiveFor }) => {
        const isActive = key === active || (alsoActiveFor?.includes(active) ?? false);
        return (
          <Link
            key={key}
            href={href}
            aria-current={isActive ? "page" : undefined}
            className={`flex min-h-11 flex-1 flex-col items-center justify-center gap-0.5 py-1.5 ${
              isActive ? "text-accent" : "text-ink-soft"
            }`}
          >
            {/*
              Accessibility (§13 Phase 6): the active tab must not be
              distinguishable by hue alone (WCAG 1.4.1) — a low-vision or
              colorblind user gets a background pill (a luminance/shape
              change, not just a color shift) plus a bolder icon stroke and
              label weight on top of the accent color.
            */}
            <span
              className={`flex items-center justify-center rounded-2xl border-2 px-2.5 py-1 transition-all duration-150 active:scale-90 motion-reduce:transition-none ${
                isActive ? "border-accent bg-accent-soft" : "border-transparent"
              }`}
            >
              <Icon size={22} strokeWidth={isActive ? 2.75 : 2} />
            </span>
            <span className={`text-xs ${isActive ? "font-extrabold" : "font-bold"}`}>{label}</span>
          </Link>
        );
      })}
    </nav>
  );
}
