/**
 * Encryption at rest for stored secrets (the Plaid access tokens).
 *
 * A database file or backup that leaks should not hand over live bank connections,
 * so tokens are stored as AES-256-GCM ciphertext and decrypted only when a sync needs
 * one. The key lives in `.env` (`DATA_ENCRYPTION_KEY`, 64 hex chars) and never in the
 * database or its backups.
 *
 * Stored format: `enc:v1:<iv hex>:<auth tag hex>:<ciphertext hex>`. A value without the
 * `enc:v1:` prefix is a legacy plaintext token: `decryptSecret` passes it through so a
 * database written before this existed keeps working until `npm run encrypt-secrets`
 * converts it.
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const PREFIX = "enc:v1:";

function loadKey(): Buffer {
  const hex = process.env.DATA_ENCRYPTION_KEY;
  if (!hex || !/^[0-9a-fA-F]{64}$/.test(hex)) {
    throw new Error(
      "DATA_ENCRYPTION_KEY is missing or not 64 hex characters. Generate one with " +
        "`node -e \"console.log(require('crypto').randomBytes(32).toString('hex'))\"` and add it to .env.",
    );
  }
  return Buffer.from(hex, "hex");
}

export function isEncryptedSecret(value: string): boolean {
  return value.startsWith(PREFIX);
}

export function encryptSecret(plaintext: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", loadKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return `${PREFIX}${iv.toString("hex")}:${cipher.getAuthTag().toString("hex")}:${ciphertext.toString("hex")}`;
}

/** Decrypts a stored secret; a legacy plaintext value is returned unchanged. */
export function decryptSecret(stored: string): string {
  if (!isEncryptedSecret(stored)) return stored;
  const [ivHex, tagHex, dataHex] = stored.slice(PREFIX.length).split(":");
  if (!ivHex || !tagHex || !dataHex) throw new Error("Malformed encrypted secret.");
  const decipher = createDecipheriv("aes-256-gcm", loadKey(), Buffer.from(ivHex, "hex"));
  decipher.setAuthTag(Buffer.from(tagHex, "hex"));
  return Buffer.concat([decipher.update(Buffer.from(dataHex, "hex")), decipher.final()]).toString("utf8");
}
