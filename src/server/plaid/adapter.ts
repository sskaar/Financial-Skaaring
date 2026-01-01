/**
 * Plaid live-bank-connection adapter (docs/DESIGN.md §7.6 — READ THAT SECTION
 * FIRST for the full design rationale: why polling not webhooks, the sign
 * gotcha, the two-layer dedup strategy, why ImportBatch is reused, and how
 * removed/modified transactions are handled).
 *
 * Mirrors this codebase's existing src/server/ai/adapter.ts pattern: a plain
 * `PlaidAdapter` interface plus one real, network-calling implementation
 * (`realPlaidAdapter`), so every caller (src/server/plaid/normalizeTransaction.ts,
 * the sync job, Server Actions, etc.) can be exercised in tests against a
 * fake implementation instead — this module itself is untested here (it
 * calls the real Plaid API and no credentials exist yet for the household).
 *
 * SIGN CONVENTION — the single highest-risk line of code in this feature
 * (docs/DESIGN.md §7.6): Plaid represents a DEBIT (money leaving the account)
 * as a POSITIVE amount and a CREDIT (money coming in) as NEGATIVE. This app's
 * own `Transaction.amountCents` convention (docs/DESIGN.md §6) is the
 * OPPOSITE: negative = debit, positive = credit. `syncTransactions` below
 * negates every amount (added AND modified) before returning it, so every
 * other caller in this codebase can trust `PlaidTransactionInfo.amountCents`
 * to already be in this app's convention and never has to think about
 * Plaid's raw sign again.
 *
 * CLAUDE.md golden rule 6 (validate everything external with Zod): every raw
 * field this file actually reads off a Plaid API response is validated by a
 * Zod schema before use, mirroring src/server/ai/adapter.ts (AI output) — a third-party API
 * response is the same category of "external, untrusted shape."
 *
 * CLAUDE.md golden rule 4 (money is always integer cents, never floats):
 * unlike an AI-read receipt amount, Plaid hands back decimal
 * DOLLAR NUMBERS (e.g. `1234.56`), not strings. `decimalDollarsToCents` below
 * normalizes that number to a canonical 2-decimal string first, then hands it
 * to src/server/import/money.ts's `parseMoneyToCents` — the same pure
 * integer-arithmetic parser already used for every other money value in this
 * codebase — rather than inventing a fourth way to compute cents.
 */
import { Configuration, CountryCode, PlaidApi, PlaidEnvironments, Products } from "plaid";
import { z } from "zod";
import { parseMoneyToCents } from "@/server/import/money";

// ---------------------------------------------------------------------------
// Public contract — exact shape specified by docs/DESIGN.md §7.6's task split.
// ---------------------------------------------------------------------------

export interface PlaidAccountInfo {
  plaidAccountId: string;
  name: string;
  mask: string | null;
  type: string;
  subtype: string | null;
}

export interface PlaidBalanceInfo {
  plaidAccountId: string;
  currentCents: number | null;
  availableCents: number | null;
  /** Plaid's account type ("depository", "credit", "loan", "investment"...). Tells the Money tab whether a balance is owed. */
  type?: string;
  subtype?: string | null;
}

export interface PlaidTransactionInfo {
  plaidTransactionId: string;
  plaidAccountId: string;
  /**
   * Already sign-flipped to this app's convention by the adapter — negative
   * = debit. Callers never see Plaid's raw sign (see file header).
   */
  amountCents: number;
  /** "YYYY-MM-DD" */
  isoDate: string;
  name: string;
  merchantName: string | null;
  pending: boolean;
}

export interface PlaidSyncResult {
  added: PlaidTransactionInfo[];
  modified: PlaidTransactionInfo[];
  removed: { plaidTransactionId: string }[];
  nextCursor: string;
  hasMore: boolean;
}

/** "bank" links transactions; "investment" links balances only (a brokerage such as Example Brokerage, Section 10.10). */
export type PlaidLinkKind = "bank" | "investment";

