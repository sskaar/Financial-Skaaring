# Household Budgeting App — Design & Build Specification

> **Purpose of this document.** This is the authoritative spec for building an AI-driven
> household budgeting app. It is written to be executed by AI coding agents (Claude Code,
> Cursor, Copilot, etc.). Requirements are explicit and testable. When a decision is left
> open, it is marked **`OPEN`**. When a default has been assumed, it is marked **`ASSUMPTION`**.
> Do not invent behavior that contradicts this document; if a conflict is found, stop and ask.

---

## 0. How an AI coding agent should use this document

1. Read Sections 1–4 (goals, glossary, stack, architecture) before writing any code.
2. Implement in the phase order defined in Section 13. Do not start a phase until the
   previous phase's **Acceptance Criteria** all pass.
3. Treat Section 6 (Data Model) as the single source of truth for schema. All other sections
   reference these entity/field names verbatim.
4. Follow Section 14 (Conventions) for naming, structure, testing, and commits.
5. Every algorithm in Sections 7–10 has numbered steps. Implement them step-for-step and
   write a unit test per numbered step where a test is indicated.
6. Prefer clarity over cleverness. This is a small self-hosted app, not a high-scale SaaS.

---

## 1. Product overview

### 1.1 What we are building
A private, AI-driven budgeting app for a household of two people who share their money, that:
- **Sets and maintains a budget** using the zero-based / EveryDollar method.
- **Tracks spending** by syncing bank and card transactions through Plaid.
- **Reads receipts** via AI vision, breaking each receipt into individual line items and
  categorizing each item (so a single Grocer purchase splits across Groceries, Body Care, etc.).
- **Learns** how the household categorizes spending and automates it over time, surfacing only
  low-confidence or novel items for review.

### 1.2 Core principles (non-negotiable)
- **One shared budget.** The two people are treated as a single financial unit. There is **no
  "who spent it" attribution** anywhere in the data model or UI. All accounts feed one pool.
- **Automated first, reviewable always.** The system should categorize and reconcile
  automatically with confidence scoring, but every decision must be visible and one-tap
  correctable by the user.
- **Privacy by default.** Financial data stays local (see Section 12). Only the minimum data
  required for a single AI call leaves the device, and only to the configured model provider.
- **Roll forward, don't rebuild.** A new month starts as a clone of the previous month's budget;
  the user confirms/adjusts rather than rebuilding from scratch.

### 1.3 Users
- Two adults, shared access, equal permissions. Phone-first usage (both phones), with a desktop
  "check on it" view. No role hierarchy, no multi-tenant concerns: one install serves one household.

---

## 2. Glossary (domain language — use these exact terms in code)

| Term | Definition |
|---|---|
| **Transaction** | A single money movement synced from a bank or card (debit or credit). |
| **ImportBatch** | One sync run for an account. Records source, timestamp, and insert/duplicate/update counts. |
| **Fingerprint** | Deterministic hash used to detect duplicate transactions across overlapping syncs. |
| **Pending / Posted** | A transaction's settlement state. Pending rows are provisional and get upgraded to posted. |
| **Receipt** | A scanned/photographed store receipt processed by AI vision. |
| **ReceiptLineItem** | One purchased item on a receipt (name, qty, unit price, line total, item category). |
| **Reconciliation** | Linking a Receipt to the single bank Transaction that paid for it. |
| **ItemCategory** | Fine-grained category for a line item (e.g., Produce, Snacks, Body Care). |
| **BudgetLine** | An EveryDollar budget line (e.g., Food/Groceries) that spending rolls up into. |
| **BudgetGroup** | A grouping of budget lines (e.g., Food, Housing, Transportation). |
| **BudgetMonth** | The complete zero-based budget for one calendar month. |
| **SinkingFund** | A budget line that accumulates a balance across months (car repair, Christmas, etc.). |
| **CategorizationRule** | A learned mapping (merchant/keyword → ItemCategory/BudgetLine) with a hit count. |
| **Income / Paycheck** | Expected and actual money coming in; the household has two paychecks. |
| **Confidence** | 0.0–1.0 score attached to any AI/rule-based categorization decision. |
| **Review Queue** | The UI list of items needing human confirmation, sorted lowest-confidence first. |

---

## 3. Technology stack (pinned)

| Concern | Choice | Notes |
|---|---|---|
| Language | **TypeScript** (strict mode) | One language end-to-end. |
| Framework | **Next.js 15+ (App Router)** built as a **PWA** | Phone UI + desktop view + backend API routes in one project. Installable to home screen; camera access for receipts. |
| Runtime | **Node.js 22 LTS** | |
| Database | **SQLite** via **Prisma ORM** | Perfect for home-hosted single-household use. Migratable to Postgres later with no model changes. |
| AI provider | **Anthropic Claude API** | Vision for receipts; structured tool/JSON output for extraction + categorization. Provider abstracted behind an interface (Section 11) so it can be swapped. |
| Styling | **Tailwind CSS** | Fast, mobile-first. |
| State/data fetching | **TanStack Query** (client) + server actions/route handlers | |
| PWA | `next-pwa` or manual service worker | Offline shell + installability. Do **not** cache financial API responses offline in v1. |
| Validation | **Zod** | Validate all inputs, all AI outputs, all Plaid responses. |
| Testing | **Vitest** (unit) + **Playwright** (e2e, later phase) | |
| Hosting | **Home machine + Tailscale** (`ASSUMPTION`) | Private mesh network; both phones reach the app from anywhere with nothing exposed publicly. Upgradeable to a VPS/Vercel + Postgres if remote-always is later required. |

> **`OPEN`**: Hosting is assumed home+Tailscale. If the household later wants 24/7 availability
> independent of a home machine being on, revisit with a small VPS + Postgres. No schema change required.

---

## 4. System architecture

```
┌──────────────────────────────────────────────────────────────┐
│  PWA (Next.js, phone-first)                                    │
│  Screens: Dashboard · Review Queue · Receipt Capture ·         │
│           Transactions · Budget Builder · Import               │
└───────────────┬────────────────────────────────────────────────┘
                │ HTTPS (over Tailscale)
┌───────────────▼────────────────────────────────────────────────┐
│  Next.js server (route handlers / server actions)              │
│  ┌─────────────┐  ┌──────────────┐  ┌───────────────────────┐  │
│  │ Import +    │  │ Receipt      │  │ Categorization engine │  │
│  │ Dedup       │  │ pipeline     │  │ (rules + AI + conf.)  │  │
│  └─────────────┘  └──────────────┘  └───────────────────────┘  │
│  ┌─────────────┐  ┌──────────────┐                             │
│  │ Budget      │  │ AI provider  │─────────► Claude API        │
│  │ engine      │  │ adapter      │                             │
│  └─────────────┘  └──────────────┘                             │
└───────────────┬────────────────────────────────────────────────┘
                │ Prisma
        ┌───────▼────────┐
        │ SQLite (local) │
        └────────────────┘
```

Server-side modules (each is a folder under `src/server/`):
- `import/` — description normalization, fingerprinting, money and date helpers, account creation.
- `plaid/` — bank linking and the scheduled sync with its dedup and pending↔posted handling.
- `receipts/` — image intake, AI extraction, line-item categorization, transaction reconciliation.
- `categorization/` — rule lookup, AI fallback, confidence scoring, rule learning.
- `budget/` — zero-based budget engine, month roll-forward, sinking funds, income planning.
- `ai/` — provider adapter + typed prompt functions returning Zod-validated objects.

---

## 5. Bank transaction input

Transactions arrive from Plaid's `/transactions/sync` endpoint (Section 7.6). Plaid supplies a structured record
per transaction: an id, the account, a date, a signed decimal amount, a pending flag, and a noisy description.
It does **not** supply a running balance or a stable cross-institution identity, which is why dedup relies on a
fingerprint (Section 7.3). Descriptions look like this:

```
16123 POS DDA PREAUTH EXAMPLEGAMES.COM SEATTLE WA 00000000 13XLBAG0EVQ9  (Pending)
POS PURCHASE GROCER #1234 SAN DIEGO CA 00000000 AB12CD34EF56
ELECTRONIC DEPOSIT EXAMPLE EMPLOYER
```

Field notes that drive normalization:
- The description is noisy: it may contain a leading terminal ID, `POS DDA PREAUTH`, merchant, city/state, masked
  digits (`00000000`), an auth/reference code (`13XLBAG0EVQ9`), and a pending marker.
