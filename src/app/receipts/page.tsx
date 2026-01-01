// Receipt Capture screen (docs/DESIGN.md §8, Phase 4; listed as a first-class
// screen in CLAUDE.md's project layout). Upload a photo; the Server Action
// runs the whole §8.1 pipeline automatically. This page also lists recent
// receipts so the pipeline's results are easy to find without knowing an id.
import { Loader2, Receipt as ReceiptIcon } from "lucide-react";
import Link from "next/link";
import { listRecentReceipts } from "@/server/receipts/receiptQueries";
import { receiptProcessingState } from "@/server/receipts/processingQueue";
import { AppNav } from "../AppNav";
import { AutoRefresh } from "./AutoRefresh";
import { UploadForm } from "./UploadForm";
import { retryReceiptAction } from "./actions";

// Reads live Prisma data every request — same rationale as every other page
// in this app (see src/app/page.tsx) — never baked into the PWA's precached
// static shell.
export const dynamic = "force-dynamic";

function formatCents(cents: number): string {
  return (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
}

function formatDate(date: Date): string {
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

const STATUS_STYLES: Record<string, string> = {
  unprocessed: "bg-surface-2 text-ink-soft",
  extracted: "bg-accent-soft text-accent",
  reconciled: "bg-good-soft text-good",
  unmatched: "bg-caution-soft text-caution",
};

function StatusBadge({ status }: { status: string }) {
  return (
    <span
      className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ${STATUS_STYLES[status] ?? STATUS_STYLES.unprocessed}`}
    >
      {status}
    </span>
  );
}

export default async function ReceiptsPage() {
  const receipts = await listRecentReceipts();
  const rows = receipts.map((receipt) => ({ receipt, state: receiptProcessingState(receipt) }));
  const anyProcessing = rows.some((row) => row.state === "processing");

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-6 bg-surface px-4 pt-6 pb-28">
      <AppNav active="receipts" />
      <header className="flex flex-col gap-1">
        <h1 className="font-display text-3xl font-extrabold tracking-tight text-ink">
          Receipts
        </h1>
      </header>

      {/* Receipts are read in the background; keep this list fresh until they're done. */}
      <AutoRefresh active={anyProcessing} />

      <section>
        <UploadForm />
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="font-display text-lg font-extrabold text-ink">Recent Receipts</h2>
        {receipts.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-3 card py-14 text-center">
            <div className="rounded-full bg-surface-2 p-3">
              <ReceiptIcon size={22} strokeWidth={2} className="text-ink-soft" />
            </div>
            <h3 className="font-semibold text-ink">No receipts yet</h3>
          </div>
        ) : (
          <ul className="flex flex-col divide-y divide-line card">
            {rows.map(({ receipt, state }) => (
              <li key={receipt.id} className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
                <Link
                  href={`/receipts/${receipt.id}`}
                  className="flex min-h-11 flex-1 flex-col justify-center gap-0.5"
                >
                  <span className="flex items-center gap-2 font-medium text-ink">
                    {receipt.merchant ?? (state === "processing" ? "Reading receipt…" : "Unknown merchant")}
                    {state === "processing" ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-accent-soft px-2.5 py-0.5 text-xs font-semibold text-accent">
                        <Loader2 size={12} strokeWidth={2.5} className="animate-spin" />
                        processing
                      </span>
                    ) : state === "stalled" ? (
                      <span className="inline-flex items-center rounded-full bg-caution-soft px-2.5 py-0.5 text-xs font-semibold text-caution">
                        stalled
                      </span>
                    ) : (
                      <StatusBadge status={receipt.status} />
                    )}
                  </span>
                  <span className="text-xs text-ink-soft">
                    {receipt.purchaseDate ? formatDate(receipt.purchaseDate) : formatDate(receipt.createdAt)}
                    {" · "}
                    {receipt.lineItems.length} item{receipt.lineItems.length === 1 ? "" : "s"}
                  </span>
                </Link>
                {state === "stalled" ? (
                  <form action={retryReceiptAction}>
                    <input type="hidden" name="receiptId" value={receipt.id} />
                    <button type="submit" className="btn btn-secondary btn-sm">
                      Retry
                    </button>
                  </form>
                ) : (
                  <span className="text-sm tabular-nums text-ink-soft">
                    {receipt.totalCents !== null ? formatCents(receipt.totalCents) : "—"}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
