"use client";

/**
 * Delete a receipt, with a confirmation step: deleting removes the photo and
 * every line item and can't be undone from the app, so one tap is never enough.
 * The first button only opens the confirmation; the red button inside it does
 * the delete.
 */
import { Trash2 } from "lucide-react";
import { useActionState, useState } from "react";
import { deleteReceiptAction, type DeleteReceiptActionState } from "../actions";

const initialState: DeleteReceiptActionState = {};

export function DeleteReceiptButton({
  receiptId,
  lineItemCount,
  linkedToTransaction,
}: {
  receiptId: string;
  lineItemCount: number;
  /** A reconciled receipt splits its bank charge across categories; deleting it ends that split. */
  linkedToTransaction: boolean;
}) {
  const [confirming, setConfirming] = useState(false);
  const [state, formAction, pending] = useActionState(deleteReceiptAction, initialState);

  if (!confirming) {
    return (
      <button
        type="button"
        onClick={() => setConfirming(true)}
        className="btn btn-secondary btn-sm self-start text-danger"
      >
        <Trash2 size={14} strokeWidth={2.5} />
        Delete receipt
      </button>
    );
  }

  return (
    <form
      action={formAction}
      className="flex flex-col gap-3 card border-2 border-danger bg-danger-soft p-4"
      role="alertdialog"
      aria-label="Confirm deleting this receipt"
    >
      <input type="hidden" name="receiptId" value={receiptId} />
      <p className="text-sm font-semibold text-ink">Delete this receipt?</p>
      <p className="text-sm text-ink">
        This removes its photo and {lineItemCount} line item{lineItemCount === 1 ? "" : "s"}, and it
        can&apos;t be undone.
        {linkedToTransaction
          ? " Its bank charge stays, but goes back to counting as one purchase in a single category instead of being split by the receipt."
          : ""}
      </p>
      {state.error && (
        <p className="text-sm font-semibold text-danger" role="alert">
          {state.error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={pending} className="btn btn-primary btn-sm disabled:opacity-50">
          {pending ? "Deleting..." : "Yes, delete it"}
        </button>
        <button
          type="button"
          disabled={pending}
          onClick={() => setConfirming(false)}
          className="btn btn-secondary btn-sm"
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
