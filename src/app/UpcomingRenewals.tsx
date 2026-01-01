// Dashboard card: active subscriptions renewing in the next 30 days. Renders nothing
// when none are due, so a quiet month shows no empty box.
import Link from "next/link";
import { formatMoneyCents } from "@/server/budget/moneyFlowSeries";
import { listUpcomingRenewals } from "@/server/subscriptions/subscriptions";

function formatDate(date: Date): string {
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

export async function UpcomingRenewals() {
  const renewals = await listUpcomingRenewals(30);
  if (renewals.length === 0) return null;
  return (
    <section className="card flex flex-col gap-2 px-4 py-3" aria-labelledby="renewals-heading">
      <div className="flex items-center justify-between gap-3">
        <h2 id="renewals-heading" className="font-display text-lg font-extrabold text-ink">
          Upcoming Renewals
        </h2>
        <Link href="/subscriptions" className="text-sm font-semibold text-accent">
          View all
        </Link>
      </div>
      <ul className="flex flex-col divide-y divide-line">
        {renewals.map((r) => (
          <li key={r.id} className="flex items-baseline justify-between gap-3 py-1.5 text-sm">
            <span className="min-w-0 truncate font-semibold text-ink">{r.name}</span>
            <span className="shrink-0 text-ink-soft">
              {formatDate(r.nextRenewal)} · <span className="font-semibold text-ink">{formatMoneyCents(r.amountCents)}</span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
