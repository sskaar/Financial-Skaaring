"use server";

/**
 * Thin Server Action wrapper around the household session cookie (§12 Auth).
 * Credential/session logic itself lives in the pure, unit-tested
 * src/server/auth/session.ts — this file only reads the form, reads env
 * secrets, and drives cookies()/redirect().
 */
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import {
  SESSION_COOKIE_NAME,
  SESSION_MAX_AGE_SECONDS,
  createSessionCookieValue,
  verifyPassword,
} from "@/server/auth/session";

/**
 * Only redirect to a caller-supplied "from" path if it's genuinely a
 * same-site, root-relative path. "from" arrives via a URL query param (and
 * from there into this hidden form field), so it's untrusted input:
 * rejecting anything that doesn't start with a single "/" blocks an
 * open-redirect via a protocol-relative URL (e.g. "//evil.example.com").
 *
 * Browsers resolve a Location header per the WHATWG URL spec, which treats
 * "\" as equivalent to "/" for http/https URLs — so "/\evil.example.com" (or
 * "\/evil.example.com") is a protocol-relative redirect in disguise even
 * though it doesn't literally start with "//". Normalize backslashes to
 * forward slashes before validating so those variants are rejected too.
 */
function safeRedirectTarget(from: FormDataEntryValue | null): string {
  if (typeof from !== "string" || from.length === 0) return "/";
  const normalized = from.replace(/\\/g, "/");
  if (!normalized.startsWith("/") || normalized.startsWith("//")) return "/";
  return from;
}

export async function loginAction(formData: FormData): Promise<void> {
  const password = formData.get("password");
  const from = formData.get("from");

  const storedHash = process.env.AUTH_PASSWORD_HASH;
  if (!storedHash) {
    // Misconfiguration, not user input — throwing here is correct (per
    // CLAUDE.md: distinguish "external input we must never trust" from "our
    // own setup being wrong").
    throw new Error(
      "AUTH_PASSWORD_HASH is not set. Generate one with `npm run hash-password -- \"your-chosen-password\"` and add it to .env.",
    );
  }

  if (typeof password !== "string" || !verifyPassword(password, storedHash)) {
    // `redirect()` throws internally — deliberately called outside any
    // try/catch so that internal throw is never mistaken for our own error path.
    redirect("/login?error=1");
  }

  const secret = process.env.AUTH_SESSION_SECRET;
  if (!secret) {
    throw new Error(
      "AUTH_SESSION_SECRET is not set. Generate one with `npm run hash-password -- \"your-chosen-password\"` and add it to .env.",
    );
  }

  const token = createSessionCookieValue(secret);
  (await cookies()).set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    // NOT `secure: true`: this household app is reached over Tailscale,
    // whose traffic is already encrypted at the WireGuard network layer even
    // though the app itself only ever sees plain http:// (docs/DESIGN.md
    // §12/§16.3). A `secure: true` cookie would silently never be sent by
    // the browser back to the app under that real deployment.
    secure: false,
    path: "/",
    maxAge: SESSION_MAX_AGE_SECONDS,
  });

  redirect(safeRedirectTarget(from));
}
