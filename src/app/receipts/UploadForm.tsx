"use client";

import { useActionState, useEffect, useRef } from "react";
import { uploadReceiptAction, type UploadReceiptActionState } from "./actions";

const initialState: UploadReceiptActionState = {};

export function UploadForm() {
  const [state, formAction, pending] = useActionState(uploadReceiptAction, initialState);
  const formRef = useRef<HTMLFormElement>(null);

  // Upload returns as soon as the photo is saved (processing continues in the
  // background), so clear the form for the next scan the moment one is queued.
  useEffect(() => {
    if (state.queuedId) formRef.current?.reset();
  }, [state.queuedId]);

  return (
    <form
      ref={formRef}
      action={formAction}
      className="flex flex-col gap-3 card p-5"
    >
      <h2 className="font-display text-sm font-semibold text-ink">Upload Receipt</h2>
      <label className="flex flex-col gap-1 text-sm text-ink-soft">
        Photo
        <input
          type="file"
          name="image"
          accept="image/jpeg,image/png,image/webp,image/gif"
          required
          className="input file:mr-3 file:rounded-full file:border-0 file:bg-accent-soft file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-accent"
        />
      </label>
      {state.error && (
        <p className="text-sm text-danger" role="alert">
          {state.error}
        </p>
      )}
      {state.queuedId && !state.error && !pending && (
        <p className="text-sm text-good-dark" role="status">
          Receipt queued for processing.
        </p>
      )}
      <button
        type="submit"
        disabled={pending}
        className="btn btn-primary self-start disabled:opacity-50"
      >
        {pending ? "Uploading..." : "Upload"}
      </button>
    </form>
  );
}
