/**
 * CLI helper for generating the two AUTH_* env vars the household login
 * needs (docs/DESIGN.md §12 Auth).
 *
 * Usage:
 *   npm run hash-password -- "your-chosen-password"
 *
 * Run standalone via `tsx` (like prisma/seed.ts), not through Next's
 * bundler — hence the relative import below rather than the "@/" alias.
 */
import { randomBytes } from "node:crypto";
import { hashPassword } from "../src/server/auth/session";

const password = process.argv[2];

if (!password) {
  console.error('Usage: npm run hash-password -- "your-chosen-password"');
  process.exit(1);
}

if (password.length < 12) {
  console.error("Choose a password of at least 12 characters (a few unrelated words works well).");
  process.exit(1);
}

console.log(`AUTH_PASSWORD_HASH=${hashPassword(password)}`);

// AUTH_SESSION_SECRET only needs to be generated ONCE per deployment:
// regenerating it later invalidates every existing session cookie,
// logging the household out everywhere it's currently signed in.
// AUTH_PASSWORD_HASH, by contrast, is safe to regenerate any time you want
// to change the password.
console.log(`AUTH_SESSION_SECRET=${randomBytes(32).toString("hex")}`);