- Amounts are converted to **integer cents** at the boundary and signed as **negative for debits**, positive for
  credits (Plaid's own sign is the opposite; see 7.6).
- Pending rows have no running balance; posted rows may.

---

---

## 6. Data model (source of truth)

Prisma schema. Money is always stored as **integer cents** (`Int`) to avoid float errors.
Dates are stored as ISO `DateTime`. Enums are lowercase snake in the DB.

```prisma
// schema.prisma

generator client { provider = "prisma-client-js" }
datasource db { provider = "sqlite"; url = env("DATABASE_URL") }

model Account {
  id            String        @id @default(cuid())
  name          String        // "Joint Checking", "Visa", etc.
  institution   String?
  plaidType     String?       // Plaid's account type ("depository"|"credit"|"loan"|...), set each sync (Section 10.10)
  plaidSubtype  String?
  transactions  Transaction[]
  importBatches ImportBatch[]
  balanceSnapshots BalanceSnapshot[]
  createdAt     DateTime      @default(now())
}

model BalanceSnapshot {                  // one SIGNED balance per account per day (Section 10.10)
  id           String   @id @default(cuid())
  account      Account  @relation(fields: [accountId], references: [id])
  accountId    String
  day          String   // "YYYY-MM-DD" in America/Chicago
  balanceCents Int      // signed: money owed on a card/loan is negative
  capturedAt   DateTime @default(now())
  @@unique([accountId, day])
  @@index([day])
}

model ImportBatch {
  id            String        @id @default(cuid())
  account       Account       @relation(fields: [accountId], references: [id])
  accountId     String
  fileName      String
  rowCount      Int
  insertedCount Int
  duplicateCount Int
  upgradedCount Int           // pending rows upgraded to posted
  importedAt    DateTime      @default(now())
  transactions  Transaction[]
}

model Transaction {
  id              String       @id @default(cuid())
  account         Account      @relation(fields: [accountId], references: [id])
  accountId       String
  importBatch     ImportBatch  @relation(fields: [importBatchId], references: [id])
  importBatchId   String

  postedDate      DateTime     // parsed from Date
  rawDescription  String       // original, untouched
  normalizedDesc  String       // cleaned merchant string (Section 7.2)
  merchant        String?      // best-effort extracted merchant name
  amountCents     Int          // signed; negative = debit
  balanceCents    Int?         // null for pending
  status          String       // "pending" | "posted"
  fingerprint     String       // Section 7.3
  checkNumber     String?

  // categorization (transaction-level; overridden by receipt line items if reconciled)
  budgetLineId    String?
  budgetLine      BudgetLine?  @relation(fields: [budgetLineId], references: [id])
  itemCategoryId  String?
  itemCategory    ItemCategory? @relation(fields: [itemCategoryId], references: [id])
  confidence      Float?       // 0..1
  categorizedBy   String?      // "rule" | "history" | "ai" | "user" | "deposit" | "transfer" | "placeholder" (§9.5, §9.6, §10.9)
  reviewed        Boolean      @default(false)
  skippedAt       DateTime?    // set when skipped in the card review; the Review Queue sorts skipped items last (§9.3)
  recoupCents     Int          @default(0) // money from this charge that came back elsewhere; only the difference counts as spending (§10.2)
  countsTowardMonth DateTime?  // UTC midnight on the 1st of the budget month this counts toward when that isn't the month it posted (rent paid Oct 28 for November); null = the month it posted (§10.2)
  note            String?      // the household's own free-text note (Transactions detail, §10.12); never read by categorization or dedup

  receipt         Receipt?     // reconciled receipt, if any

  createdAt       DateTime     @default(now())

  @@unique([accountId, fingerprint])
  @@index([postedDate])
  @@index([status])
}

model Receipt {
  id             String            @id @default(cuid())
  imagePath      String            // stored file path (local)
  merchant       String?
  purchaseDate   DateTime?
  subtotalCents  Int?
  taxCents       Int?
  tipCents       Int?
  totalCents     Int?
  status         String            // "unprocessed" | "extracted" | "reconciled" | "unmatched"
  transaction    Transaction?      @relation(fields: [transactionId], references: [id])
  transactionId  String?           @unique
  lineItems      ReceiptLineItem[]
  createdAt      DateTime          @default(now())
}

model ReceiptLineItem {
  id             String        @id @default(cuid())
  receipt        Receipt       @relation(fields: [receiptId], references: [id])
  receiptId      String
  name           String
  quantity       Float         @default(1)
  unitPriceCents Int?
  lineTotalCents Int
  itemCategory   ItemCategory? @relation(fields: [itemCategoryId], references: [id])
  itemCategoryId String?
  budgetLine     BudgetLine?   @relation(fields: [budgetLineId], references: [id])
  budgetLineId   String?
  confidence     Float?
  categorizedBy  String?       // "rule" | "history" | "ai" | "user"
  reviewed       Boolean       @default(false)
}

// ---- Two-level category system ----

model ItemCategory {                    // fine-grained: Produce, Snacks, Body Care...
  id           String   @id @default(cuid())
  name         String   @unique
  budgetLine   BudgetLine @relation(fields: [budgetLineId], references: [id])
  budgetLineId String   // default roll-up target
  lineItems    ReceiptLineItem[]
  transactions Transaction[]
}

model BudgetGroup {                      // EveryDollar group: Food, Housing...
  id        String       @id @default(cuid())
  name      String
  sortOrder Int          @default(0)
  budgetMonth BudgetMonth @relation(fields: [budgetMonthId], references: [id])
  budgetMonthId String
  lines     BudgetLine[]
}

model BudgetLine {                       // EveryDollar line: Groceries, Rent...
  id             String       @id @default(cuid())
  group          BudgetGroup  @relation(fields: [groupId], references: [id])
  groupId        String
  name           String
  plannedCents   Int          @default(0)
  isSinkingFund  Boolean      @default(false)
  sinkingBalanceCents Int     @default(0)   // carried across months if sinking fund
  icon           String?                   // lucide icon key (§10.x Funds), e.g. "gift", "dog" -- null for non-fund lines
  targetCents    Int?                       // Fund goal amount (§10.x); null = no goal set
  isSavingsPool  Boolean      @default(false) // the one household-wide "Savings Pool" line (§10.x) -- a specialization of isSinkingFund, not a replacement for it
  sortOrder      Int          @default(0)
  itemCategories ItemCategory[]
  lineItems      ReceiptLineItem[]
  transactions   Transaction[]
  // spentCents is computed at query time = sum of assigned txns/line items in the month
}

model BudgetMonth {
  id         String        @id @default(cuid())
  year       Int
  month      Int           // 1..12
  groups     BudgetGroup[]
  incomes    Income[]
  status     String        // "draft" | "confirmed"
  createdAt  DateTime      @default(now())
  @@unique([year, month])
}

model Income {
  id            String      @id @default(cuid())
  budgetMonth   BudgetMonth @relation(fields: [budgetMonthId], references: [id])
  budgetMonthId String
  source        String      // "Paycheck A", "Paycheck B", etc.
  expectedCents Int
  expectedDate  DateTime?
  actualCents   Int?        // filled when the deposit is detected/confirmed
  receivedDate  DateTime?
  isExtra       Boolean     @default(false) // one-off pay added by hand from the calendar (bonus, 3rd paycheck); not in the plan, so not rolled forward
}

model CategorizationRule {
  id             String   @id @default(cuid())
  matchType      String   // "merchant_exact" | "merchant_contains" | "keyword"
  pattern        String   // normalized merchant or keyword
  itemCategoryId String?
  budgetLineId   String?
  hitCount       Int      @default(0)
  lastUsedAt     DateTime?
  createdAt      DateTime @default(now())
  @@index([matchType, pattern])
}

model ChargeWatch {                      // "Alert if charged again" (Section 10.7)
  id                  String    @id @default(cuid())
  pattern             String    @unique   // uppercase fragment matched against Transaction.normalizedDesc
  label               String              // what the alert calls it
  sinceDate           DateTime            // the flagged charge's date; only later charges alert
  acknowledgedThrough DateTime?           // charges dated up to here have been dismissed
  createdAt           DateTime  @default(now())
}

model Subscription {                     // recurring charges (Section 10.11)
  id             String   @id @default(cuid())
  name           String
  amountCents    Int
  intervalMonths Int                     // 1 | 3 | 6 | 12
  anchorDate     DateTime                // a real charge date; renewals repeat its day of month
  status         String   @default("active")   // "active" | "paused"
  matchPattern   String?                 // uppercase statement-text fragment, to show the last real charge
  note           String?                 // how to cancel
  createdAt      DateTime @default(now())
}

model RecurringDismissal {               // "Not a subscription" (Section 10.13)
  id        String   @id @default(cuid())
  pattern   String   @unique             // uppercase normalizedDesc the detector will no longer suggest
  createdAt DateTime @default(now())
}

model AiUsageLog {                       // one row per AI call, for cost visibility (Section 11.1)
  id           String   @id @default(cuid())
  operation    String   // "categorizeItem" | "extractReceipt"
  model        String
  inputTokens  Int
  outputTokens Int
  occurredAt   DateTime @default(now())
  @@index([occurredAt])
}
```

> **Computed values are never stored** where they can drift: `spentCents` and `remainingCents`
> per budget line are computed by query (sum of assigned transactions + reconciled receipt line
> items dated within the month). This prevents the classic budgeting-app bug where a stored total
> desyncs from its transactions.

---

## 7. Transaction sync & deduplication

This is the highest-risk subsystem. Overlapping syncs will redeliver transactions, and pending rows **will**
reappear later as posted rows with a changed description, date, and amount. The sync must handle both without
dropping genuinely distinct transactions.

### 7.1 Accounts
An `Account` is added by hand in Settings (a name and an optional institution) or created by Plaid Link, one per
account the bank returns. No accounts are ever seeded. A hand-added account can be linked to a live connection
afterwards, which keeps its history and attaches the connection to the same `Account.id`.

### 7.2 Description normalization (`normalizeDescription`)
Produces a stable merchant string used for fingerprinting and rule matching. Steps:
1. Uppercase; collapse repeated whitespace to single spaces; trim.
2. Remove the trailing/inline `(PENDING)` token.
3. Remove known noise tokens: `POS`, `DDA`, `PREAUTH`, leading terminal IDs (`^\d{3,6}\s`), `PURCHASE`, `AUTH`.
4. Remove masked digit runs (`\b0{4,}\b`) and standalone reference/auth codes matching `\b[A-Z0-9]{10,}\b`.
5. Remove trailing city/state patterns only for merchant extraction (keep them out of `merchant`, but they may remain in `normalizedDesc` if removal is ambiguous).
6. Result → `normalizedDesc`. A best-effort `merchant` is the first 1–4 meaningful tokens (e.g., `STEAMGAMES.COM`).

> Write a unit test table with real-world messy descriptions, including the Steam example, both
> its pending and posted forms, asserting they normalize to the **same** `normalizedDesc`.

### 7.3 Fingerprint (`computeFingerprint`)
`fingerprint = sha256(accountId | postedDate(YYYY-MM-DD) | amountCents | normalizedDesc | balanceCents?)`

Rules:
- For **posted** rows, include `balanceCents` — this disambiguates two identical same-day purchases
  (their running balances differ).
- For **pending** rows, `balanceCents` is null; fingerprint excludes it. Pending fingerprints are
  therefore weaker and are treated as provisional (see 7.4).

### 7.4 Dedup rules
Applied to every synced row (the mechanics are in 7.6):
1. **Exact duplicate:** a transaction whose `(accountId, fingerprint)` already exists is skipped (`duplicateCount`).
2. **Same-identity collisions are counted, not dropped:** two genuinely distinct same-day, same-amount, same-merchant
   transactions without a running balance both survive; the Nth occurrence beyond what already exists is stored
   with a disambiguating fingerprint suffix.
3. **Pending→posted:** when a pending transaction settles, the existing row is updated in place (status, date,
   amount, fingerprint) and its categorization is preserved (`upgradedCount`).
4. Anything else is inserted (`insertedCount`). Each run writes an `ImportBatch` summary.

### 7.5 Acceptance criteria (Phase 2)
- Syncing the same data twice inserts 0 new rows the second time.
- A pending transaction that later settles results in **one** row with status `posted` (not two), and the original
  categorization is preserved.
- Two identical same-day purchases (same amount + merchant) are both kept.
- All monetary parsing is exact (integer cents); a fuzz test of random amounts round-trips.

### 7.6 Live bank connection (Plaid)

Transactions enter the system through a live bank connection, so the app stays in sync with real accounts
without manual exports. Everything downstream — categorization (Section 9), receipt
reconciliation (Section 8), income matching (10.3), budget math (Section 10) — is unchanged: all of
it already operates on the `Transaction` table regardless of how a row got there.

**Why polling, not webhooks.** Plaid's real-time option is a webhook — Plaid calls back into your
server when new data is ready — which requires a public HTTPS endpoint. That's incompatible with
Section 12's "nothing is published to the public internet" rule (this app is Tailscale-only). Instead,
a scheduled task (matching the pattern already used for Section 16.5's daily backup) periodically
calls Plaid's `/transactions/sync` endpoint — outbound-only, no inbound exposure needed. This trades
true real-time for "usually within an hour," which is an acceptable tradeoff for a household budget
(most banks themselves only refresh a few times a day internally).

**Running it on a schedule.** Until the task is registered nothing syncs by itself: new transactions
arrive only when someone taps **Sync now**. `scripts/register-plaid-sync-task.ps1` (run once, no admin needed) registers an hourly Windows Scheduled Task, `BudgetingAppPlaidSync`, built like
the keep-alive task of §16.2: an Interactive-logon principal with a repeating time trigger, launched
windowless through `scripts/plaid-sync-silent.vbs`. Each run appends to `logs/plaid-sync.log` (the task is
windowless, so a failed sync would otherwise leave no trace). Syncs are idempotent, so overlapping a
manual **Sync now** with a scheduled run is harmless.

**Data model additions (Section 6):**
```prisma
model PlaidItem {
  id              String    @id @default(cuid())
  plaidItemId     String    @unique // Plaid's own item_id
  accessToken     String    // sensitive — server-only, never sent to the client
  institutionName String?
  syncCursor      String?   // /transactions/sync's cursor, for incremental pulls
  lastSyncedAt    DateTime?
  createdAt       DateTime  @default(now())
  accounts        Account[]
}
```
`Account` gains `plaidItemId`/`plaidAccountId` (Plaid's per-account id within the Item, `@unique`),
`currentBalanceCents`/`balanceUpdatedAt` (refreshed each sync — this is what makes the dashboard
"accurately reflect the value in the bank account," not just have correct transactions).
`Transaction` gains `plaidTransactionId` (`@unique`, null for rows that did not come from Plaid).

**Sign convention.** Plaid represents a debit (money leaving) as a **positive** amount and a credit
(money coming in) as **negative** — the opposite of this app's own convention (Section 6: `amountCents`
"signed; negative = debit"). Every Plaid amount must be negated on the way in. Get this wrong and every
spending number in the app inverts silently — this is the single highest-risk line of code in this
feature and needs its own explicit unit tests for both a debit and a credit.

**Dedup — two layers, matching Section 7's existing highest-risk-subsystem rigor:**
1. `plaidTransactionId` uniqueness — an exact-match check that makes re-syncing the same Plaid data
   idempotent (Plaid's `/transactions/sync` cursor can, per Plaid's own docs, occasionally redeliver
   an already-seen transaction).
2. The **same** `computeFingerprint`/`normalizeDescription` functions Section 7.3 already defines,
   reused byte-for-byte for Plaid-sourced rows (with `balanceCents` null — Plaid doesn't provide a
   running per-transaction balance, so a Plaid transaction's fingerprint is a "weak" one, same
   category as a pending row per 7.3). Being permanently weak, a Plaid fingerprint can collide
   with another genuinely distinct same-day/-amount/-merchant transaction on the same account — the
   sync job resolves this with the count-aware rule of 7.4: a memoized per-run count of
   how many rows already represent a given identity, compared against a per-run occurrence index, so
   the Nth colliding occurrence beyond what already existed gets a disambiguating stored-fingerprint
   suffix instead of being dropped as a false duplicate. `removed` entries are processed *before*
   `added`/`modified` each sync, because some institutions represent a pending→posted transition as a
   same-page `removed: [oldId]` + `added: [newId]` pair rather than a single `modified` entry — added
   for that new id must not find the not-yet-deleted old pending row's still-live fingerprint.
   Linking a Plaid connection normally creates a new Account per Plaid account; Settings also offers an
   explicit "Link to live sync" action on an account added by hand, which attaches the connection to that
   Account's `id` instead of creating a new one (a deliberate user choice, not automatic name/institution
   matching — Plaid's own account name routinely differs from whatever the household called the account, so
   guessing risks silently merging two different real accounts).

**ImportBatch reuse.** Rather than adding a new "how did this batch of transactions arrive" concept,
each Plaid sync run creates an ordinary `ImportBatch` row (`fileName` like `"Plaid sync — Example Bank"`),
with insertedCount/duplicateCount/upgradedCount bookkeeping.

**Categorization.** New Plaid-sourced transactions are categorized by calling the existing
`categorizeNewTransactions` (Section 9) on the sync's newly-inserted ids, a seam that lives one layer above the pure dedup algorithm so that
algorithm stays deterministic and free of network calls.

**Removed/modified transactions.** Plaid's sync response can report a transaction as modified (e.g. a
pending amount corrected) or removed (e.g. a pending transaction that never posted). Modified rows are
updated in place, preserving any existing categorization — mirroring 7.4 step 6's pending→posted
upgrade. A removed transaction is deleted UNLESS it's already reconciled to a `Receipt` (Section 8),
in which case it's left alone and logged — never silently destroy a household's own reconciliation work
to satisfy an upstream correction.

