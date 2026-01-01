// Dashboard card: how many transactions are waiting for a category decision. Review has no tab of
// its own, so this is its front door along with the same card on the Transactions screen. Renders
// nothing when the queue is empty.
import { ListChecks } from "lucide-react";
import Link from "next/link";
import { countNeedingReview } from "@/server/transactions/list";

export async function ReviewPrompt() {
  const count = await countNeedingReview();
  if (count === 0) return null;
  return (
    <Link
      href="/review"
      className="card flex items-center justify-between gap-3 border-2 border-accent px-4 py-3 transition-transform active:scale-[0.99] motion-reduce:transition-none"
    >
      <span className="flex items-center gap-2 font-display text-base font-extrabold text-ink">
        <ListChecks size={18} strokeWidth={2.5} className="text-accent" />
        {count} to review
      </span>
      <span className="text-sm font-bold text-accent">Review</span>
    </Link>
  );
}