export interface PlaidAdapter {
  createLinkToken(kind?: PlaidLinkKind): Promise<{ linkToken: string }>;
  exchangePublicToken(
    publicToken: string,
  ): Promise<{ accessToken: string; plaidItemId: string; institutionName: string | null }>;
  getAccounts(accessToken: string): Promise<PlaidAccountInfo[]>;
  getBalances(accessToken: string): Promise<PlaidBalanceInfo[]>;
  syncTransactions(accessToken: string, cursor: string | null): Promise<PlaidSyncResult>;
}

// ---------------------------------------------------------------------------
// Money: Plaid returns decimal-dollar NUMBERS, never strings (see file header).
// ---------------------------------------------------------------------------

/**
 * Converts one of Plaid's decimal-dollar numbers (`balances.current`,
 * `balances.available`, `transaction.amount`) to integer cents.
 *
 * `toFixed(2)` first normalizes to a canonical 2-decimal string — Plaid's own
 * JSON can omit a trailing zero (e.g. the number `5.5` for "$5.50"), and
 * `parseMoneyToCents` requires exactly two decimal digits when a decimal
 * point is present. The actual cents computation then happens entirely
 * inside `parseMoneyToCents`'s pure integer arithmetic; `toFixed` here is
 * only ever used to normalize *how the digits are written*, never to compute
 * the cents value itself.
 */
export function decimalDollarsToCents(amount: number): number {
  return parseMoneyToCents(amount.toFixed(2));
}

// ---------------------------------------------------------------------------
// Zod schemas for the raw fields this file actually reads off Plaid
// responses (CLAUDE.md golden rule 6).
// ---------------------------------------------------------------------------

const LinkTokenCreateResponseSchema = z.object({
  link_token: z.string(),
});

const ItemPublicTokenExchangeResponseSchema = z.object({
  access_token: z.string(),
  item_id: z.string(),
});

/** Only the one field this file reads off `/item/get`'s response. */
const ItemGetResponseSchema = z.object({
  item: z.object({
    institution_name: z.string().nullable().optional(),
  }),
});

const PlaidAccountBalanceSchema = z.object({
  current: z.number().nullable(),
  available: z.number().nullable(),
});

/** Shared by /accounts/get and /accounts/balance/get — both return this same AccountBase[] shape. */
const PlaidAccountSchema = z.object({
  account_id: z.string(),
  name: z.string(),
  mask: z.string().nullable(),
  type: z.string(),
  subtype: z.string().nullable(),
  balances: PlaidAccountBalanceSchema,
});

const AccountsResponseSchema = z.object({
  accounts: z.array(PlaidAccountSchema),
});

const PlaidTransactionSchema = z.object({
  transaction_id: z.string(),
  account_id: z.string(),
  amount: z.number(),
  date: z.string(),
  name: z.string(),
  merchant_name: z.string().nullable().optional(),
  pending: z.boolean(),
});
export type PlaidRawTransaction = z.infer<typeof PlaidTransactionSchema>;

const PlaidRemovedTransactionSchema = z.object({
  transaction_id: z.string(),
});

const TransactionsSyncResponseSchema = z.object({
  added: z.array(PlaidTransactionSchema),
  modified: z.array(PlaidTransactionSchema),
  removed: z.array(PlaidRemovedTransactionSchema),
  next_cursor: z.string(),
  has_more: z.boolean(),
});

/** Plaid's own structured error body (https://plaid.com/docs/errors/) — used only to build clearer thrown-error messages below, never trusted beyond that. */
const PlaidErrorBodySchema = z.object({
  error_type: z.string().optional(),
  error_code: z.string().optional(),
  error_message: z.string().optional(),
});

/**
 * Best-effort human-readable description of a failed Plaid API call. Falls
 * back to the raw error's own message if the response body isn't Plaid's
 * documented error shape (e.g. a network failure with no HTTP response at
 * all).
 */
function describePlaidError(err: unknown): string {
  const responseData = (err as { response?: { data?: unknown } } | null | undefined)?.response?.data;
  const parsed = PlaidErrorBodySchema.safeParse(responseData);
  if (parsed.success && (parsed.data.error_message || parsed.data.error_code)) {
    const codeParts = [parsed.data.error_type, parsed.data.error_code].filter(Boolean).join("/");
    return parsed.data.error_message ? `${codeParts}: ${parsed.data.error_message}` : codeParts;
  }
  return err instanceof Error ? err.message : String(err);
}

