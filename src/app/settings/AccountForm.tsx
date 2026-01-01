"use client";

import { useActionState } from "react";
import { createAccountAction, type CreateAccountActionState } from "./accountActions";

const initialState: CreateAccountActionState = {};

export function AccountForm() {
  const [state, formAction, pending] = useActionState(createAccountAction, initialState);

  return (
    <form
      action={formAction}
      className="flex flex-col gap-3 card p-5"
    >
      <h2 className="font-display text-sm font-semibold text-ink">Add Account</h2>
      <label className="flex flex-col gap-1 text-sm text-ink-soft">
        Name
        <input
          name="name"
          required
          placeholder="Joint Checking"
          className="input"
        />
      </label>
      <label className="flex flex-col gap-1 text-sm text-ink-soft">
        Institution (optional)
        <input
          name="institution"
          placeholder="Example Bank"
          className="input"
        />
      </label>
      {state.error && (
        <p className="text-sm text-danger" role="alert">
          {state.error}
        </p>
      )}
      <button
        type="submit"
        disabled={pending}
        className="btn btn-primary self-start disabled:opacity-50"
      >
        {pending ? "Adding..." : "Add account"}
      </button>
    </form>
  );
}