---

## 8. Receipt pipeline

Goal: turn a photo into categorized line items and attach them to the matching bank transaction so
one store charge splits across multiple budget lines.

### 8.1 Steps (`processReceipt`)
1. **Intake:** user captures/uploads an image (phone camera). Store the file locally; create a
   `Receipt` with status `unprocessed`. Intake returns as soon as the photo is saved and **queues** the
   receipt: steps 2-4 run in the **background** (`src/server/receipts/processingQueue.ts`), so the
   household can scan another receipt immediately instead of waiting a minute or more. At most 3 run at
   once, a receipt is never processed twice concurrently, and the receipts list refreshes itself until
   they finish. The queue is in memory, so a restart can strand a receipt mid-pipeline: one that is
   `unprocessed`/`extracted`, older than 5 minutes and not being worked on is shown as **stalled**, and
   **Retry** resumes it from where it stopped (an `extracted` receipt only categorizes its still-uncategorized
   lines and reconciles; it never re-extracts, which would duplicate every line item).
2. **Extraction (AI vision):** send the image to the AI adapter (Section 11) with a structured schema.
   Extract: merchant, purchaseDate, each line item (name, quantity, unitPrice, lineTotal), subtotal,
   tax, tip, total. Validate with Zod. Set status `extracted`.
3. **Line-item categorization:** for each `ReceiptLineItem`, run the categorization engine (Section 9)
   to assign `itemCategory` (fine) and its roll-up `budgetLine`, with a confidence score.
