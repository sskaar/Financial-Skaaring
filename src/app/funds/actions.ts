"use server";

/**
 * Thin Server Action wrappers around src/server/budget/funds.ts (CLAUDE.md's
 * "each module = pure, unit-tested functions + a thin route/action wrapper"
 * convention). No Funds business logic lives here.
 */
import { revalidatePath } from "next/cache";
import { parseDollarsToCents, updatePlannedCents } from "@/server/budget/plannedAmount";
import { createFund, updateFund, allocateFromPool, InsufficientPoolBalanceError } from "@/server/budget/funds";
import {
  MAX_FUND_IMAGE_BYTES,
  isSupportedFundImageMime,
  saveFundImage,
} from "@/server/budget/fundImages";

function revalidateFundPaths(): void {
  revalidatePath("/funds");
  revalidatePath("/");
  revalidatePath("/budget");
}

/**
 * Validates and stores an uploaded fund photo, returning the filename to
 * persist — or `undefined` when the field was left empty (the overwhelmingly
 * common case: an ordinary name/goal edit submits the same form).
 *
 * Returns `undefined` rather than throwing on a rejected file so a bad upload
 * degrades to "the rest of your edit still saved" instead of discarding the
 * whole form. Both rejection paths are logged so a silently-ignored photo is
 * still diagnosable.
 */
async function saveUploadedFundImage(value: FormDataEntryValue | null): Promise<string | undefined> {
  // An untouched <input type="file"> still submits an entry — a zero-byte
  // File with an empty name — so size is what actually distinguishes
  // "no photo chosen" from a real upload.
  if (!(value instanceof File) || value.size === 0) return undefined;

  if (value.size > MAX_FUND_IMAGE_BYTES) {
    console.warn(`[funds] rejected fund image: ${value.size} bytes exceeds ${MAX_FUND_IMAGE_BYTES}`);
    return undefined;
  }
  if (!isSupportedFundImageMime(value.type)) {
    console.warn(`[funds] rejected fund image of unsupported type ${JSON.stringify(value.type)}`);
    return undefined;
  }

  const bytes = Buffer.from(await value.arrayBuffer());
  return saveFundImage(bytes, value.type);
}

/** "Add a new fund" form. */
export async function createFundAction(formData: FormData): Promise<void> {
  const budgetMonthId = formData.get("budgetMonthId");
  const name = formData.get("name");
  const icon = formData.get("icon");
  const targetDollars = formData.get("targetDollars");
  const monthlyContributionDollars = formData.get("monthlyContributionDollars");

  if (typeof budgetMonthId !== "string" || budgetMonthId.length === 0) return;
  if (typeof name !== "string" || name.trim().length === 0) return;
  if (typeof icon !== "string" || icon.length === 0) return;
  if (typeof targetDollars !== "string" || targetDollars.length === 0) return;

  const targetCents = parseDollarsToCents(targetDollars);
  const monthlyContributionCents =
    typeof monthlyContributionDollars === "string" && monthlyContributionDollars.length > 0
      ? parseDollarsToCents(monthlyContributionDollars)
      : 0;

  const imagePath = await saveUploadedFundImage(formData.get("image"));

  await createFund({
    budgetMonthId,
    name,
    icon,
    targetCents,
    monthlyContributionCents,
    ...(imagePath ? { imagePath } : {}),
  });
  revalidateFundPaths();
}

/**
 * "Edit fund" form (name/icon/target/monthly contribution) — also how a
 * pre-existing icon-less sinking fund gets its first icon+goal. The monthly
 * contribution is deliberately only ever editable from this form (see
 * EditFundForm.tsx's header) — reuses updatePlannedCents (the same function
 * every other budget line's planned-amount edit goes through) rather than
 * duplicating that logic, since a Fund's plannedCents IS its monthly
 * contribution, just on a BudgetLine that also happens to be a fund.
 */
export async function updateFundAction(formData: FormData): Promise<void> {
  const budgetLineId = formData.get("budgetLineId");
  const name = formData.get("name");
  const icon = formData.get("icon");
  const targetDollars = formData.get("targetDollars");
  const monthlyContributionDollars = formData.get("monthlyContributionDollars");

  if (typeof budgetLineId !== "string" || budgetLineId.length === 0) return;

  if (typeof monthlyContributionDollars === "string" && monthlyContributionDollars.length > 0) {
    await updatePlannedCents({
      budgetLineId,
      plannedCents: parseDollarsToCents(monthlyContributionDollars),
    });
  }

  const input: {
    budgetLineId: string;
    name?: string;
    icon?: string;
    targetCents?: number;
    imagePath?: string | null;
  } = { budgetLineId };
  if (typeof name === "string" && name.trim().length > 0) input.name = name;
  if (typeof icon === "string" && icon.length > 0) input.icon = icon;
  if (typeof targetDollars === "string" && targetDollars.length > 0) {
    input.targetCents = parseDollarsToCents(targetDollars);
  }

  // Three distinct outcomes, and the difference matters: a new upload
  // replaces the photo, "Remove photo" explicitly clears it back to the icon,
  // and neither one leaves `imagePath` off the input entirely so an ordinary
  // name/goal edit doesn't disturb the existing photo. A new upload wins over
  // the checkbox — choosing a file is the more specific intent.
  const uploaded = await saveUploadedFundImage(formData.get("image"));
  if (uploaded) {
    input.imagePath = uploaded;
  } else if (formData.get("removeImage") === "on") {
    input.imagePath = null;
  }

  await updateFund(input);
  revalidateFundPaths();
}

export interface AllocateFromPoolActionState {
  error?: string;
  success?: boolean;
}

/**
 * "Move money from the Savings Pool into a fund" — uses useActionState (same
 * pattern as RollForwardForm.tsx) so InsufficientPoolBalanceError's clear
 * message reaches the UI instead of an uncaught exception, since (unlike
 * most other budget forms here) overdrawing the pool is a real, expected
 * mistake a household could make, not just a malformed-input edge case.
 */
export async function allocateFromPoolAction(
  _prevState: AllocateFromPoolActionState,
  formData: FormData,
): Promise<AllocateFromPoolActionState> {
  const poolLineId = formData.get("poolLineId");
  const fundLineId = formData.get("fundLineId");
  const amountDollars = formData.get("amountDollars");

  if (typeof poolLineId !== "string" || poolLineId.length === 0) return { error: "Missing pool." };
  if (typeof fundLineId !== "string" || fundLineId.length === 0) return { error: "Pick a fund." };
  if (typeof amountDollars !== "string" || amountDollars.length === 0) return { error: "Enter an amount." };

  try {
    const amountCents = parseDollarsToCents(amountDollars);
    await allocateFromPool({ poolLineId, fundLineId, amountCents });
  } catch (err) {
    if (err instanceof InsufficientPoolBalanceError) {
      return { error: "That's more than the pool currently has." };
    }
    return { error: err instanceof Error ? err.message : "Failed to move money from the pool." };
  }

  revalidateFundPaths();
  return { success: true };
}