/**
 * Exported *only* so its sign flip can be unit-tested directly (see
 * src/server/plaid/__tests__/adapter.test.ts) — mirrors
 * src/server/ai/adapter.ts's `buildValidCategoryChoices` convention of
 * exporting the one pure/testable piece of an otherwise network-calling
 * adapter module while leaving `realPlaidAdapter` itself untested here. This
 * is the highest-risk line in this feature (see file header) and DESIGN.md
 * §7.6 explicitly calls for its own explicit debit/credit unit tests.
 */
export function toPlaidTransactionInfo(transaction: PlaidRawTransaction): PlaidTransactionInfo {
  return {
    plaidTransactionId: transaction.transaction_id,
    plaidAccountId: transaction.account_id,
    // CRITICAL SIGN FLIP — see file header's SIGN CONVENTION note. Plaid:
    // debit=positive, credit=negative. This app: debit=negative,
    // credit=positive.
    amountCents: -decimalDollarsToCents(transaction.amount),
    isoDate: transaction.date,
    name: transaction.name,
    merchantName: transaction.merchant_name ?? null,
    pending: transaction.pending,
  };
}

// ---------------------------------------------------------------------------
// Client construction — lazy, so importing this module never requires
// PLAID_CLIENT_ID/PLAID_SECRET (the household hasn't signed up for Plaid
// yet). A method call with no credentials configured throws a clear error
// instead of the client silently making an unauthenticated request.
// ---------------------------------------------------------------------------

let cachedClient: PlaidApi | undefined;

function getClient(): PlaidApi {
  if (cachedClient) return cachedClient;

  const clientId = process.env.PLAID_CLIENT_ID;
  const secret = process.env.PLAID_SECRET;
  if (!clientId || !secret) {
    throw new Error(
      "Plaid is not configured: PLAID_CLIENT_ID and PLAID_SECRET are not set. " +
        "Copy .env.example's Plaid section into .env and fill in your Plaid dashboard credentials.",
    );
  }

  const env = process.env.PLAID_ENV ?? "sandbox";
  const basePath = PlaidEnvironments[env];
  if (!basePath) {
    throw new Error(
      `Plaid is misconfigured: PLAID_ENV=${JSON.stringify(env)} is not a recognized Plaid ` +
        `environment (expected "sandbox" or "production"). Check .env.example.`,
    );
  }

  const configuration = new Configuration({
    basePath,
    baseOptions: {
      headers: {
        "PLAID-CLIENT-ID": clientId,
        "PLAID-SECRET": secret,
      },
    },
  });
  cachedClient = new PlaidApi(configuration);
  return cachedClient;
}

/** Fixed `client_user_id` — this app has exactly one household, not a real multi-user id. */
const HOUSEHOLD_CLIENT_USER_ID = "household";

/**
 * The real Plaid-backed PlaidAdapter. Callers accept a `PlaidAdapter` as an
 * injectable parameter (defaulting to this one) so tests can substitute a
 * fake and never hit the network — mirroring src/server/ai/adapter.ts's
 * `realAiAdapter` / `AiAdapter` split.
 */
