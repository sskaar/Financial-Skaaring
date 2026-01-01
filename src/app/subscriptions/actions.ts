"use server";

/** Thin Server Action wrappers around src/server/subscriptions/ (docs/DESIGN.md §10.11). */
import { revalidatePath } from "next/cache";
import {
  createSubscription,
  deleteSubscription,
  dismissRecurring,
  parseSubscriptionForm,
  setSubscriptionStatus,
  updateSubscription,
} from "@/server/subscriptions/subscriptions";

export interface SubscriptionFormState {
  error?: string;
  success?: boolean;
}

function revalidate(): void {
  revalidatePath("/subscriptions");
  revalidatePath("/");
}

/** Create (no `id` field) or update (hidden `id` field) from the shared form. */
export async function saveSubscriptionAction(
  _prev: SubscriptionFormState,
  formData: FormData,
): Promise<SubscriptionFormState> {
  const parsed = parseSubscriptionForm({
    name: formData.get("name"),
    amount: formData.get("amount"),
    intervalMonths: formData.get("intervalMonths"),
    nextCharge: formData.get("nextCharge"),
    matchPattern: formData.get("matchPattern"),
    note: formData.get("note"),
  });
  if (!parsed.ok) return { error: parsed.error };

  const id = formData.get("id");
  try {
    const result =
      typeof id === "string" && id.length > 0
        ? await updateSubscription(id, parsed.data)
        : await createSubscription(parsed.data);
    if (!result.ok) return { error: result.error };
  } catch (err) {
    console.error("[subscriptions] save failed:", err);
    return { error: "Could not save that subscription." };
  }
  revalidate();
  return { success: true };
}

export async function setSubscriptionStatusAction(formData: FormData): Promise<void> {
  const id = formData.get("id");
  const status = formData.get("status");
  if (typeof id !== "string" || id.length === 0) return;
  if (status !== "active" && status !== "paused") return;
  await setSubscriptionStatus(id, status);
  revalidate();
}

export async function dismissRecurringAction(formData: FormData): Promise<void> {
  const pattern = formData.get("pattern");
  if (typeof pattern !== "string" || pattern.trim().length === 0) return;
  await dismissRecurring(pattern);
  revalidate();
}

export async function deleteSubscriptionAction(formData: FormData): Promise<void> {
  const id = formData.get("id");
  if (typeof id !== "string" || id.length === 0) return;
  await deleteSubscription(id);
  revalidate();
}
