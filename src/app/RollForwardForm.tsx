"use client";

import { useActionState } from "react";
import { rollForwardMonthAction, type RollForwardActionState } from "./actions";

const initialState: RollForwardActionState = {};

/**
 * "Start next month" (docs/DESIGN.md §10.1 rollForwardMonth), surfaced only
 * when no BudgetMonth exists yet for the calendar month after the latest one
 * (src/app/page.tsx). Uses useActionState (matching src/app/settings/AccountForm.tsx's
 * pattern) so the duplicate-month guard's clear error message reaches the UI
 * instead of an uncaught exception.
 */
export function RollForwardForm({ sourceBudgetMonthId, label }: { sourceBudgetMonthId: string; label: string }) {
  const [state, formAction, pending] = useActionState(rollForwardMonthAction, initialState);

  return (
    <form action={formAction} className="flex flex-col items-start gap-2">
      <input type="hidden" name="sourceBudgetMonthId" value={sourceBudgetMonthId} />
      <button
        type="submit"
        disabled={pending}
        className="btn btn-primary disabled:opacity-50"
      >
        {pending ? "Starting..." : label}
      </button>
      {state.error && (
        <p className="text-sm text-danger" role="alert">
          {state.error}
        </p>
      )}
    </form>
  );
}
