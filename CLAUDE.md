# CLAUDE.md — Household Budgeting App

Standing instructions for any AI coding agent (or human contributor) working in this repo. The full
design lives in **`docs/DESIGN.md`**; this file is the short rulebook that points at it.

## What this is
A private, phone-first, AI-assisted budgeting app for a household that shares its money: a zero-based
budget, live bank sync through Plaid, receipts read into categorized line items, and categorization
that learns over time. It is self-hosted: one SQLite database, one shared login.

## Golden rules
1. **`docs/DESIGN.md` is the source of truth.** If code and spec disagree, the spec wins. If the spec is
   ambiguous or a decision is tagged **`OPEN`**, stop and ask.
2. **The data model in DESIGN.md §6 is authoritative.** Use its entity and field names everywhere.
3. **Money is always integer cents (`Int`).** Never use floats for money. Format for display only at the
   UI edge.
4. **Never store computed totals.** `spentCents` / `remainingCents` per budget line are always derived by
   query (DESIGN.md §10.2).
5. **Validate everything external with Zod** before use: Plaid responses, AI output, HTTP bodies. Never trust
   the shape of AI output.
6. **One shared budget. No per-person attribution** in the data model or UI.
7. **Determinism:** normalization and fingerprinting (DESIGN.md §7) are pure and deterministic. Month and
   day windows use one fixed timezone (`America/Chicago` by default; see DESIGN.md §14).

## Stack
TypeScript (strict) · Next.js App Router, built as a PWA · Node.js 20+ · Prisma + SQLite · Tailwind CSS ·
Zod · Vitest. Anthropic Claude API for receipt vision and categorization, behind the adapter in
`src/server/ai/`. Plaid for bank sync.

## Layout
```
src/server/import/          # normalize, fingerprint, money/date helpers, accounts (§7)
src/server/plaid/           # Plaid link + sync (§7.6)
src/server/receipts/        # vision extraction, line-item categorization, reconciliation (§8)
src/server/categorization/  # rules + history + AI fallback + confidence + learning (§9)
src/server/budget/          # zero-based engine, roll-forward, funds, income, trends (§10)
src/server/transactions/    # ledger queries and edits (§10.12)
src/server/subscriptions/   # recurring charges and detection (§10.11, §10.13)
src/server/ai/              # provider adapter returning Zod-validated objects (§11)
src/app/                    # PWA UI
prisma/schema.prisma        # the model from DESIGN §6
scripts/                    # backup, sync and ops helpers (§16)
```
Each server module is pure, unit-tested functions plus a thin route/action wrapper.

## Testing bar
- Every algorithm step in DESIGN.md §§7–10 has a Vitest unit test.
- Highest-priority targets: transaction dedup (§7) and budget math (§10).
- Before a change is done: `npm run typecheck` is clean and `npm test` passes.

## Commits
One concern per commit. Never commit `.env`, the SQLite database, receipt images or backups; keep
`.env.example` current.

## Highest-risk areas
- **Dedup across overlapping exports and pending→posted upgrades** (§7): re-importing must not create
  duplicates and must not drop genuinely distinct same-day transactions.
- **Receipt→transaction reconciliation** without double-counting (§8, §10.2).
