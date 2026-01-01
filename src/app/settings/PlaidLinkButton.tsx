"use client";

/**
 * Triggers Plaid Link (docs/DESIGN.md §7.6) to connect a real bank account.
 * Flow: fetch a link_token from the server (createPlaidLinkTokenAction) →
 * open Plaid Link with it (react-plaid-link's usePlaidLink) → on success,
 * hand the public_token back to the server (exchangePlaidPublicTokenAction)
 * to exchange it, create the PlaidItem/Account rows, and run the first sync.
 *
 * exchangePlaidPublicTokenAction is a "use server" function imported and
 * called directly here (not via a <form action>) — Next.js Server Actions
 * support this, including their redirect() call landing as a real client
 * navigation back to /settings once linking finishes.
 *
 * OAuth redirect handling: many real banks (unlike Plaid's Sandbox test
 * institutions) use Plaid's OAuth flow, which redirects the WHOLE browser
 * away to the bank's own real login page rather than staying inside this
 * app — a genuine page navigation, so any React state (including the
 * link_token itself) is gone by the time the bank redirects back. Plaid's
 * documented fix: persist the link_token (in localStorage, since it must
 * survive a full navigation away and back) before leaving, then on the page
 * that receives the redirect, detect the `oauth_state_id` query param Plaid
 * appends and re-open Link with that SAME token plus `receivedRedirectUri`
 * set to the current URL — Link then completes the flow itself (briefly,
 * with no further user interaction) instead of starting a fresh session.
 * Without this, the app has no way to know a connection was ever in
 * progress once the redirect lands, which is exactly what was happening.
 *
 * `attachToAccount`, when provided, renders this as an inline "link this
 * existing account to live sync" trigger instead of the generic "Connect a
 * bank account" button, and passes the target account's id through to
 * exchangePlaidPublicTokenAction so it attaches to that Account row instead
 * of creating a new one — see that function's doc comment for why this is an
 * explicit user choice rather than automatic matching. Settings can render
 * several PlaidLinkButtons at once (one generic + one per unlinked account),
 * so the OAuth-resume effect below is scoped to the one instance that
 * actually started the in-progress flow (matched via the stored attach
 * account id) — otherwise every instance would see the same
 * `oauth_state_id` on return and race to resume it.
 */
import { useCallback, useEffect, useState } from "react";
import { usePlaidLink } from "react-plaid-link";
import { Landmark, Link2, TrendingUp } from "lucide-react";
import type { PlaidLinkKind } from "@/server/plaid/adapter";
import { createPlaidLinkTokenAction, exchangePlaidPublicTokenAction } from "./accountActions";

const LINK_TOKEN_STORAGE_KEY = "plaid_link_token";
const ATTACH_ACCOUNT_ID_STORAGE_KEY = "plaid_link_attach_account_id";
const KIND_STORAGE_KEY = "plaid_link_kind";

function clearStoredLinkState(): void {
  window.localStorage.removeItem(LINK_TOKEN_STORAGE_KEY);
  window.localStorage.removeItem(ATTACH_ACCOUNT_ID_STORAGE_KEY);
  window.localStorage.removeItem(KIND_STORAGE_KEY);
}

/** Strips oauth_state_id from the URL so a later refresh doesn't try to resume an already-finished (or abandoned) flow. */
function clearOAuthStateFromUrl(): void {
  const url = new URL(window.location.href);
  if (url.searchParams.has("oauth_state_id")) {
    url.searchParams.delete("oauth_state_id");
    window.history.replaceState({}, "", url.toString());
  }
}

