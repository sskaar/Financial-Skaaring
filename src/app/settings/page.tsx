// Settings — AI usage/cost visibility (docs/DESIGN.md §11.1: "Log token
// usage per call for cost visibility... make this visible in settings").
// Reads persisted src/server/ai/usageStats.ts aggregates (backed by the
// AiUsageLog table, prisma/schema.prisma) — never a stored total, always
// computed from raw token counts at query time (CLAUDE.md golden rule 5).
//
// Site nav (<AppNav />) is wired in below (Phase 6 polish). Also hosts the
// "Log out" action (Phase 6, §13) — AppNav's bottom tab bar is nav-only now,
// so Settings is the conventional home for it.
import { Bot, Landmark, LogOut, RefreshCw } from "lucide-react";
import Link from "next/link";
import { estimateCostUsd, getRecentUsage, getUsageSummary, type UsageSummary } from "@/server/ai/usageStats";
import { getExcludedTransactionsSummary } from "@/server/budget/excludedTransactions";
import { listWatches } from "@/server/budget/chargeWatch";
import { listAccounts } from "@/server/import/accounts";
import { PLACEHOLDER_ACCOUNT_NAME } from "@/server/budget/placeholders";
import { currentYearMonthInChicago, getMonthDateRange } from "@/server/import/dateUtils";
import { logoutAction } from "@/server/auth/actions";
import { AppNav } from "../AppNav";
import { stopWatchingFormAction } from "../chargeWatchActions";
import { AccountForm } from "./AccountForm";
import { PlaidLinkButton } from "./PlaidLinkButton";
import { syncPlaidNowAction } from "./accountActions";

// Reads live data straight from Prisma on every request (not `fetch`), which
// Next's static analysis can't see — force dynamic rendering so usage
// figures are never baked into the PWA's static shell (same rationale as
// src/app/page.tsx).
export const dynamic = "force-dynamic";

const OPERATION_LABELS: Record<string, string> = {
  categorizeItem: "Categorize item",
  extractReceipt: "Extract receipt",
};

function operationLabel(operation: string): string {
  return OPERATION_LABELS[operation] ?? operation;
}

/** 4 decimal places per this page's task brief — individual calls cost fractions of a cent (DESIGN §11.1), so toFixed(2) would misleadingly show "$0.00". */
function formatCostUsd(costUsd: number): string {
  return `$${costUsd.toFixed(4)}`;
}

