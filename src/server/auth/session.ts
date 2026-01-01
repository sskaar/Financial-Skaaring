/**
 * Household login (docs/DESIGN.md §12 Auth) — a single shared household
 * credential, not a multi-user account system. Consistent with CLAUDE.md
 * golden rule 7 ("one shared budget, no per-person attribution anywhere"),
 * there is no Session table and no per-user rows: sessions are stateless,
 * HMAC-signed cookies that this module can create and verify without ever
 * touching the database.
 *
 * Pure and unit-testable on purpose: this file never reads `process.env`
 * itself (CLAUDE.md rule 6 — validate/guard everything that crosses a trust
 * boundary). Callers (Server Actions, middleware) read secrets from the
 * environment and pass them in as plain string parameters.
 */
import {
  randomBytes,
  scryptSync,
  createHmac,
  timingSafeEqual,
} from "node:crypto";

export const SESSION_COOKIE_NAME = "household_session";

// 400 days is the practical upper bound browsers honor for a `Set-Cookie`
// Max-Age (Chrome and others silently clamp anything larger). Chosen so the
// household is, in practice, never asked to log back in.
export const SESSION_MAX_AGE_SECONDS = 400 * 24 * 60 * 60;

/**
 * Hash a household password for storage in `AUTH_PASSWORD_HASH`.
 * Format: `${saltHex}:${derivedKeyHex}`, scrypt with a fresh random 16-byte
 * salt per hash (so re-running this on the same password yields a different
 * stored value, and two different passwords never collide on salt).
 */
export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const derivedKey = scryptSync(password, salt, 64);
  return `${salt.toString("hex")}:${derivedKey.toString("hex")}`;
}

/**
 * Verify a candidate password against a `hashPassword` output. Never throws
 * — a malformed/garbled `stored` value (e.g. hand-edited env var) is treated
 * as "does not match" rather than crashing the login action.
 */
export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split(":");
  if (parts.length !== 2) return false;
  const [saltHex, keyHex] = parts;
  if (!saltHex || !keyHex) return false;

  let salt: Buffer;
  let expectedKey: Buffer;
  try {
    salt = Buffer.from(saltHex, "hex");
    expectedKey = Buffer.from(keyHex, "hex");
  } catch {
    return false;
  }
  if (salt.length === 0 || expectedKey.length === 0) return false;

  const candidateKey = scryptSync(password, salt, expectedKey.length);

  // timingSafeEqual throws on unequal-length buffers rather than returning
  // false — guard explicitly instead of letting a length mismatch (e.g. a
  // truncated/corrupted stored hash) throw out of a security check.
  if (candidateKey.length !== expectedKey.length) return false;
  return timingSafeEqual(candidateKey, expectedKey);
}

interface SessionPayload {
  exp: number;
}

function base64urlEncode(input: string): string {
  return Buffer.from(input, "utf8").toString("base64url");
}

function base64urlDecodeToString(input: string): string {
  return Buffer.from(input, "base64url").toString("utf8");
}

function sign(payloadB64url: string, secret: string): string {
  return createHmac("sha256", secret).update(payloadB64url).digest("base64url");
}

/** Build a fresh, signed session cookie value, valid for SESSION_MAX_AGE_SECONDS from now. */
export function createSessionCookieValue(secret: string): string {
  const payload: SessionPayload = {
    exp: Math.floor(Date.now() / 1000) + SESSION_MAX_AGE_SECONDS,
  };
  const payloadB64url = base64urlEncode(JSON.stringify(payload));
  const sigB64url = sign(payloadB64url, secret);
  return `${payloadB64url}.${sigB64url}`;
}

/**
 * Verify an untrusted session cookie value. Treats `value` exactly like any
 * other external input that must never be trusted (CLAUDE.md rule 6): every
 * failure mode returns `false` rather than throwing.
 *
 * Ordering matters: the HMAC signature is recomputed and compared
 * (timing-safely) against the cookie's signature segment BEFORE the payload
 * segment is base64url-decoded or JSON-parsed. Only a cookie that already
 * carries a valid signature has its claimed payload trusted at all.
 */
export function verifySessionCookieValue(
  value: string | undefined,
  secret: string,
): boolean {
  try {
    if (!value) return false;

    const dotIndex = value.indexOf(".");
    if (dotIndex === -1) return false;

    const payloadB64url = value.slice(0, dotIndex);
    const sigB64url = value.slice(dotIndex + 1);
    if (!payloadB64url || !sigB64url) return false;

    const expectedSig = sign(payloadB64url, secret);

    const actualSigBuf = Buffer.from(sigB64url, "base64url");
    const expectedSigBuf = Buffer.from(expectedSig, "base64url");
    if (actualSigBuf.length !== expectedSigBuf.length) return false;
    if (!timingSafeEqual(actualSigBuf, expectedSigBuf)) return false;

    // Only decode/parse the payload once the signature above is confirmed valid.
    const parsed: unknown = JSON.parse(base64urlDecodeToString(payloadB64url));
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      !("exp" in parsed) ||
      typeof (parsed as { exp: unknown }).exp !== "number"
    ) {
      return false;
    }

    const { exp } = parsed as SessionPayload;
    const nowSeconds = Date.now() / 1000;
    if (exp < nowSeconds) return false;

    return true;
  } catch {
    return false;
  }
}