4. **Reconciliation:** find the bank `Transaction` that paid for this receipt — match on:
   - amount: exact match on `abs(transaction.amountCents) === receipt.totalCents` preferred; otherwise
     still match when `abs(transaction.amountCents)` is up to 25% higher than `receipt.totalCents`
     (covers a tip written in after the receipt printed — the common real-world case). Anything beyond
     that band is not treated as a match. (Resolved from `OPEN` — see §15 item 6.)
   - date: within a ±3-day window,
   - merchant: fuzzy match `receipt.merchant` to `transaction.merchant`/`normalizedDesc`.
   On a confident single match → link (`Receipt.transactionId`), set status `reconciled`. On zero or
   multiple matches → status `unmatched`, surface in Review Queue for manual linking.
   The manual-link picker ranks **every** unlinked charge (never deposits, never one already linked to a
   different receipt) by likelihood: store and amount match, then amount only, then store only, then the rest;
   the purchase date (when known) breaks ties. It must not depend on the receipt having a date — a receipt with
   none used to be offered only the 50 newest transactions and could never reach an older charge.
5. **Spending source of truth:** when a receipt is `reconciled`, that transaction's spending is
   represented by its **receipt line items** (split across budget lines), not the transaction's single
   `budgetLineId`. Query logic in Section 10.2 must respect this precedence.

