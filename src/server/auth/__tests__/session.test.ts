import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SESSION_MAX_AGE_SECONDS,
  createSessionCookieValue,
  hashPassword,
  verifyPassword,
  verifySessionCookieValue,
} from "../session";

// Pure module — no DB/Prisma involved at all, unlike most of this repo's
// other __tests__ suites, so no beforeAll/DATABASE_URL wiring is needed here.

describe("hashPassword / verifyPassword", () => {
  it("round-trips: the right password verifies true", () => {
    const stored = hashPassword("correct horse battery staple");
    expect(verifyPassword("correct horse battery staple", stored)).toBe(true);
  });

  it("the wrong password verifies false", () => {
    const stored = hashPassword("correct horse battery staple");
    expect(verifyPassword("wrong password", stored)).toBe(false);
  });

  it("a garbage stored string returns false, not a throw", () => {
    expect(() => verifyPassword("anything", "not-a-valid-stored-hash")).not.toThrow();
    expect(verifyPassword("anything", "not-a-valid-stored-hash")).toBe(false);
    expect(verifyPassword("anything", "")).toBe(false);
    expect(verifyPassword("anything", "onlyonepart")).toBe(false);
    expect(verifyPassword("anything", "not:hex:either")).toBe(false);
    expect(verifyPassword("anything", "zz:zz")).toBe(false);
  });

  it("two hashes of the same password use different random salts", () => {
    const a = hashPassword("same password");
    const b = hashPassword("same password");
    expect(a).not.toBe(b);
    expect(verifyPassword("same password", a)).toBe(true);
    expect(verifyPassword("same password", b)).toBe(true);
  });
});

describe("createSessionCookieValue / verifySessionCookieValue", () => {
  const secret = "test-secret-do-not-use-in-prod";

  afterEach(() => {
    vi.useRealTimers();
  });

  it("round-trips with the real secret", () => {
    const token = createSessionCookieValue(secret);
    expect(verifySessionCookieValue(token, secret)).toBe(true);
  });

  it("fails verification with a different secret", () => {
    const token = createSessionCookieValue(secret);
    expect(verifySessionCookieValue(token, "a completely different secret")).toBe(false);
  });

  it("fails verification when the signature byte is tampered with", () => {
    const token = createSessionCookieValue(secret);
    const [payload, sig] = token.split(".");
    // Flip the first character of the signature to something else.
    const tamperedChar = sig[0] === "A" ? "B" : "A";
    const tamperedSig = tamperedChar + sig.slice(1);
    const tampered = `${payload}.${tamperedSig}`;
    expect(verifySessionCookieValue(tampered, secret)).toBe(false);
  });

  it("fails verification once the token has expired", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const token = createSessionCookieValue(secret);
    expect(verifySessionCookieValue(token, secret)).toBe(true);

    vi.setSystemTime(
      new Date(new Date("2026-01-01T00:00:00Z").getTime() + (SESSION_MAX_AGE_SECONDS + 1) * 1000),
    );
    expect(verifySessionCookieValue(token, secret)).toBe(false);
  });

  it("returns false (not a throw) for undefined or empty-string input", () => {
    expect(() => verifySessionCookieValue(undefined, secret)).not.toThrow();
    expect(verifySessionCookieValue(undefined, secret)).toBe(false);
    expect(() => verifySessionCookieValue("", secret)).not.toThrow();
    expect(verifySessionCookieValue("", secret)).toBe(false);
  });

  it("returns false for structurally malformed tokens", () => {
    expect(verifySessionCookieValue("no-dot-in-here", secret)).toBe(false);
    expect(verifySessionCookieValue(".", secret)).toBe(false);
    expect(verifySessionCookieValue("garbage.alsogarbage", secret)).toBe(false);
  });
});
