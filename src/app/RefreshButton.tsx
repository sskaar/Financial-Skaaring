"use client";

/**
 * Dashboard refresh control (docs/DESIGN.md §7.6): pulls new transactions from
 * every connected bank and reports how fresh the numbers on screen are.
 *
 * Replaces the BudgetMonth status pill that used to sit here. That pill showed
 * "confirmed"/"draft" — a state the household changes on the Budget page and
 * rarely needs to see, whereas "is this data current?" is the question you
 * actually have when opening the dashboard.
 *
 * Client component for two reasons the server can't cover: the icon has to
 * spin for the duration of an in-flight sync, and the relative timestamp has
 * to keep counting up without a page load.
 */
import { RefreshCw } from "lucide-react";
import { useEffect, useState, useTransition } from "react";
import { refreshAllAccountsAction } from "./actions";

/**
 * "3m ago" / "2h ago" / "5d ago".
 *
 * Freshness only ever needs one unit of precision — "1h 12m ago" tells the
 * household nothing extra about whether to hit refresh.
 */
function relativeTime(from: Date, now: Date): string {
  const seconds = Math.max(0, Math.round((now.getTime() - from.getTime()) / 1000));
  if (seconds < 45) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  return `${days}d ago`;
}

export function RefreshButton({
  lastSyncedIso,
  lastSyncedAbsolute,
  hasConnection,
}: {
  /** ISO string, or null when never synced / nothing connected. */
  lastSyncedIso: string | null;
  /**
   * The same instant, preformatted on the server.
   *
   * Needed as the pre-hydration value: the relative label below can only be
   * computed on the client, and without this the first paint fell through to
   * "Never synced" on an account that had in fact synced — wrong, and
   * visibly wrong for a moment before hydration corrected it.
   */
  lastSyncedAbsolute: string | null;
  hasConnection: boolean;
}) {
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<string | null>(null);

  // Rendered only after mount. Computing a relative time during SSR would
  // hydrate against a different "now" on the client and mismatch, and would
  // then be frozen at whatever the server thought the time was.
  const [label, setLabel] = useState<string | null>(null);

  useEffect(() => {
    if (!lastSyncedIso) return;
    const synced = new Date(lastSyncedIso);
    const tick = () => setLabel(relativeTime(synced, new Date()));
    tick();
    // A minute is fine: the shortest thing this can say is "just now", and it
    // only ever changes at minute granularity after that.
    const id = window.setInterval(tick, 60_000);
    return () => window.clearInterval(id);
  }, [lastSyncedIso]);

  // Clear a result message once it has been read, so a stale "Up to date"
  // doesn't sit next to a timestamp that has since moved on.
  useEffect(() => {
    if (message === null) return;
    const id = window.setTimeout(() => setMessage(null), 6000);
    return () => window.clearTimeout(id);
  }, [message]);

  function refresh() {
    if (pending) return;
    setMessage(null);
    startTransition(async () => {
      const result = await refreshAllAccountsAction();
      setMessage(
        result.ok
          ? result.inserted > 0
            ? `${result.inserted} new`
            : "Up to date"
          : result.error,
      );
    });
  }

  // Relative once mounted; the server-formatted absolute time until then.
  const freshness = label ?? lastSyncedAbsolute;

  return (
    <div className="flex items-center gap-2">
      <span className="text-right text-xs leading-tight text-ink-soft">
        {pending ? (
          "Refreshing…"
        ) : message ? (
          message
        ) : freshness ? (
          <>
            Updated
            <br />
            {freshness}
          </>
        ) : hasConnection ? (
          "Never synced"
        ) : (
          "No bank linked"
        )}
      </span>
      <button
        type="button"
        onClick={refresh}
        disabled={pending || !hasConnection}
        aria-label="Refresh accounts"
        className="btn-icon shrink-0 disabled:opacity-50"
      >
        <RefreshCw
          size={18}
          strokeWidth={2.5}
          className={pending ? "animate-spin motion-reduce:animate-none" : ""}
        />
      </button>
    </div>
  );
}