### 8.1a Deleting a receipt
A receipt can be deleted from its own page (**Delete receipt**, behind a confirmation step, since there is no
undo in the app). Deletion removes the stored photo, every `ReceiptLineItem`, and the `Receipt`
(`src/server/receipts/deleteReceipt.ts`). It does **not** touch the bank `Transaction` the receipt was linked to
(a real bank record): once the receipt is gone, that transaction counts as one purchase in its own category
again instead of being split by line items (§10.2's precedence needs a receipt to take precedence), and the
confirmation says so. It does not touch any `CategorizationRule` learned from the receipt's items. It is
refused while the receipt is still being processed in the background (§8.1 step 1), which would race the
pipeline; the button is hidden then too.

### 8.2 Tax/tip handling
- The sum of line items usually will **not** equal the receipt total (tax, tip, rounding).
- Store `taxCents`/`tipCents` separately. `ASSUMPTION`: distribute tax proportionally across line
  items' budget lines for reporting **OR** assign all tax to a dedicated `Food/Tax`-style line.
  Default: **proportional distribution**, computed at report time, not stored. Mark **`OPEN`** for the
  user to confirm preference.
- Reconciliation amount comparison uses `receipt.totalCents` (tax/tip included), since that's what
  the bank charged.

### 8.3 Acceptance criteria (Phase 4)
- A grocery receipt with mixed items produces one `Receipt` + N `ReceiptLineItem`s, each with a
  category and confidence.
- The receipt links to exactly one transaction when amounts/date/merchant align.
- After reconciliation, the store's charge appears split across the correct budget lines in reports.
- Sum of line items + tax + tip equals the reconciled transaction amount within tolerance; mismatches
  beyond tolerance are flagged, not silently accepted.

---

## 9. Categorization engine (the learning loop)

Every categorizable item (a Transaction with no receipt, or a ReceiptLineItem) is assigned an
`itemCategory` + `budgetLine` + `confidence` + `categorizedBy`.

### 9.1 Decision order (`categorize`)
1. **Rule lookup first.** Query `CategorizationRule` for the item's normalized merchant/keyword:
   - `merchant_exact` match → apply, `confidence = 0.98`, `categorizedBy = "rule"`, increment `hitCount`.
   - `merchant_contains` / `keyword` match → apply, `confidence = 0.90`.
2. **History match.** If no rule but prior categorized items share the same `normalizedDesc`
   (transactions) or a near-identical item `name` (line items), reuse that categorization with
   `confidence = 0.85`, `categorizedBy = "history"`. (This is the "sort it like last time"
   behavior. `"history"` is tracked as its own provenance, distinct from `"rule"`, so the Review
   Queue's novel-merchant flag — `categorizedBy === "ai"` — doesn't misclassify a history match,
   which had no CategorizationRule involved, as either a rule hit or a genuinely novel merchant.)
3. **AI fallback.** If neither, call the AI adapter with the item text + the list of valid
   ItemCategories and their budget lines; it returns a category + its own confidence. Clamp AI
   confidence to ≤ 0.80 so AI-only guesses always rank below rules/history in the review sort.
4. Persist the decision. If `confidence < REVIEW_THRESHOLD` (default **0.85**), set `reviewed = false`
   so it appears in the Review Queue; otherwise it's auto-applied but still visible/editable.

### 9.2 Learning from corrections (`applyUserCorrection`)
When the user changes a category in the Review Queue or anywhere:
1. Set the item's category, `confidence = 1.0`, `categorizedBy = "user"`, `reviewed = true`.
2. **Upsert a `CategorizationRule`:** `merchant_exact` (transactions) or `keyword` from the item name
   (line items) → chosen category. If the rule exists, bump `hitCount` and `lastUsedAt`. This is the
   default, but the card review's "Always sort here" switch lets the household turn it off for a
   single correction (a merchant like Target spans many categories); the item is still categorized.
3. Optional: offer "apply to all past/future matching items" — bulk re-categorize existing
   low-confidence items that match the new rule.

Net effect: correcting `STEAMGAMES.COM → Lifestyle/Games` once means every future Steam charge is
auto-categorized at 0.98 confidence and never bothers the user again.

### 9.3 Review Queue UX rules
- Sorted **lowest confidence first**, then newest — except that a transaction the household has
  **skipped** (`Transaction.skippedAt`) sorts after everything not skipped, most recently skipped last.
- High-confidence auto-applied items are collapsed by default ("N items auto-sorted — tap to review").
- Novel merchants (no rule, no history) are visually flagged.
- One-tap accept; one-tap change (with category picker) → triggers 9.2.

### 9.4 Acceptance criteria (Phase 3)
- A brand-new merchant is categorized by AI at ≤0.80 confidence and lands in the queue.
- Correcting it creates a rule; the next identical item is auto-categorized at ≥0.90 and does **not**
  land in the queue.
- Rule matches always outrank AI guesses in the review sort order.

### 9.5 Deposits are not categorized
A credit (`amountCents > 0`: paycheck, Zelle from a friend, interest, a fee reversal) is not spending
and has no spending category, so the categorizer skips it entirely: no rule/history lookup, no AI call.
It is recorded `reviewed = true`, `categorizedBy = "deposit"`, with no `budgetLineId`, and so never
enters the Review Queue (where, with no category, it could not even be accepted). The Review page
lists deposits in their own collapsed section. Income matching (§10.3) reads them from `Transaction`
as before. Deposits the household had *already* categorized by hand are left as they chose.

### 9.6 Transfers between the household's own accounts
Money moving between the household's accounts (savings to checking, a payment from checking to the credit
card) is neither spending nor income. It is recognised as a **pair**: a debit and a credit that are equal and
opposite in amount, in **different** accounts, posted within **5 days** of each other, and whose descriptions
**both** contain transfer wording as a whole word: `TRANSFER`, `PAYMENT` or `PMT`, or the abbreviations banks
use for them (`XFR`, `TRF`, `TFR`; some banks write "INTERNET XFR TO CHECKG"). The wording on both legs is what
stops a coincidence (a $20 purchase and a $20 Zelle) from being hidden. Both legs are recorded `reviewed = true`, no `budgetLineId`,
`categorizedBy = "transfer"`, so they count toward no budget line, never enter the Review Queue, and are never
offered as an income match (§10.3). Pairing runs over every undecided transaction on each categorization pass,
because the two legs can arrive in different syncs; a lone leg (the other account isn't connected) is real
money out and stays in review. Anything the household categorized or excluded by hand is never overridden.

---

## 10. Budget engine (zero-based / EveryDollar)

Implements the model researched from EveryDollar: *income − expenses = 0*, every dollar assigned a
job, priority order Giving → Four Walls (food, utilities, shelter, transportation) → saving → other,
grouped into lines, with sinking funds for irregular expenses, and a **roll-forward + confirm** monthly cycle.

### 10.1 Month lifecycle
- **Create month (`rollForwardMonth`)**: clone the previous `BudgetMonth`'s groups and lines
  (names, planned amounts, sinking-fund flags). Carry each sinking fund's `sinkingBalanceCents`
  forward. Copy the two `Income` sources with their expected amounts/dates. Set status `draft`.
- **Confirm pass**: present each line pre-filled with last month's planned amount, shown next to
  "actually spent last month" for that line. User taps to accept or edit. When all groups are
  confirmed and *income − sum(planned) == 0*, allow marking the month `confirmed`.
- The zero-balance check is advisory in `draft`, enforced (warned, not blocked) at `confirmed`.

### 10.2 Spending computation (`computeLineSpending`)
For a budget line in a given month, `spentCents` =
- the **signed net** of **posted** transactions assigned to this line **that are not reconciled to a receipt**
  (and not `excludedFromBudget`): a debit adds `abs(amountCents) - recoupCents`, and a credit (a refund or
  reversed fee filed under the line) **subtracts** its amount, so a $35 reversal under Fuel lowers Fuel's spend
  rather than raising it. A line's net spend can go below zero if refunds exceed purchases. PLUS
- sum of `lineTotalCents` of **ReceiptLineItems** assigned to this line whose receipt is reconciled to a transaction dated in the month.

This precedence (receipt line items replace the parent transaction's single amount) is critical — do
not double-count a reconciled transaction and its line items.

`remainingCents = plannedCents (+ sinkingBalanceCents if sinking fund) − spentCents`.

**Counts toward a different month.** A charge counts in the month it **posted** unless it says otherwise.
`Transaction.countsTowardMonth` names the month it is *for*: rent goes out on the 28th-30th for the **next**
month, so by bank date the Oct 28 payment is October's while November shows $0 against its plan. Setting it
(**Counts toward a different month…** on a transaction row of the Review page; the previous month, the month it
posted, or the next are offered) moves the charge, and a reconciled receipt's line items follow their charge,
into that month's spending **and** the roll-forward's Savings Pool sweep. Only the spending math reads it. The
bank's `postedDate` and the dedup fingerprint (§7) are never changed (syncs have to keep matching the bank), the
**Money in & out** chart (§10.8) keeps the real date because it shows when money actually moved, and a value
equal to the month it posted is stored as null so there is one way to say "its own month".

**Which month a charge counts in is decided by its date, not by which copy of the line it points at.** Each
`BudgetMonth` owns its own row for every line (§10.1), but categorization (rules, history, AI, the picker)
stores one `budgetLineId` and always targets the **latest** month's copy. "Assigned to this line" therefore
means assigned to **any month's copy of the same logical line**: same group name and line name
(`src/server/budget/logicalLine.ts`; group name is part of the identity because names repeat across groups,
e.g. Insurance under both Transportation and Health). A charge counts in the month its `postedDate` falls in,
once. Without this, a September charge pointing at October's "Groceries" was counted in neither month. A
charge dated in a month with no `BudgetMonth` yet counts nowhere until that month exists (roll-forward),
and then counts there. The Savings Pool sweep (§10.6) uses the same rule.

### 10.3 Income & the two paychecks
- The household has **two paychecks**, arriving at possibly different times. Modeled as two `Income`
  rows per `BudgetMonth` (`Paycheck A`, `Paycheck B`) with `expectedCents`/`expectedDate`.
- `ASSUMPTION`: income is **regular and predictable**, so the whole month is planned up front (not
  paycheck-by-paycheck envelope timing). Different arrival dates do not change budgeting math; they
  only affect an optional cash-flow view.
- When a `Deposit`/credit transaction is imported that matches an expected income amount within a
  date window, offer to mark that `Income.actualCents`/`receivedDate`. Net pay is rarely the planned
  figure to the cent and paydays drift off the planned date, so a match is a deposit within **±5%**
  of `expectedCents` (integer-cent math) and within **±7 days** of `expectedDate`. With several
  candidates the one closest to the expected date wins (then the closest amount), and one deposit is
  never offered to two incomes. Confirming records the real deposit amount in `actualCents`, so the
  month reflects actual pay rather than the estimate.

**Pay the app can't see: the income calendar.** A paycheck can land in an account that isn't connected (a spouse's
other bank, cash), so there is no `Transaction` to match it to and the one-tap confirm above can't apply. The
**Budget page's** Income section (income is deliberately not on the dashboard) has a **month calendar**: tap a day to record pay that arrived then. Days show a dot for pay
**received** and a hollow dot for pay **expected**. The day's panel lists what was received (each with **Undo**,
or **Remove** for extra income) and an **Add income** form whose choices are the month's planned paychecks that
haven't arrived yet (the one nearest the tapped day is pre-selected with its expected amount filled in, editable)
or **Something else**: pay that wasn't in the plan (a bonus; a third paycheck in a month with three Fridays),
which creates an `isExtra` Income row (`addExtraIncome`) received that day, with expected = actual. Marking a
planned paycheck received sets `actualCents`/`receivedDate` exactly as a matched deposit does
(`recordIncomeReceived`). Extra income must fall inside the month it is added to, is **not copied by roll-forward**
(§10.1; it was a one-off, not part of the plan), and is the only income that can be removed
(`deleteExtraIncome`); a planned paycheck is only ever un-received. The planned paychecks and the deposit
suggestions above are unchanged and live on the same section. It shows **received so far vs expected** (`summarizeIncome`): a tracking
figure. The zero-based check's income (`computeMonthBalance`) stays the **expected** side, because the plan
doesn't move when a paycheck arrives a little high or low, and neither does "Left to spend".

**Starting the current month.** The home page shows the latest `BudgetMonth`. When the calendar (America/Chicago)
has moved past it, so the page is still showing last month, it says so and offers **Start <next month>**, the
same roll-forward (§10.1) the Budget page has. Until that month exists there is nowhere for its paychecks or
spending to land.

### 10.4 Default budget groups & lines (seed data)
Seed a starter budget in EveryDollar's structure (user edits freely afterward):
- **Giving**: Tithe/Charity, Gifts
- **Food**: Groceries, Restaurants
- **Housing/Utilities**: Mortgage/Rent, Electric, Gas, Water, Internet, Phone, Trash
- **Transportation**: Fuel, Car Insurance, Maintenance *(sinking)*
- **Personal**: Body Care, Clothing, Fun Money, Subscriptions. Households that want a spending bucket per person can
  add more Fun Money lines. They are **ordinary budget lines** (the data model has no per-person field, and no
  transaction records "who"). Like every line, a bucket is recognized across months by its name, so renaming one
  means renaming it in every month.
- **Lifestyle**: Entertainment, Games, Hobbies
- **Health**: Insurance, Medical, Pharmacy
- **Savings/Sinking**: Emergency Fund, Christmas *(sinking)*, Vacation *(sinking)*, House Items *(sinking)*
- **Debt**: (as applicable)
- **Unsorted**: I Don't Know — a parking line for transactions the household can't identify yet. It is a
  normal $0-planned line (so parked spending shows as overspent, as a nudge to sort it out), but the AI is
  never offered it and choosing it never defaults to "Always sort here" (`src/server/budget/unsortedLine.ts`).

Seed `ItemCategory` values mapping into these lines (e.g., Produce/Snacks/Meat/Dairy → Food/Groceries;
Shampoo/Toothpaste → Personal/Body Care).

### 10.5 Acceptance criteria (Phase 5)
- Rolling forward a month clones structure and carries sinking balances; new month starts as `draft`.
- Editing a line's planned amount updates the zero-balance indicator live.
- A reconciled receipt's line items reduce the correct lines' remaining amounts, and the parent
  transaction is not double-counted.
- Overspending a line shows negative remaining and surfaces in the dashboard.

### 10.6 Funds & the Savings Pool
A **Fund** (icon-based mid-term savings goal — "Christmas 2026", a new dog, a trip) is a
`BudgetLine` with `isSinkingFund: true`, an `icon` (a curated key from
`src/server/budget/fundIcons.ts`, rendered as a bottom-up fill visual — the icon "fills up" as
`sinkingBalanceCents` grows toward `targetCents`), and a `targetCents` goal. Christmas/Vacation
(§10.4) are the same underlying concept, just seeded before `icon`/`targetCents` existed — they get
one the first time someone edits them.

The **Savings Pool** is the one household-wide `isSavingsPool: true` `BudgetLine` per month
(self-created the first time a household creates its first Fund, alongside the `Savings/Sinking`
group). Every month, at roll-forward, its balance grows by the **signed net** of
`(plannedCents - spentCents)` across every *regular* (non-sinking-fund) line that month — an
overspent line legitimately offsets another line's underspend (that overspend was paid for by real
money elsewhere), so lines are summed net, never floored at 0 individually first. The household then
manually moves money from the pool into whichever Fund(s) they choose, whenever they choose
(`allocateFromPool`) — bounded by the pool's *current* balance (a manual transfer should never be
able to overdraw what's actually sitting there, unlike the automatic sweep above, which can reflect
a real net overspend and go negative).

