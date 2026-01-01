# Architecture

How the Household Budgeting App fits together, and what it does. For the full specification (data
model, algorithms, acceptance criteria) see [../docs/DESIGN.md](../docs/DESIGN.md). For setup and
hosting see the [README](../README.md).

## Overview

A single Next.js application serves both the user interface and the server logic, backed by one SQLite
file. It runs on a machine you control and is reached from phones over a private network such as
Tailscale. Two external services are used: **Plaid** for bank data and **Anthropic Claude** for receipt
reading and categorization. There is one shared login for the household and no per-person data.

## System diagram

```mermaid
flowchart TB
    subgraph Devices["Household devices"]
        Phone["Phone (installed PWA)"]
        Desktop["Desktop browser"]
    end

    Phone & Desktop -->|"Private network (e.g. Tailscale)"| Host

    subgraph Host["Host machine"]
        MW["Middleware<br/>signed-cookie login gate"]

        subgraph Next["Next.js app (App Router)"]
            UI["Pages and components<br/>src/app"]
            Actions["Server Actions and<br/>authenticated image routes"]
        end

        subgraph Server["Server modules (src/server)"]
            Budget["budget<br/>zero-based engine, roll-forward,<br/>funds, income, trends"]
            Cat["categorization<br/>rules, history, AI fallback,<br/>review queue, learning"]
            Rcpt["receipts<br/>intake, extraction,<br/>reconciliation"]
            PlaidMod["plaid<br/>link, sync, dedup,<br/>pending to posted"]
            Subs["subscriptions<br/>schedule, recurring detection"]
            Txn["transactions<br/>search, filters, detail"]
            Wealth["wealth<br/>balances over time"]
            Core["import (shared helpers)<br/>normalize, fingerprint,<br/>money, dates, accounts"]
            AIAd["ai adapter<br/>Zod-validated output,<br/>usage logging"]
            Sec["auth and security<br/>sessions, token encryption"]
        end

        DB[("SQLite<br/>via Prisma")]
        Files[("storage/<br/>receipt and fund photos")]
        Jobs["Scheduled jobs<br/>npm run plaid-sync<br/>npm run backup"]
    end

    MW --> UI
    UI --> Actions
    Actions --> Budget & Cat & Rcpt & PlaidMod & Subs & Txn & Wealth
    PlaidMod --> Core
    Cat --> Core
    Rcpt --> Cat
    Cat --> AIAd
    Rcpt --> AIAd
    Budget & Cat & Rcpt & PlaidMod & Subs & Txn & Wealth --> DB
    Rcpt --> Files
    Actions --> Sec

    PlaidMod <-->|"transactions, balances"| Plaid[("Plaid API")]
    AIAd -->|"text and images"| Claude[("Anthropic API")]
    Jobs --> PlaidMod
    Jobs -->|"online snapshot"| Backups[("Backup folder")]
    DB -.-> Jobs
    Files -.-> Jobs
```

## How data flows

### Bank transactions
```mermaid
sequenceDiagram
    participant Job as Scheduler or Sync button
    participant P as plaid module
    participant Pl as Plaid
    participant DB as SQLite
    participant C as categorization
    participant AI as Claude

    Job->>P: sync
    P->>Pl: transactions/sync (cursor)
    Pl-->>P: added, modified, removed
    P->>P: normalize description, compute fingerprint
    P->>DB: insert new, skip duplicates, upgrade pending to posted
    P->>C: categorize new rows
    C->>C: rule, then history, then confidence check
    C->>AI: only if no rule or history match
    AI-->>C: Zod-validated suggestion
    C->>DB: apply, or queue for Review
```

### Receipts
```mermaid
sequenceDiagram
    participant U as Phone
    participant R as receipts module
    participant AI as Claude (vision)
    participant DB as SQLite

    U->>R: photo upload
    R->>R: store image under storage/receipts
    R->>AI: extract line items
    AI-->>R: Zod-validated items and totals
    R->>R: check items sum to total, categorize each item
    R->>DB: save receipt and line items
    R->>DB: reconcile with the bank transaction when it posts
    Note over R,DB: Line items replace the lump-sum charge in budget math, so nothing is double counted
```