/** Format integer cents as USD for display only (CLAUDE.md golden rule 4). */
/** Excluded-range dates are UTC midnight (dateUtils convention) — format in UTC so they do not shift a day. */
function formatExcludedDate(date: Date): string {
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

function formatCents(cents: number): string {
  return (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
}

function formatTokens(tokens: number): string {
  return tokens.toLocaleString("en-US");
}

function formatTimestamp(date: Date): string {
  return date.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function StatTile({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-1 card p-5">
      <span className="text-xs text-ink-soft">{label}</span>
      <span className="text-lg font-semibold tabular-nums text-ink">{value}</span>
    </div>
  );
}

function UsageSection({ title, summary }: { title: string; summary: UsageSummary }) {
  return (
    <section className="flex flex-col gap-2">
      <h2 className="font-display text-lg font-extrabold text-ink">{title}</h2>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <StatTile label="Calls" value={formatTokens(summary.callCount)} />
        <StatTile label="Input tokens" value={formatTokens(summary.totalInputTokens)} />
        <StatTile label="Output tokens" value={formatTokens(summary.totalOutputTokens)} />
        <StatTile label="Est. cost" value={formatCostUsd(summary.estimatedCostUsd)} />
      </div>

      {summary.byOperation.length > 0 && (
        <ul className="flex flex-col divide-y divide-line card">
          {summary.byOperation.map((op) => (
            <li key={op.operation} className="flex flex-col gap-1 px-4 py-3">
              <div className="flex items-center justify-between gap-3">
                <span className="text-sm font-medium text-ink">{operationLabel(op.operation)}</span>
                <span className="text-sm font-semibold tabular-nums text-ink">
                  {formatCostUsd(op.estimatedCostUsd)}
                </span>
              </div>
              <span className="text-xs tabular-nums text-ink-soft">
                {formatTokens(op.callCount)} call{op.callCount === 1 ? "" : "s"} ·{" "}
                {formatTokens(op.inputTokens)} in / {formatTokens(op.outputTokens)} out
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export default async function SettingsPage() {
  const { year, month } = currentYearMonthInChicago();
  const { start: currentMonthStart } = getMonthDateRange(year, month);
  const currentMonthLabel = currentMonthStart.toLocaleString("en-US", {
    month: "long",
    year: "numeric",
    timeZone: "UTC", // currentMonthStart is already UTC midnight of the 1st — avoids re-shifting into a different calendar day/month in a non-UTC host TZ.
  });

  const [currentMonthUsage, allTimeUsage, recentUsage, allAccounts, excluded, watches] = await Promise.all([
    getUsageSummary(currentMonthStart),
    getUsageSummary(),
    getRecentUsage(25),
    listAccounts(),
    getExcludedTransactionsSummary(),
    listWatches(),
  ]);

  // The estimates account (placeholder spending) is not a bank: hide it, or Settings
  // would offer a "link a bank" button on it.
  const accounts = allAccounts.filter((account) => account.name !== PLACEHOLDER_ACCOUNT_NAME);

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-6 bg-surface px-4 pt-6 pb-28">
      <AppNav active="settings" />
      <header className="flex flex-col gap-1">
        <h1 className="font-display text-3xl font-extrabold tracking-tight text-ink">Settings</h1>
        
      </header>

      <UsageSection title={currentMonthLabel} summary={currentMonthUsage} />
      <UsageSection title="All time" summary={allTimeUsage} />

      <section className="flex flex-col gap-2">
        <h2 className="font-display text-lg font-extrabold text-ink">Recent AI Calls</h2>
        {recentUsage.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-3 card py-14 text-center">
            <div className="rounded-full bg-surface-2 p-3">
              <Bot size={22} strokeWidth={2} className="text-ink-soft" />
            </div>
            <p className="font-semibold text-ink">No AI calls recorded yet</p>
          </div>
        ) : (
          <div className="overflow-x-auto card">
            <table className="w-full min-w-[420px] text-left text-sm">
              <thead>
                <tr className="border-b border-line text-xs text-ink-soft">
                  <th className="px-4 py-2 font-medium">When</th>
                  <th className="px-4 py-2 font-medium">Operation</th>
                  <th className="px-4 py-2 text-right font-medium">In</th>
                  <th className="px-4 py-2 text-right font-medium">Out</th>
                  <th className="px-4 py-2 text-right font-medium">Est. cost</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {recentUsage.map((entry) => {
                  const entryCostUsd = estimateCostUsd(entry.model, entry.inputTokens, entry.outputTokens);
                  return (
                    <tr key={entry.id} className="text-ink">
                      <td className="px-4 py-2 text-xs text-ink-soft">
                        {formatTimestamp(entry.occurredAt)}
                      </td>
                      <td className="px-4 py-2">{operationLabel(entry.operation)}</td>
                      <td className="px-4 py-2 text-right tabular-nums">
                        {formatTokens(entry.inputTokens)}
                      </td>
                      <td className="px-4 py-2 text-right tabular-nums">
                        {formatTokens(entry.outputTokens)}
                      </td>
                      <td className="px-4 py-2 text-right tabular-nums">
                        {formatCostUsd(entryCostUsd)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/*
        Excluded one-off spending. Read-only on purpose — see
        excludedTransactions.ts. Rendered only when there IS something
        excluded, so a household that never uses the feature never sees it.
      */}
      {excluded.count > 0 && (
        <section className="flex flex-col gap-2 border-t border-line pt-6">
          <h2 className="font-display text-lg font-extrabold text-ink">Excluded Transactions</h2>
          <div className="flex flex-col gap-2 card p-5 text-sm">
            <p className="text-ink-soft">
              One-off spending kept out of every budget line and the Review Queue. These are still
              real transactions on the account — they are hidden from the budget, not deleted.
            </p>
            <dl className="mt-1 flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-3">
                <dt className="text-ink-soft">Transactions</dt>
                <dd className="tabular-nums text-ink">{excluded.count}</dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className="text-ink-soft">Removed from buckets</dt>
                <dd className="tabular-nums text-ink">{formatCents(Math.abs(excluded.bucketedNetCents))}</dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className="text-ink-soft">Total excluded</dt>
                <dd className="tabular-nums text-ink">{formatCents(Math.abs(excluded.netCents))}</dd>
              </div>
              {excluded.earliestDate && excluded.latestDate && (
                <div className="flex items-center justify-between gap-3 border-t border-line pt-1.5">
                  <dt className="text-ink-soft">Date range</dt>
                  <dd className="tabular-nums text-ink">
                    {formatExcludedDate(excluded.earliestDate)} &ndash; {formatExcludedDate(excluded.latestDate)}
                  </dd>
                </div>
              )}
            </dl>
          </div>
        </section>
      )}

      {/*
        "Alert if charged again" watches (docs/DESIGN.md §10.7) — where they are
        listed and stopped. Rendered only when there is one, like the excluded
        section above.
      */}
      {watches.length > 0 && (
        <section className="flex flex-col gap-2 border-t border-line pt-6">
          <h2 className="font-display text-lg font-extrabold text-ink">Charge Watches</h2>
          <div className="card flex flex-col gap-3 p-5 text-sm">
            <ul className="flex flex-col divide-y divide-line">
              {watches.map((watch) => (
                <li key={watch.id} className="flex items-center justify-between gap-3 py-2">
                  <span className="flex flex-col">
                    <span className="font-semibold text-ink">{watch.label}</span>
                    <span className="text-xs text-ink-soft">
                      Since {formatExcludedDate(watch.sinceDate)}
                    </span>
                  </span>
                  <form action={stopWatchingFormAction}>
                    <input type="hidden" name="watchId" value={watch.id} />
                    <button type="submit" className="btn btn-secondary btn-sm">
                      Stop watching
                    </button>
                  </form>
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}

      <section className="flex flex-col gap-3 border-t border-line pt-6">
        <h2 className="flex items-center gap-2 font-display text-lg font-extrabold text-ink">
          <Landmark size={20} strokeWidth={2} className="text-ink-soft" />
          Linked Accounts
        </h2>
        {accounts.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-3 card py-14 text-center">
            <div className="rounded-full bg-surface-2 p-3">
              <Landmark size={22} strokeWidth={2} className="text-ink-soft" />
            </div>
            <h3 className="font-semibold text-ink">No accounts yet</h3>
          </div>
        ) : (
          <ul className="flex flex-col divide-y divide-line card">
            {accounts.map((account) => (
              <li
                key={account.id}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm"
              >
                <span className="text-ink">{account.name}</span>
                {account.plaidItemId ? (
                  <div className="flex items-center gap-3">
                    <span className="text-right text-ink-soft">
                      {account.institution ?? "—"}
                      {account.currentBalanceCents !== null && (
                        <>
                          {" · "}
                          <span className="tabular-nums text-ink">
                            {formatCents(account.currentBalanceCents)}
                          </span>
                        </>
                      )}
                    </span>
                    <form action={syncPlaidNowAction}>
                      <input type="hidden" name="plaidItemId" value={account.plaidItemId} />
                      <button
                        type="submit"
                        className="inline-flex items-center gap-1 btn btn-secondary btn-sm"
                      >
                        <RefreshCw size={13} strokeWidth={2} />
                        Sync now
                      </button>
                    </form>
                  </div>
                ) : (
                  <div className="flex items-center gap-3">
                    <span className="text-ink-soft">{account.institution ?? "—"}</span>
                    <PlaidLinkButton attachToAccount={{ id: account.id, name: account.name }} />
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        <div className="flex flex-col gap-3 card p-5">
          <h3 className="font-display text-sm font-semibold text-ink">Connect Account</h3>
          <PlaidLinkButton />
          <PlaidLinkButton kind="investment" />
        </div>
        <AccountForm />
      </section>

      <section className="flex flex-col gap-3 border-t border-line pt-6">
        <h2 className="font-display text-lg font-extrabold text-ink">Subscriptions</h2>
        <Link href="/subscriptions" className="inline-flex min-h-11 items-center justify-center btn btn-secondary self-start">
          Manage subscriptions
        </Link>
      </section>

      <section className="flex flex-col gap-3 border-t border-line pt-6">
        <h2 className="font-display text-lg font-extrabold text-ink">Account</h2>
        <form action={logoutAction}>
          <button
            type="submit"
            className="inline-flex min-h-11 items-center justify-center gap-2 btn btn-secondary"
          >
            <LogOut size={18} strokeWidth={2} />
            Log out
          </button>
        </form>
      </section>
    </div>
  );
}