Independently, a Fund's *own* monthly `plannedCents` (its planned contribution — an ordinary budget
line competing for income dollars like any other) also banks its own leftover into its own balance
at roll-forward: `newBalance = oldBalance + plannedCents - spentCents`. So a Fund can grow two ways:
its own dedicated contribution, and manual pool transfers — both land in the same
`sinkingBalanceCents`.

### 10.8 Money in & out (the dashboard chart)
The dashboard shows no income; it shows **where money actually went**: a "Money in & out" card with three
figures (In, Out, Net) and a chart of **running totals through the month** — money in (it steps up on paydays) and
money out (it climbs as you spend) — on one axis; the space between the lines is what's left of what came in. It
covers the displayed budget month, through today for the current month. The data is `getMoneyFlow`
(`src/server/budget/moneyFlow.ts`), real money moving, from the transactions and by the app's own rules:
- **Out** is what a posted debit cost: net of any recoup (`spendCents`, §10.2). A credit filed under a budget line
  (a refund, a reversed fee) comes off Out, as it comes off that line's spending, instead of counting as money in.
- **In** is every other credit: paychecks, interest, a Zelle from a friend.
- **Left out:** transfers between the household's own accounts (§9.6), which are neither earned nor spent, and
  transactions excluded from the budget (so the chart matches the budget's own numbers). Pending transactions
  aren't counted until they post.
- **Pay recorded by hand** (§10.3's calendar) counts as In on the day received, so pay the bank data can't see
  isn't missing from the chart; one with a matching deposit (same day, same amount) is **not** added again.

Chart design follows the app's data-viz rules: step lines (both change in jumps), blue = in and orange = out, a
pair **validated** against the card surface in light and dark with the palette validator (all checks pass; worst
colour-blind-simulated separation ΔE 24.7 / 26.8, target 8); never colour alone: a legend, selective end labels
(dropped when the two ends are too close to read), and a **table view** with the same numbers; a crosshair that
snaps to the nearest day and one tooltip listing both series, on hover, touch and the arrow keys; hairline
recessive gridlines and a clean axis (full numbers under $10,000, compact above).

### 10.9 Placeholder estimates
When part of a month happened somewhere the app couldn't see (for example, more accounts were connected in mid-month), its
early spending is missing and the buckets look emptier than the month really was. A **placeholder** is a clearly fake
charge that fills an **empty** regular bucket partway (default half of its plan) so the budget reads realistically
(`fillEmptyBucketsWithPlaceholders`, `src/server/budget/placeholders.ts`). It is an estimate, not data, so it is built
to be obvious and to come out cleanly:
- `categorizedBy = "placeholder"` marks each one; it is named for what it is (the label, e.g. "Accounts connected mid-month"),
  posted and reviewed, so it never enters the Review Queue, and it sits on a dedicated account ("Estimates (not a
  real account)") that Settings hides, since Settings would otherwise offer to link a bank to it.
- **Only regular spending buckets** with a plan and nothing counted yet. Sinking funds and the Savings Pool are never
  filled: their plan is money *saved*, so a fake charge would only drain a balance.
- It **counts in the budget's spending** (that is the point) but **not** in the Money in & out chart (§10.8), which
  shows real money moving; the chart's card reports the estimate separately ("Not shown: $X of estimated spending").
  It is never offered to a receipt as a match (§8.1).
- `removePlaceholders(label)` deletes them all, and the estimates account once empty. It matches only the placeholder
  provenance, so it can never remove a real transaction. Because placeholders are in the spending history, anything
  that plans from past spending should remember that month's totals include them.

### 10.7 Alert if charged again
A household that believes it cancelled a subscription can flag the charge from the review card's **Watch** tab
and be told if the merchant bills again. A `ChargeWatch` holds an editable text `pattern` (default: the charge's
first word, since one merchant arrives under different descriptors — "CURSOR AI POWER" one month, "CURSOR" the
next), matched against `Transaction.normalizedDesc`. An **alert is never stored**: it is any **posted debit**
matching the pattern, dated **strictly after** `max(sinceDate, acknowledgedThrough)`, computed on read. Posted
only, because a pending charge's date shifts when it posts and would re-alert on a dismissed charge; strictly
after, because day granularity can't tell a same-day second charge from the flagged charge's own
pending-to-posted replacement; excluded charges still alert, because they still billed the household.
Alerts show as a banner on the dashboard and the Review page. "Got it" dismisses what has been seen and keeps
watching (`acknowledgedThrough`); "Stop watching" deletes the watch, from the banner or Settings.

### 10.10 Money (net worth) tab
The Dashboard is the monthly view; **Money** (`/wealth`) answers "how much do we have, where is it, how is it
growing", independent of budget months. Everything is derived on read; no total is stored (rule 5).
- **Signed balance.** A checking/savings balance counts as itself; a credit-card or loan balance (Plaid reports the
  amount *owed*, positive) counts as its negative. `Account.plaidType` (refreshed every sync from the balances
  response) decides which; until Plaid has said, an account named "credit card" is treated as owed. **Net =
  Σ signed balances**; the page also shows what is held and what is owed separately. The hidden estimates
  account (§10.9) is never included.
- **Where it is**: accounts ranked by balance with a bar sized against the largest, institution, and how fresh the
  balance is; owed accounts listed beneath.
- **Growth history** (`getWealth`, `src/server/wealth/`): for each day, each account's signed balance is the
  nearest *later* known balance (a `BalanceSnapshot`, else today's current balance) minus the sum of the posted
  transactions after that day up to the anchor (`signedBalanceOnDay`). A snapshot is recorded after every sync
  (`recordBalanceSnapshots`, one row per account per Chicago day, upserted), so real bank data replaces
  reconstruction going forward and corrects any drift from transactions the app never saw. Unlike the budget, this
  counts **transfers and deposits** (it is about where money *is*; a transfer nets to zero across the total by
  itself) but never **placeholders** (§10.9). Before an account's first transaction its opening balance is held
  flat. The series starts one day before the earliest activity so the opening balance is on the chart.
- **Investment accounts (e.g. Example Brokerage).** Settings has a second connect button that links with Plaid's
  Investments product instead of Transactions (`PlaidItem.kind = "investment"`, default `"bank"`). Only the **total
  balance** is tracked, not holdings. An investment link has no transactions to pull, so `syncPlaidItem` just
  refreshes its balance and today's snapshot; real-time balance is not offered for every item, so `getBalances` falls
  back to the cached `/accounts/get` balance. With no transactions to rebuild from, its history before linking is
  held flat at the first balance (like any opening balance), so linking never shows up as growth. Anything Plaid
  can't reach is a separate, manual-assets idea (not built).
- **Chart**: net worth by day, a single step line with a 30-day / 90-day / All range row. Net worth is a level, so
  its axis hugs the data rather than starting at zero. The tooltip splits the day by account; a table view carries
  the same numbers.

### 10.11 Subscriptions

Recurring charges the household has signed up for (a filter subscription, an annual premium, a streaming plan),
at `/subscriptions`, with an "Upcoming Renewals" card on the dashboard when something renews within 30 days.

- **Stored** (`Subscription`, §6): `name`, `amountCents`, `intervalMonths` (1, 3, 6 or 12), `anchorDate` (a real
  charge date, UTC midnight), `status` (`active` | `paused`), optional `matchPattern` (an uppercase statement-text
  fragment, same shape as a charge watch's) and `note` (how to cancel). Removing a subscription deletes the row.
- **Derived on read, never stored** (rule 5): the next renewal, the monthly equivalent, the yearly total and the
  last real charge. Renewals fall on `anchorDate` plus whole multiples of `intervalMonths`, taking the day of month
  from the anchor each time (a 31st renews on the 28th in February and on the 31st again in March), so nothing has
  to be advanced when a charge posts. A renewal dated today still counts as upcoming.
- **Last charge**: when `matchPattern` is set, the most recent posted debit whose `normalizedDesc` contains it
  (deposits and pending charges ignored). It is shown for reference; it does not move the schedule.
- **Totals** count active subscriptions only; paused ones sort last and are left out of totals and renewals.
- Not connected to budget lines or Funds: a yearly charge's monthly equivalent is shown so it can be budgeted
  deliberately (for example as a Fund), not deducted automatically.

### 10.12 Transactions

`/transactions` is the household's ledger: every real transaction on every account, searchable and filterable,
newest first, grouped by day. It takes the bottom-bar slot Review had; Review stays one tap away from a
"to review" card on this page and on the dashboard.

- **Rows**: merchant (or normalized description), account, category chip in its group's color, amount (deposits in
  the income color), and small flags: Pending, Reviewed-not, Excluded, Recoup, Counts toward another month, Receipt.
  A charge whose receipt is reconciled shows "Split · N items" instead of a single category (its line items carry the
  categories, §10.2). Placeholder estimates (§10.9) never appear.
- **Kind** (derived, never stored): `transfer` and `deposit` come from `categorizedBy` (§7.6 helpers); everything else is
  `spending` (a positive amount that is not a deposit is a refund and still `spending`).
- **Filters** (all in the URL, so a view can be bookmarked and the back button works): free-text search over
  description, merchant and amount (`12.50`); date range (This month, Last month, Last 3 months, This year, All time,
  or a custom range, interpreted in America/Chicago as UTC-midnight days like every other window here); account;
  category group and line (matched by group + line name across months, as in logicalLine.ts); kind; and the flags
  Needs review, Pending, Excluded, Has receipt.
- **Summary** for the filtered set, derived on read: count, Spent (the §10.2 spend math: charge minus recoup, refunds
  subtract, excluded rows and non-spending kinds omitted) and Income (deposits).
- **Paging**: 40 rows per page, newest first by (postedDate, id) keyset; "Show more" appends.
- **Detail sheet** (tap a row): change category (the same chooser as the review card, with an "Always sort here"
  switch; a change creates a rule by default, §9.2), a free-text note, "Keep out of budget" switch, recoup amount,
  "Counts toward" month, link to the receipt and its line items, "Alert if charged again" (§10.7), and the raw bank
  description. The switch that puts an excluded charge back in the budget is new here: §10.2's rule that there is no
  un-exclude from the review card still stands, but the ledger is a deliberate place to correct it.
- `Transaction.note` is the only new stored field. Everything else reuses the existing actions.

### 10.13 Recurring charge detection

The Subscriptions page (§10.11) suggests recurring charges it finds in posted history instead of waiting to be told.

- **Detection** is pure and deterministic over posted debits (not excluded, not transfers or deposits, not
  placeholders), grouped by `normalizedDesc`. A group is recurring when its charge dates fall on a regular cadence and
  its amounts are close: the cadence is monthly (28-33 days), every 3 months (85-95), every 6 months (175-190) or
  yearly (350-380); at least 3 charges for monthly, 2 for the longer cadences; at least all but one gap on that
  cadence; amounts within 10% of the median (longer cadences: identical). Output carries name, latest amount,
  cadence, the last charge date as the anchor (so the next renewal is derived exactly as in §10.11), the match text,
  and how many charges back it up. Two charges on the same day count once, and a group whose latest charge is more
  than 1.5 times the cadence's upper bound in the past is treated as ended and not suggested.
- **Not suggested**: anything already covered by a subscription's `matchPattern` or name, and anything the household
  dismissed (`RecurringDismissal`, one row per `pattern`; never inferred, only set by "Not a subscription").
- **Adding** a suggestion pre-fills the normal form; the household confirms the name, amount and notes.
- **Signals on tracked subscriptions** that have a `matchPattern`: *price change* when the last matching charge differs
  from the stored amount, and *no charge found* when a renewal date passed more than 5 days ago with no matching charge
  since. Both are derived on read.

### 10.14 Trends

`/trends`, reached from the Budget page: how planned and actual spending have moved across the budget months.

- **Source**: every `BudgetMonth`, each month's groups and lines with the §10.2 spend (`getGroupsWithSpending`). A line
  is the same line across months by group + line name. Funds and the Savings Pool are left out (they are savings, not
  spending).
- **Planned vs Spent** chart: one pair of columns per month (the last 6 or 12 months), with a table twin.
- **Category over time**: a group (or one line in it) chosen from a selector, spent per month against its planned
  amount.
- **Movers**: the lines whose spending in the latest complete month moved most against their average of the months
  before, up and down, with the dollar and percent change.
- Months with no activity are shown as zero, never skipped, so the axis is honest. The current month is marked as
  in progress and is not used for Movers.

---

## 11. AI integration

### 11.1 Provider adapter
All AI calls go through `src/server/ai/adapter.ts` exposing typed functions that return
**Zod-validated** objects. No raw model output touches business logic.

```ts
interface AiAdapter {
  extractReceipt(image: Buffer, mime: string): Promise<ReceiptExtraction>; // vision + structured output
  categorizeItem(input: CategorizeInput): Promise<CategorizeResult>;       // returns {itemCategory, budgetLine, confidence}
}
```
- Use Claude with structured/tool output; enforce the schema so the model retries on mismatch.
- **Two jobs, two models** (`src/server/ai/models.ts`). `categorizeItem` (sorting a transaction's merchant or a
  receipt line item into the category list) is a small, high-volume classification, so it runs on the
  cheapest current model, **Claude Haiku 5.5** (`claude-haiku-5-5`, $0.10 in / $0.50 out per million tokens),
  with thinking off and low effort: about $0.0004 per call. `extractReceipt` (reading a photographed receipt)
  stays on `claude-opus-5`: one call per receipt, and a misread total or dropped line corrupts money data.
  Each `AiUsageLog` row records its model and is priced at that model's own rate, so changing a model never
  re-prices history; an unlisted model is priced at the most expensive known rate rather than hiding spend.
- `categorizeItem` receives the item text **and the current list of valid ItemCategories + their
  budget lines**, and must choose only from that list (or return `"uncategorized"`).
- Log token usage per call for cost visibility. Receipts cost roughly pennies each; make this visible
  in settings. Each call's raw token counts are persisted to the `AiUsageLog` model (Section 6) via
  `src/server/ai/usageStats.ts`'s `recordAiUsage` (fire-and-forget from the adapter, so a broken
  usage-log write never fails or slows down a real AI call); estimated USD cost is never stored —
  it's derived at query time from those raw counts (same never-store-computed-totals rule as
  Section 10.2) — and shown at `/settings` (current-month and all-time, broken down by operation).

### 11.2 Privacy of AI calls
- Only the single receipt image or the single item's text is sent per call — never the whole
  transaction history or budget. See Section 12.
- The API key lives in server-side env only; never shipped to the client.

---

## 12. Security & privacy

- **Local-first storage.** SQLite DB and receipt images live on the home machine only. No third-party
  database.
- **Network exposure.** App reachable by the two phones via **Tailscale** private mesh; nothing is
  published to the public internet. If hosting later moves to a VPS, add TLS + auth before exposure.
- **Auth.** Even on a private network, put a simple shared household login in front of the app.
  `RESOLVED` (Phase 6): a single shared household password, not two per-person accounts — consistent
  with this app's no-per-user-data model (Section 6 has no User entity and no per-user attribution
  anywhere). The session itself is a stateless, HMAC-signed cookie (`src/server/auth/session.ts`):
  no `Session` table, no server-side session store. The cookie is persisted for 400 days (the
  practical browser cap on `Set-Cookie` Max-Age) so the household is essentially never re-prompted to
  log in. Middleware (`src/middleware.ts`) gates every route except the login page and the PWA's
  static assets, and fails closed (treats the request as unauthenticated) if the session secret is
  ever unset.
  Passwords set through `npm run hash-password` must be at least 12 characters. There is deliberately no
  login lockout (household decision).
