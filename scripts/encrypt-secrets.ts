/**
 * Encrypts any Plaid access token still stored as plaintext (see
 * src/server/security/secrets.ts). Safe to re-run: tokens already encrypted are skipped.
 * Needs DATA_ENCRYPTION_KEY in .env.
 *
 *   npm run encrypt-secrets
 */
import "dotenv/config";
import { prisma } from "../src/server/db";
import { encryptSecret, isEncryptedSecret } from "../src/server/security/secrets";

async function main(): Promise<void> {
  const items = await prisma.plaidItem.findMany();
  let converted = 0;
  for (const item of items) {
    if (isEncryptedSecret(item.accessToken)) continue;
    await prisma.plaidItem.update({ where: { id: item.id }, data: { accessToken: encryptSecret(item.accessToken) } });
    converted += 1;
  }
  console.log(`[encrypt-secrets] ${converted} of ${items.length} access token(s) encrypted.`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
