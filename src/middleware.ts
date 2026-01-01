/**
 * Household login gate (docs/DESIGN.md §12 Auth). Runs in front of every
 * route except the ones excluded by `config.matcher` below (the login page
 * itself and the PWA's static assets), and redirects anything unauthenticated
 * to /login, preserving the originally-requested path so login can bounce
 * back to it.
 *
 * Note for future maintainers: Next.js 16 deprecated the `middleware.ts`
 * file convention in favor of `proxy.ts` (same behavior, renamed export).
 * This project intentionally keeps the legacy `middleware.ts` name/export
 * because the new `proxy.ts` convention always forces the Edge runtime and
 * does not allow opting into Node.js — and this file's cookie verification
 * depends on `node:crypto` (HMAC + timingSafeEqual) via
 * `@/server/auth/session`. `config.runtime` below explicitly pins the
 * legacy convention to the Node.js runtime so that dependency is never in
 * question, matching how Server Actions and pages already run.
 */
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { SESSION_COOKIE_NAME, verifySessionCookieValue } from "@/server/auth/session";

export function middleware(request: NextRequest) {
  const secret = process.env.AUTH_SESSION_SECRET;

  // Fail CLOSED: an unset/misconfigured session secret must never be
  // silently treated as "everyone is authenticated" for a financial app.
  let isValid = false;
  if (secret) {
    const sessionCookie = request.cookies.get(SESSION_COOKIE_NAME)?.value;
    isValid = verifySessionCookieValue(sessionCookie, secret);
  }

  if (isValid) {
    return NextResponse.next();
  }

  const loginUrl = new URL("/login", request.url);
  loginUrl.searchParams.set("from", request.nextUrl.pathname);
  return NextResponse.redirect(loginUrl);
}

export const config = {
  // Everything EXCEPT: the login page itself, Next.js internals, and this
  // app's actual PWA static assets (see src/app/manifest.ts and public/) —
  // apple-icon.png and favicon.ico are served from src/app/, the rest from
  // public/. Every other route (dashboard, /import, /receipts, /review,
  // /settings, ...) stays behind the gate.
  matcher: [
    "/((?!login|_next/static|_next/image|favicon.ico|apple-icon.png|manifest.webmanifest|sw.js|icon-192.png|icon-512.png|icon-512-maskable.png).*)",
  ],
  runtime: "nodejs",
};