export const realPlaidAdapter: PlaidAdapter = {
  async createLinkToken(kind: PlaidLinkKind = "bank") {
    const client = getClient();
    let response;
    try {
      response = await client.linkTokenCreate({
        client_name: "Household Budgeting",
        language: "en",
        country_codes: [CountryCode.Us],
        user: { client_user_id: HOUSEHOLD_CLIENT_USER_ID },
        // This app only ever calls /transactions/sync — Balance doesn't need
        // its own product entry (it's automatically available once any other
        // product is initialized).
        products: kind === "investment" ? [Products.Investments] : [Products.Transactions],
        // Required for Plaid's OAuth flow (real banks that redirect the
        // whole browser to their own login page, rather than staying inside
        // Link) to be able to send the user back to a specific page in this
        // app — must exactly match one of the "Allowed redirect URIs"
        // configured in the Plaid dashboard, and (outside Sandbox) must be
        // HTTPS. Omitted entirely when unset, matching this app's prior
        // (degraded, OAuth-institution-breaking) behavior rather than
        // sending Plaid a URI it would reject.
        ...(process.env.PLAID_REDIRECT_URI ? { redirect_uri: process.env.PLAID_REDIRECT_URI } : {}),
      });
    } catch (err) {
      throw new Error(`Plaid createLinkToken failed: ${describePlaidError(err)}`);
    }

    const parsed = LinkTokenCreateResponseSchema.parse(response.data);
    return { linkToken: parsed.link_token };
  },

  async exchangePublicToken(publicToken) {
    const client = getClient();
    let exchangeResponse;
    try {
      exchangeResponse = await client.itemPublicTokenExchange({ public_token: publicToken });
    } catch (err) {
      throw new Error(`Plaid exchangePublicToken failed: ${describePlaidError(err)}`);
    }
    const exchanged = ItemPublicTokenExchangeResponseSchema.parse(exchangeResponse.data);

    // Institution name is a nice-to-have for display, not required for the
    // Item to be usable — a failure here must not fail the whole linking
    // flow, so it's logged and falls back to null rather than thrown.
    let institutionName: string | null = null;
    try {
      const itemResponse = await client.itemGet({ access_token: exchanged.access_token });
      const item = ItemGetResponseSchema.parse(itemResponse.data);
      institutionName = item.item.institution_name ?? null;
    } catch (err) {
      console.error(
        `[plaid:exchangePublicToken] itemGet (institution name lookup) failed: ${describePlaidError(err)}`,
      );
    }

    return {
      accessToken: exchanged.access_token,
      plaidItemId: exchanged.item_id,
      institutionName,
    };
  },

  async getAccounts(accessToken) {
    const client = getClient();
    let response;
    try {
      response = await client.accountsGet({ access_token: accessToken });
    } catch (err) {
      throw new Error(`Plaid getAccounts failed: ${describePlaidError(err)}`);
    }

    const parsed = AccountsResponseSchema.parse(response.data);
    return parsed.accounts.map(
      (account): PlaidAccountInfo => ({
        plaidAccountId: account.account_id,
        name: account.name,
        mask: account.mask,
        type: account.type,
        subtype: account.subtype,
      }),
    );
  },

  async getBalances(accessToken) {
    const client = getClient();
    let response;
    try {
      response = await client.accountsBalanceGet({ access_token: accessToken });
    } catch (err) {
      // Real-time balance isn't offered for every item (an investment-only link such as
      // Example Brokerage may not support it); /accounts/get returns the institution's cached
      // balances, which is plenty for a daily net-worth figure.
      try {
        response = await client.accountsGet({ access_token: accessToken });
      } catch {
        throw new Error(`Plaid getBalances failed: ${describePlaidError(err)}`);
      }
    }

    const parsed = AccountsResponseSchema.parse(response.data);
    return parsed.accounts.map(
      (account): PlaidBalanceInfo => ({
        plaidAccountId: account.account_id,
        type: account.type,
        subtype: account.subtype,
        currentCents:
          account.balances.current === null ? null : decimalDollarsToCents(account.balances.current),
        availableCents:
          account.balances.available === null ? null : decimalDollarsToCents(account.balances.available),
      }),
    );
  },

  async syncTransactions(accessToken, cursor) {
    const client = getClient();
    let response;
    try {
      response = await client.transactionsSync({
        access_token: accessToken,
        cursor: cursor ?? undefined,
      });
    } catch (err) {
      throw new Error(`Plaid syncTransactions failed: ${describePlaidError(err)}`);
    }

    const parsed = TransactionsSyncResponseSchema.parse(response.data);
    return {
      added: parsed.added.map(toPlaidTransactionInfo),
      modified: parsed.modified.map(toPlaidTransactionInfo),
      removed: parsed.removed.map((t) => ({ plaidTransactionId: t.transaction_id })),
      nextCursor: parsed.next_cursor,
      hasMore: parsed.has_more,
    };
  },
};
