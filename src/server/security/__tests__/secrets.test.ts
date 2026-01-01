import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { decryptSecret, encryptSecret, isEncryptedSecret } from "../secrets";

const KEY = "a".repeat(64);
let saved: string | undefined;

beforeEach(() => {
  saved = process.env.DATA_ENCRYPTION_KEY;
  process.env.DATA_ENCRYPTION_KEY = KEY;
});
afterEach(() => {
  if (saved === undefined) delete process.env.DATA_ENCRYPTION_KEY;
  else process.env.DATA_ENCRYPTION_KEY = saved;
});

describe("secrets at rest", () => {
  it("round-trips and never stores the plaintext", () => {
    const stored = encryptSecret("access-sandbox-123");
    expect(isEncryptedSecret(stored)).toBe(true);
    expect(stored).not.toContain("access-sandbox-123");
    expect(decryptSecret(stored)).toBe("access-sandbox-123");
  });
  it("uses a fresh IV each time", () => {
    expect(encryptSecret("same")).not.toBe(encryptSecret("same"));
  });
  it("passes a legacy plaintext token through unchanged", () => {
    expect(decryptSecret("access-production-legacy")).toBe("access-production-legacy");
  });
  it("rejects tampered ciphertext", () => {
    const stored = encryptSecret("token");
    const parts = stored.split(":");
    parts[4] = parts[4].replace(/.$/, parts[4].endsWith("0") ? "1" : "0");
    expect(() => decryptSecret(parts.join(":"))).toThrow();
  });
  it("fails clearly without a valid key", () => {
    delete process.env.DATA_ENCRYPTION_KEY;
    expect(() => encryptSecret("x")).toThrow(/DATA_ENCRYPTION_KEY/);
    process.env.DATA_ENCRYPTION_KEY = "short";
    expect(() => encryptSecret("x")).toThrow(/DATA_ENCRYPTION_KEY/);
  });
});
