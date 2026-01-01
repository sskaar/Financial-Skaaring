import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import type {
  createAccount as CreateAccountFn,
  listAccounts as ListAccountsFn,
} from "@/server/import/accounts";

let prisma: PrismaClient;
let createAccount: typeof CreateAccountFn;
let listAccounts: typeof ListAccountsFn;

beforeAll(async () => {
  process.env.DATABASE_URL = "file:./prisma/vitest-test.db";
  ({ prisma } = await import("@/server/db"));
  ({ createAccount, listAccounts } = await import("@/server/import/accounts"));
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("createAccount / listAccounts (minimal Account plumbing, §6)", () => {
  it("creates an account with the given name and institution", async () => {
    const account = await createAccount({ name: "Joint Checking", institution: "Example Bank" });
    expect(account.name).toBe("Joint Checking");
    expect(account.institution).toBe("Example Bank");
  });

  it("defaults institution to null when omitted", async () => {
    const account = await createAccount({ name: "Visa" });
    expect(account.institution).toBeNull();
  });

  it("rejects an empty name", async () => {
    await expect(createAccount({ name: "  " })).rejects.toThrow();
  });

  it("lists created accounts", async () => {
    // A globally-scoped exact count delta (`after.length === before.length + 1`)
    // is racy against Vitest's concurrent test files, which now (as of Phase
    // 5) ALSO create Account fixture rows in this same shared SQLite database
    // (see e.g. budget/__tests__/computeLineSpending.test.ts's makeAccount) —
    // a concurrent insert landing between `before` and `after` would flip
    // this assertion even though listAccounts() itself is correct. Use a
    // unique name + containment checks instead, which are correct regardless
    // of what other test files concurrently insert.
    const uniqueName = `Listed Account ${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const before = await listAccounts();
    expect(before.some((a) => a.name === uniqueName)).toBe(false);
    const created = await createAccount({ name: uniqueName });
    const after = await listAccounts();
    expect(after.some((a) => a.id === created.id)).toBe(true);
    expect(after.length).toBeGreaterThanOrEqual(before.length + 1);
  });
});
