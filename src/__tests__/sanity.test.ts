import { describe, expect, it } from "vitest";
import { scaffoldSanityValue } from "@/lib/scaffold-sanity";

/**
 * Scaffold sanity check (Phase 0).
 *
 * This test does not exercise any product/business logic — Phases 1+
 * (import/dedup, receipts, categorization, budget engine) haven't started
 * yet per CLAUDE.md. Its only job is to prove:
 *   1. The Vitest harness runs and reports results.
 *   2. TypeScript's "@/*" -> "./src/*" path alias resolves under Vitest.
 *
 * Delete or replace once real unit tests exist for docs/DESIGN.md §§7-10.
 */
describe("scaffold sanity check", () => {
  it("runs assertions via the Vitest harness", () => {
    expect(1 + 1).toBe(2);
  });

  it("resolves the '@/*' path alias to src/*", () => {
    expect(scaffoldSanityValue).toBe(42);
  });
});
