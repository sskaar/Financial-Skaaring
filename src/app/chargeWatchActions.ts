"use server";

/**
 * Thin Server Action wrappers around src/server/budget/chargeWatch.ts
 * (docs/DESIGN.md §10.7). Two kinds, split on whether they revalidate:
 *
 *   - Card actions (`watchChargeAction`, `stopWatchingAction`) are called from
 *     the card review mid-stack and deliberately do NOT revalidate — a
 *     re-render underneath the open card would renumber the stack (see
 *     review/CardReview.tsx). `finishCardReviewAction` revalidates once.
 *   - Banner/Settings form actions revalidate every page that shows alerts.
 */
import { revalidatePath } from "next/cache";
import {
  acknowledgeChargeAlert,
  stopWatching,
  watchCharge,
  type WatchResult,
} from "@/server/budget/chargeWatch";

export async function watchChargeAction(transactionId: string, pattern: string): Promise<WatchResult> {
  try {
    return await watchCharge({ transactionId, pattern });
  } catch (err) {
    console.error(`[chargeWatch] failed to watch from transaction ${transactionId}:`, err);
    return { ok: false, error: "Could not start watching that one." };
  }
}

export async function stopWatchingAction(watchId: string): Promise<void> {
  try {
    await stopWatching(watchId);
  } catch (err) {
    console.error(`[chargeWatch] failed to stop watching ${watchId}:`, err);
  }
}

function revalidateAlertPages(): void {
  revalidatePath("/");
  revalidatePath("/review");
  revalidatePath("/settings");
}

/** "Got it": dismiss the charges seen so far; the watch keeps going. */
export async function acknowledgeAlertFormAction(formData: FormData): Promise<void> {
  const watchId = formData.get("watchId");
  if (typeof watchId !== "string" || watchId.length === 0) return;
  await acknowledgeChargeAlert(watchId);
  revalidateAlertPages();
}

/** "Stop watching" from a banner or the Settings list. */
export async function stopWatchingFormAction(formData: FormData): Promise<void> {
  const watchId = formData.get("watchId");
  if (typeof watchId !== "string" || watchId.length === 0) return;
  await stopWatching(watchId);
  revalidateAlertPages();
}