## Layers and responsibilities

| Layer | Location | Responsibility |
|---|---|---|
| Access control | `src/middleware.ts`, `src/server/auth/` | Every route requires a signed session cookie. Fails closed when auth is not configured |
| Presentation | `src/app/` | Phone-first pages, forms, charts, PWA shell and service worker |
| Server logic | `src/server/<area>/` | Pure, unit-tested functions plus thin Server Action or route wrappers |
| AI adapter | `src/server/ai/` | The only code that calls Anthropic. Returns Zod-validated objects, logs token usage |
| Bank adapter | `src/server/plaid/` | The only code that calls Plaid. Validates responses |
| Persistence | `prisma/schema.prisma`, `src/server/db.ts` | SQLite through Prisma and better-sqlite3 |
| Operations | `scripts/` | Setup, backup, scheduled sync, and keep-alive helpers |

## Design principles

- **Money is integer cents.** Dollars appear only when formatting for display.
- **Totals are derived, never stored.** Spent and remaining per budget line are computed by query, which
  avoids drift. A reconciled receipt's line items replace its parent transaction's amount.
- **Validate everything external with Zod:** Plaid responses, AI output, form and HTTP input.
- **Deterministic core.** Description normalization and fingerprinting are pure functions. All month and
  day windows use one configured timezone.
- **Dedup is the highest-risk area.** Overlapping syncs, pending-to-posted changes and genuinely distinct
  same-day purchases are all covered by tests.
- **One shared budget.** No per-person attribution anywhere in the data model or interface.
- **Secrets stay server-side.** Bank access tokens are encrypted at rest; the login stores only a hash.

## Data model (summary)

| Area | Entities |
|---|---|
| Money in and out | `Account`, `Transaction`, `BalanceSnapshot`, `ImportBatch` (one sync run), `PlaidItem` |
| Receipts | `Receipt`, `ReceiptLineItem`, `ItemCategory` |
| Budget | `BudgetMonth`, `BudgetGroup`, `BudgetLine` (also used for Funds and the Savings Pool), `Income` |
| Learning | `CategorizationRule` |
| Recurring | `Subscription`, `RecurringDismissal` |
| Alerts | `ChargeWatch` (flag new charges matching a merchant pattern) |
| Operations | `AiUsageLog` |

## Feature list

**Budgeting**
- Zero-based monthly budget with groups, lines and planned amounts
- "Every dollar assigned" check; advisory, never blocking, at month confirmation
- Roll-forward into a new month, keeping categorization pointed at the right lines
- Two-paycheck income tracking with expected vs actual, and one-tap income matching
- Planned vs spent per line with progress bars and an overspend alert

**Transactions**
- Live bank sync through Plaid for checking, savings, credit cards and investment balances
- Deduplication across repeated syncs; pending charges become posted without duplicating
- Searchable, filterable Activity ledger with notes and recategorizing
- Keep one-off spending out of the budget; count a charge toward another month; recoup split costs
- Manual accounts that can be linked to a bank later

**Categorization and learning**
- Rules, then history, then an AI suggestion, with a confidence threshold
- Card-based Review queue; accepting or correcting teaches the app
- Transfers and deposits recognized and handled separately

**Receipts**
- Photograph a receipt; AI reads each line item into a budget line
- Totals are checked, and items are reconciled to the bank charge without double counting

**Savings and planning**
- Funds for mid-term goals, with icons or your own photos
- Shared Savings Pool that collects monthly leftovers and is allocated to Funds by hand
- Subscriptions with next renewal, monthly and yearly cost
- Recurring-charge detection, price-change flags and missed-renewal flags
- Charge watch: alert when a new charge from a chosen merchant appears

**Insight**
- Dashboard with this month at a glance and upcoming renewals
- Trends: planned vs spent by month, any category over time, biggest movers
- Money: account balances over time

**Platform and operations**
- Installable phone app (PWA) with network-first pages so updates are never stale
- One shared household login; no lockout, no per-person accounts
- Demo button that blurs every number for screen sharing
- AI usage and estimated cost screen
- Online-safe backups of the database and photos, plus scheduled sync
- Configurable timezone; self-hosted; Apache 2.0 licensed