export function PlaidLinkButton({
  attachToAccount,
  kind = "bank",
}: {
  attachToAccount?: { id: string; name: string };
  /** "investment" links a brokerage (balance only) instead of a bank. */
  kind?: PlaidLinkKind;
}) {
  const [linkToken, setLinkToken] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [exchanging, setExchanging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Only set when this mount is resuming an OAuth redirect back from the
  // bank's own login page — passed to usePlaidLink so it completes the
  // existing flow instead of opening a fresh Link session.
  const [receivedRedirectUri, setReceivedRedirectUri] = useState<string | null>(null);

  const attachAccountId = attachToAccount?.id;

  const onSuccess = useCallback(
    (publicToken: string | null) => {
      if (!publicToken) return;
      setError(null);
      setExchanging(true);
      clearStoredLinkState();
      // On success this redirects server-side to /settings and never
      // resolves normally — .catch() only fires for a genuine failure.
      exchangePlaidPublicTokenAction(publicToken, attachAccountId, kind).catch((err) => {
        setExchanging(false);
        setError(err instanceof Error ? err.message : "Failed to finish connecting the account");
      });
    },
    [attachAccountId, kind],
  );

  const onExit = useCallback(() => {
    clearStoredLinkState();
    clearOAuthStateFromUrl();
  }, []);

  // Detect a return from an OAuth bank redirect on mount, scoped to the ONE
  // instance that actually started it (see this file's header).
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (!params.has("oauth_state_id")) return;

    const storedToken = window.localStorage.getItem(LINK_TOKEN_STORAGE_KEY);
    if (!storedToken) return; // nothing to resume (e.g. a stray/stale param)

    const storedAttachAccountId = window.localStorage.getItem(ATTACH_ACCOUNT_ID_STORAGE_KEY);
    const isMatch = attachAccountId ? storedAttachAccountId === attachAccountId : !storedAttachAccountId;
    if (!isMatch) return;
    // The bank and investment buttons share the generic slot; only the one that started the flow resumes it.
    if ((window.localStorage.getItem(KIND_STORAGE_KEY) ?? "bank") !== kind) return;

    // Reads browser-only state (URL + localStorage), so it can only run after mount; deferred
    // a tick so the state updates aren't made synchronously inside the effect body.
    const redirectUri = window.location.href;
    queueMicrotask(() => {
      setLinkToken(storedToken);
      setReceivedRedirectUri(redirectUri);
    });
  }, [attachAccountId, kind]);

  const { open, ready } = usePlaidLink({
    token: linkToken,
    onSuccess,
    onExit,
    ...(receivedRedirectUri ? { receivedRedirectUri } : {}),
  });

  // usePlaidLink's `open()` is a no-op until both a token is set and the
  // Plaid script/handler has finished initializing (`ready`) — open as soon
  // as both are true rather than requiring a second click. Also how the
  // OAuth-resume path above actually completes, once its token/redirect URI
  // are set.
  useEffect(() => {
    if (linkToken && ready) {
      open();
    }
  }, [linkToken, ready, open]);

  async function handleClick() {
    setError(null);
    setStarting(true);
    try {
      const { linkToken: token } = await createPlaidLinkTokenAction(kind);
      // Persisted so it survives a full-page redirect to an OAuth bank's own
      // login page and back (see this file's header).
      window.localStorage.setItem(LINK_TOKEN_STORAGE_KEY, token);
      window.localStorage.setItem(KIND_STORAGE_KEY, kind);
      if (attachAccountId) {
        window.localStorage.setItem(ATTACH_ACCOUNT_ID_STORAGE_KEY, attachAccountId);
      } else {
        window.localStorage.removeItem(ATTACH_ACCOUNT_ID_STORAGE_KEY);
      }
      setLinkToken(token);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to start bank connection");
    } finally {
      setStarting(false);
    }
  }

  const busy = starting || exchanging;

  if (attachToAccount) {
    // Compact inline variant for an existing account's row on the Settings
    // screen — see this component's doc comment.
    return (
      <div className="flex flex-col items-end gap-1">
        <button
          type="button"
          onClick={handleClick}
          disabled={busy}
          className="inline-flex items-center gap-1 btn btn-secondary btn-sm disabled:opacity-50"
        >
          <Link2 size={13} strokeWidth={2} />
          {exchanging ? "Connecting…" : starting ? "Starting…" : "Link to live sync"}
        </button>
        {error && (
          <p className="text-xs text-danger" role="alert">
            {error}
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        onClick={handleClick}
        disabled={busy}
        className={`btn ${kind === "investment" ? "btn-secondary" : "btn-primary"} self-start disabled:opacity-50`}
      >
        {kind === "investment" ? <TrendingUp size={16} strokeWidth={2} /> : <Landmark size={16} strokeWidth={2} />}
        {exchanging
          ? "Connecting…"
          : starting
            ? "Starting…"
            : kind === "investment"
              ? "Connect an investment account"
              : "Connect a bank account"}
      </button>
      {error && (
        <p className="text-sm text-danger" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
