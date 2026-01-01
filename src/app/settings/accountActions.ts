"use server";

/**
 * Thin Server Action wrappers around account and Plaid management. Mirrors src/app/actions.ts's
 * "no business logic lives here" convention: this file only drives src/server/import/accounts.ts,
 * the PlaidAdapter (src/server/plaid/adapter.ts), and the sync engine
 * (src/server/plaid/syncTransactions.ts).
 */
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createAccount } from "@/server/import/accounts";
import { prisma } from "@/server/db";
import { realPlaidAdapter, type PlaidLinkKind } from "@/server/plaid/adapter";
import { syncPlaidItem } from "@/server/plaid/syncTransactions";
import { encryptSecret } from "@/server/security/secrets";

export interface CreateAccountActionState {
  error?: string;
  success?: boolean;
}

/** Adds an account by hand; it can be linked to a live bank connection afterwards. */
export async function createAccountAction(
  _prevState: CreateAccountActionState,
  formData: FormData,
): Promise<CreateAccountActionState> {
  try {
    await createAccount({
      name: formData.get("name"),
      institution: formData.get("institution"),
    });
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Failed to create account" };
  }
  revalidatePath("/settings");
  return { success: true };
}

/**
 * Called directly from the client component (PlaidLinkButton), not via a
 * <form action> — Next.js Server Actions support being imported and invoked
 * from a Client Component like an ordinary async function. No DB work here;
 * just a passthrough to the adapter so the Plaid `link_token` (and the
 * PLAID_CLIENT_ID/SECRET it requires) are never fetched from or exposed to
 * the client.
 */
export async function createPlaidLinkTokenAction(kind: PlaidLinkKind = "bank"): Promise<{ linkToken: string }> {
  return realPlaidAdapter.createLinkToken(kind);
}

/**
 * Exchanges Plaid Link's public_token for a real access_token, creates one
 * PlaidItem + either one Account per Plaid account returned OR (see
 * `targetAccountId` below) attaches to a single already-existing Account,
 * then immediately runs one sync pass so the newly-connected account already
 * has its transaction history pulled in without waiting for the next
 * scheduled sync (docs/DESIGN.md §7.6).
 *
 * `targetAccountId`, when provided, is an existing (non-Plaid) `Account.id`
 * to attach this Plaid connection to instead of creating a new Account row —
 * this lets an account added by hand become a live-synced one. An explicit,
 * user-driven choice (see PlaidLinkButton's `attachToAccount` prop) rather
 * than automatic name/institution matching, since Plaid's own account name
 * routinely differs from whatever the household named the account, and
 * guessing risks silently merging two DIFFERENT real accounts.
 *
 * Only ever links ONE Plaid account to a `targetAccountId`, by design —
 * mapping several Plaid accounts returned in one Link session onto one
 * existing local Account would be ambiguous, so that's rejected with a clear
 * error asking the household to select just the one matching account in
 * Plaid's own UI.
 *
 * The PlaidItem + its Account writes happen inside one `prisma.$transaction`
 * — every network call here happens *before* any DB write, so there's no
 * risk of holding a DB transaction open across a network round-trip.
 */
export async function exchangePlaidPublicTokenAction(
  publicToken: string,
  targetAccountId?: string,
  kind: PlaidLinkKind = "bank",
): Promise<void> {
  const exchanged = await realPlaidAdapter.exchangePublicToken(publicToken);
  const [plaidAccounts, balances] = await Promise.all([
    realPlaidAdapter.getAccounts(exchanged.accessToken),
    realPlaidAdapter.getBalances(exchanged.accessToken),
  ]);
  const balanceByPlaidAccountId = new Map(balances.map((b) => [b.plaidAccountId, b]));
  const balanceUpdatedAt = new Date();

  if (targetAccountId && plaidAccounts.length !== 1) {
    throw new Error(
      `Linking to an existing account requires selecting exactly one account in Plaid's UI ` +
        `(got ${plaidAccounts.length}). Try again and select only the one account you want to attach.`,
    );
  }

  const plaidItem = await prisma.$transaction(async (tx) => {
    const item = await tx.plaidItem.create({
      data: {
        plaidItemId: exchanged.plaidItemId,
        accessToken: encryptSecret(exchanged.accessToken),
        institutionName: exchanged.institutionName,
        kind,
      },
    });

    if (targetAccountId) {
      const target = await tx.account.findUnique({ where: { id: targetAccountId } });
      if (!target) {
        throw new Error(`Unknown accountId to attach Plaid to: ${targetAccountId}`);
      }
      if (target.plaidItemId || target.plaidAccountId) {
        throw new Error(`Account ${targetAccountId} is already linked to a live bank connection.`);
      }
      const [account] = plaidAccounts;
      const balance = balanceByPlaidAccountId.get(account.plaidAccountId);
      await tx.account.update({
        where: { id: targetAccountId },
        data: {
          // name/institution deliberately left untouched — this is still the
          // household's own account, just now also synced live.
          plaidItemId: item.id,
          plaidAccountId: account.plaidAccountId,
          currentBalanceCents: balance?.currentCents ?? null,
          balanceUpdatedAt,
        },
      });
    } else {
      for (const account of plaidAccounts) {
        const balance = balanceByPlaidAccountId.get(account.plaidAccountId);
        await tx.account.create({
          data: {
            name: account.name,
            institution: exchanged.institutionName,
            plaidItemId: item.id,
            plaidAccountId: account.plaidAccountId,
            currentBalanceCents: balance?.currentCents ?? null,
            balanceUpdatedAt,
          },
        });
      }
    }

    return item;
  });

  // Pull in transaction history immediately rather than waiting for the next
  // scheduled sync (§7.6) — deliberately outside the $transaction above,
  // since it makes further network calls of its own.
  await syncPlaidItem(plaidItem.id);

  // redirect() throws internally — called outside any try/catch so that
  // throw is never mistaken for our own error path (same convention as
  // src/app/login/actions.ts).
  redirect("/settings");
}

/**
 * Manual "Sync now" button per Plaid-linked account, for an immediate
 * refresh instead of waiting for the hourly scheduled task (§7.6).
 * `plaidItemId` here is Account.plaidItemId, i.e. PlaidItem.id.
 */
export async function syncPlaidNowAction(formData: FormData): Promise<void> {
  const plaidItemId = formData.get("plaidItemId");
  if (typeof plaidItemId !== "string" || plaidItemId.length === 0) {
    throw new Error("Missing plaidItemId");
  }

  await syncPlaidItem(plaidItemId);

  redirect("/settings");
}
