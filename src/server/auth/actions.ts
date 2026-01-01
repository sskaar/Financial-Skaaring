"use server";

/**
 * Thin Server Action wrapper around the household session cookie (§12 Auth).
 * No business logic here beyond clearing the cookie — session
 * creation/verification itself lives in the pure, unit-tested ./session.ts.
 */
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { SESSION_COOKIE_NAME } from "./session";

export async function logoutAction(): Promise<void> {
  (await cookies()).delete(SESSION_COOKIE_NAME);

  // `redirect()` throws internally — deliberately called outside any
  // try/catch so that internal throw is never mistaken for (and swallowed
  // as) an error from this action.
  redirect("/login");
}
