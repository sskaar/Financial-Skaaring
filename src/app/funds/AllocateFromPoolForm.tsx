"use client";

import { useActionState } from "react";
import { DollarInput } from "../DollarInput";
import { allocateFromPoolAction, type AllocateFromPoolActionState } from "./actions";

const initialState: AllocateFromPoolActionState = {};

/** "Move money from the Savings Pool into a fund" — see actions.ts for why this needs useActionState. */
export function AllocateFromPoolForm({
  poolLineId,
  funds,
}: {
  poolLineId: string;
  funds: Array<{ id: string; name: string }>;
}) {
  const [state, formAction, pending] = useActionState(allocateFromPoolAction, initialState);

  return (
    <form action={formAction} noValidate className="flex flex-wrap items-end gap-1.5">
      <input type="hidden" name="poolLineId" value={poolLineId} />
      <label className="flex flex-col gap-1 text-xs text-ink-soft">
        Move to
        <select
          name="fundLineId"
          required
          defaultValue=""
          className="input"
        >
          <option value="" disabled>
            Select a fund
          </option>
          {funds.map((fund) => (
            <option key={fund.id} value={fund.id}>
              {fund.name}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-xs text-ink-soft">
        Amount
        <span className="flex items-center gap-1">
          $
          <DollarInput
            min="0"
            name="amountDollars"
            required
            className="min-h-11 w-24 input"
          />
        </span>
      </label>
      <button
        type="submit"
        disabled={pending}
        className="btn btn-primary disabled:opacity-50"
      >
        {pending ? "Moving..." : "Move"}
      </button>
      {state.error && (
        <p className="w-full text-sm text-danger" role="alert">
          {state.error}
        </p>
      )}
    </form>
  );
}