- **Secrets.** `.env` for `DATABASE_URL` and `ANTHROPIC_API_KEY`; never commit; document in `.env.example`.
  **Plaid access tokens are encrypted at rest** (AES-256-GCM, `src/server/security/secrets.ts`): the
  database and its backups hold only ciphertext, and the key (`DATA_ENCRYPTION_KEY` in `.env`) is never in
  either. A plaintext legacy value still decrypts (passes through) until `npm run encrypt-secrets` converts
  it. Losing the key means every bank must be re-linked, so keep a copy outside the backups.
- **AI data minimization.** Per 11.2, send the minimum per call.
- **Backups.** Provide a one-command SQLite backup script and document it; financial data loss is the
  worst-case failure for this app.

---

## 13. Phased build roadmap

Each phase is independently shippable and testable. **Do not advance until the prior phase's
acceptance criteria pass.**

**Phase 0 — Project scaffold.** Next.js + TS strict + Tailwind + Prisma + SQLite + Zod + Vitest.
PWA manifest + installable. `.env.example`. Seed script skeleton. CI runs typecheck + tests.
_Done when:_ app installs to a phone home screen and shows an empty dashboard.

**Phase 1 — Data model + seed.** Implement the full Prisma schema (Section 6). Seed default budget
groups/lines and ItemCategories (10.4). Migrations committed.
_Done when:_ `prisma migrate` + seed produce a starter budget viewable read-only.

