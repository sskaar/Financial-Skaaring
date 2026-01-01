"use client";

import { useActionState, useRef } from "react";
import { DollarInput } from "../DollarInput";
import { INTERVAL_OPTIONS } from "@/server/subscriptions/schedule";
import { saveSubscriptionAction, type SubscriptionFormState } from "./actions";

const initialState: SubscriptionFormState = {};

export interface SubscriptionFormValues {
  id: string;
  name: string;
  amount: string;
  intervalMonths: number;
  nextCharge: string;
  matchPattern: string;
  note: string;
}

/** Fields a new subscription can start with, e.g. from a detected recurring charge. */
export type SubscriptionFormInitial = Omit<SubscriptionFormValues, "id">;

/** Add form when `existing` is omitted (optionally pre-filled by `initial`), edit form otherwise. */
export function SubscriptionForm({
  existing,
  initial,
}: {
  existing?: SubscriptionFormValues;
  initial?: SubscriptionFormInitial;
}) {
  const values = existing ?? initial;
  const formRef = useRef<HTMLFormElement>(null);
  const [state, formAction, pending] = useActionState(
    async (prev: SubscriptionFormState, formData: FormData) => {
      const next = await saveSubscriptionAction(prev, formData);
      if (next.success && !existing) formRef.current?.reset();
      return next;
    },
    initialState,
  );

  return (
    <form ref={formRef} action={formAction} noValidate className="flex flex-col gap-3">
      {existing && <input type="hidden" name="id" value={existing.id} />}
      <label className="flex flex-col gap-1 text-sm text-ink-soft">
        Name
        <input name="name" required defaultValue={values?.name} placeholder="Water filter" className="input" />
      </label>
      <div className="grid grid-cols-2 gap-3">
        <label className="flex flex-col gap-1 text-sm text-ink-soft">
          Amount
          <DollarInput name="amount" required min="0" defaultValue={values?.amount} placeholder="0.00" className="input" />
        </label>
        <label className="flex flex-col gap-1 text-sm text-ink-soft">
          Renews
          <select name="intervalMonths" defaultValue={values?.intervalMonths ?? 12} className="input">
            {INTERVAL_OPTIONS.map((o) => (
              <option key={o.months} value={o.months}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className="flex flex-col gap-1 text-sm text-ink-soft">
        Next charge
        <input type="date" name="nextCharge" required defaultValue={values?.nextCharge} className="input" />
      </label>
      <label className="flex flex-col gap-1 text-sm text-ink-soft">
        Statement text (optional)
        <input name="matchPattern" defaultValue={values?.matchPattern} placeholder="ACMEWATER" className="input" />
      </label>
      <label className="flex flex-col gap-1 text-sm text-ink-soft">
        Notes (optional)
        <textarea name="note" rows={3} defaultValue={values?.note} className="input" />
      </label>
      {state.error && (
        <p className="text-sm text-danger" role="alert">
          {state.error}
        </p>
      )}
      {state.success && existing && (
        <p className="text-sm text-ink-soft" role="status">
          Saved
        </p>
      )}
      <button type="submit" disabled={pending} className="btn btn-primary self-start disabled:opacity-50">
        {pending ? "Saving..." : existing ? "Save changes" : "Add subscription"}
      </button>
    </form>
  );
}
