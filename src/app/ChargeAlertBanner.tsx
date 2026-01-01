/**
 * "Charged again" alerts (docs/DESIGN.md §10.7) — shown at the top of the
 * dashboard and the Review page for any watched merchant that has billed the
 * household again. Renders nothing when there is nothing to report, so a
 * household that never uses Watch never sees it.
 */
import { BellRing } from "lucide-react";
import { listChargeAlerts } from "@/server/budget/chargeWatch";
import { acknowledgeAlertFormAction, stopWatchingFormAction } from "./chargeWatchActions";

function formatCents(cents: number): string {
  return (Math.abs(cents) / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
}

// Posted dates are UTC midnight (the import convention), so format in UTC or they shift a day.
function formatDate(date: Date): string {
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

export async function ChargeAlertBanner() {
  const alerts = await listChargeAlerts();
  if (alerts.length === 0) return null;

  return (
    <div className="flex flex-col gap-3" role="alert">
      {alerts.map((alert) => (
        <section
          key={alert.watchId}
          className="card flex flex-col gap-3 border-2 border-danger bg-danger-soft p-4"
        >
          <div className="flex items-start gap-3">
            <BellRing size={20} strokeWidth={2.5} className="mt-0.5 shrink-0 text-danger" />
            <div className="flex flex-col gap-1">
              <h2 className="font-display text-base font-extrabold text-ink">
                Repeat charge: {alert.label}
              </h2>
              <ul className="text-sm text-ink">
                {alert.charges.map((charge) => (
                  <li key={charge.id} className="tabular-nums">
                    {formatCents(charge.amountCents)} on {formatDate(charge.postedDate)}
                  </li>
                ))}
              </ul>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <form action={acknowledgeAlertFormAction}>
              <input type="hidden" name="watchId" value={alert.watchId} />
              <button type="submit" className="btn btn-primary btn-sm">
                Got it
              </button>
            </form>
            <form action={stopWatchingFormAction}>
              <input type="hidden" name="watchId" value={alert.watchId} />
              <button type="submit" className="btn btn-secondary btn-sm">
                Stop watching
              </button>
            </form>
          </div>
        </section>
      ))}
    </div>
  );
}
