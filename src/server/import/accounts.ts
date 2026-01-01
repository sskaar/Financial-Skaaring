/**
 * Minimal Account creation/listing (docs/DESIGN.md §6 Account model). An account can be added by
 * hand here and linked to a live bank connection later, or created by Plaid Link directly
 * (src/app/settings/accountActions.ts). No account data is ever seeded: each household adds its
 * own.
 */
import { z } from "zod";
import { prisma } from "@/server/db";

export const CreateAccountInput = z.object({
  name: z.string().trim().min(1, "Account name is required"),
  institution: z
    .string()
    .trim()
    .optional()
    .transform((v) => (v && v.length > 0 ? v : undefined)),
});
export type CreateAccountInput = z.infer<typeof CreateAccountInput>;

export async function createAccount(input: unknown) {
  const parsed = CreateAccountInput.parse(input);
  return prisma.account.create({
    data: {
      name: parsed.name,
      institution: parsed.institution ?? null,
    },
  });
}

export async function listAccounts() {
  return prisma.account.findMany({ orderBy: { createdAt: "asc" } });
}