**Phase 2 — Sync + dedup.** Normalization, fingerprint, dedup, pending↔posted upgrade, ImportBatch
bookkeeping. (Section 7.)
_Done when:_ all of 7.5 passes, including repeat-sync and same-day-duplicate tests.

**Phase 3 — Categorization engine + Review Queue.** Rules + history + AI fallback + confidence +
learning from corrections. (Section 9.)
_Done when:_ all of 9.4 passes.

**Phase 4 — Receipt pipeline.** Capture, AI extraction, line-item categorization, reconciliation,
tax handling. (Section 8.)
_Done when:_ all of 8.3 passes.

**Phase 5 — Budget engine.** Zero-based math, roll-forward + confirm, sinking funds, income/two
paychecks, live remaining/zero-balance. (Section 10.)
_Done when:_ all of 10.5 passes.

**Phase 6 — Dashboard & polish.** Phone-first dashboard (per-line remaining, month progress,
overspend alerts), desktop view, backup script, cost/usage settings.
_Done when:_ a full month can be planned, spent against, and reviewed end to end on a phone.

**Phase 6.1 — Funds & Savings Pool.** Account and Plaid-connection management lives in Settings; the
Funds tab holds the icon-based
mid-term savings goals built on the existing sinking-fund mechanism, plus the Savings Pool's monthly
leftover-sweep and manual allocation. (Section 10.6.)
_Done when:_ a Fund can be created, contributed to monthly, and filled via both its own contribution
and manual pool transfers, with the roll-forward math covered by tests.

**Phase 7 (optional) — Proactivity.** Nudges ("80% through Dining, 10 days left"), month-end
roll-forward prompt, income-received prompts. Only after 0–6 are solid.

---

## 14. Conventions for AI coding agents

- **Money:** always integer cents (`Int`). Never floats for money. Format for display only at the edge.
- **Dates:** store `DateTime`; compare in the household's local timezone (`America/Chicago`) for
  month/day windows.
- **Validation:** every external input (Plaid response, AI output, HTTP body) passes through a Zod schema
  before use. Reject/flag invalid data; never trust AI output shape.
- **No computed-total storage:** spending/remaining are always derived by query (Section 10.2).
- **Naming:** use the exact entity/field names from Section 6 and terms from Section 2.
- **Structure:** server logic under `src/server/<module>/`; each module exports pure, unit-tested
  functions plus a thin route/action wrapper. UI under `src/app/`.
- **Tests:** every algorithm step marked in Sections 7–10 gets a Vitest unit test. Dedup and budget
  math are the highest-priority test targets.
- **Determinism:** normalization and fingerprinting must be pure and deterministic (no clock/locale
  dependence beyond the explicit timezone).
- **Commits:** one concern per commit; reference the phase (e.g., `feat(import): pending→posted upgrade [Phase 2]`).
- **When blocked or ambiguous:** stop and ask; do not guess around an `OPEN` item.

---

## 15. Open questions & assumptions (resolve before/there they block a phase)

| # | Item | Status | Default taken |
|---|---|---|---|
| 1 | Hosting model (home+Tailscale vs VPS) | `ASSUMPTION` | Home machine + Tailscale |
| 3 | Tax distribution on receipts | `OPEN` | Proportional across line items (report-time) |
| 4 | Single shared login vs two logins | `RESOLVED` (Phase 6) | Single shared household password; stateless HMAC-signed session cookie (`src/server/auth/session.ts`), persisted 400 days; no `Session` table, no per-user accounts |
| 5 | Income regularity | `ASSUMPTION` | Regular & predictable; two paychecks, plan month up front |
| 6 | Reconciliation amount tolerance | `RESOLVED` (Phase 4) | Exact match preferred; also match up to 25% above receipt total (tip-after allowance) |

---

## 16. Running & keeping it alive (operations)

This section covers running the **finished app**, which is separate from the development tools
(VS Code, Claude Code) used to build it. The app is a long-running process — the Next.js server plus
the SQLite database — living on the home machine. Development tools are not needed for it to run.

### 16.1 Build & run (production)
- `npm run build` compiles the app; `npm run start` serves it (default port `3000`).
- Bind the server so the phones can reach it over Tailscale (listen on all interfaces, e.g.
  `next start -H 0.0.0.0 -p 3000`).

### 16.2 Keep-alive (auto-start on boot, restart on crash)
The app must survive reboots and crashes without a human opening a terminal:
- **macOS / Linux:** use **pm2** — `npm i -g pm2`, then `pm2 start npm --name budget -- start`,
  `pm2 save`, `pm2 startup` (the last wires it into system boot). Alternatively a `systemd` unit on Linux.
- **Windows:** run it as a service via **NSSM** or `pm2` + `pm2-windows-service`, or a Task Scheduler
  task triggered "at log on / at startup."
- Once configured, the app runs headless in the background — no terminal window, no editor open.

**Windows without admin rights.** Registering "at log on" or "at startup" triggers, or changing a task's
principal, needs an elevated token. If you cannot elevate, use a **polling** Scheduled Task instead:
- Task `BudgetingAppServer` (Principal: `Interactive`/current user, `RunLevel Limited`) runs every 2 minutes,
  `StartWhenAvailable`, executing `scripts/ensure-app-running.ps1`: an idempotent check ("is anything listening on
  port 3000? if not, `npm run start`, detached and hidden") that covers both crash recovery and reboot recovery
  (once you log back into Windows).
- Because the principal is `Interactive`, invoking `powershell.exe` directly would flash a console window every
  2 minutes. The task instead runs `scripts/ensure-app-running-silent.vbs` via `wscript.exe`, which starts the
  PowerShell child with a hidden window from the moment it is created.
- Limitation versus a true always-on service (NSSM, pm2): it needs an active logged-in Windows session, so it will
  not start before someone logs in after a fresh reboot.

### 16.3 Access from phones
- Install **Tailscale** on the home machine and both phones (same tailnet).
- Open `http://<home-machine-tailscale-name>:3000` on each phone and **Add to Home Screen** to install
  the PWA. It then behaves like an app and can use the camera for receipts.

### 16.4 Applying updates (the "feature upgrade" flow)
1. Pull the change (or make it yourself).
2. `npm run build`.
3. If the schema changed: `npx prisma migrate deploy`.
4. Restart the service: `pm2 restart budget` (or the equivalent). The new version is now live for the phones.
5. Normal use needs no development tools.

### 16.5 Backups (do not skip)
- A scheduled job (cron / Task Scheduler) copies the SQLite DB file **and** the receipt-image folder
  daily to a second location (external drive or cloud file sync). Provide `scripts/backup.sh`
  (+ a Windows equivalent). Financial data loss is this app's worst-case failure.

### 16.6 Health
- `pm2 logs budget` shows output; `pm2 status` shows uptime/restarts. pm2 auto-restarts on crash.

_This is Phase 6 work (see Section 13); the app is usable in development before this is set up, but
this is what makes it a "real, always-there" household app._

---

## Appendix A — EveryDollar method reference

Zero-based budgeting: *income − expenses = 0*; every dollar assigned a job before the month begins.
Priority order: Giving → the Four Walls (food, utilities, shelter, transportation) → saving → other.
Budget is organized into groups and lines; each line gets a planned amount and is tracked as
*planned − spent = remaining*. Overspending a line is resolved by moving dollars from another line.
Irregular/large expenses use **sinking funds** that accumulate across months. A fresh budget is
produced each month (here: roll-forward + confirm rather than rebuild-from-scratch).

Sources:
- Ramsey Solutions — [How to make a zero-based budget](https://www.ramseysolutions.com/budgeting/how-to-make-a-zero-based-budget)
- Ramsey Solutions — [How to create a monthly budget with EveryDollar](https://www.ramseysolutions.com/budgeting/how-to-create-a-monthly-budget)

