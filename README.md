# Household Budgeting App

A private, phone-first budgeting app you host yourself. It gives a household one shared
zero-based budget (the "every dollar has a job" method), keeps your transactions in sync with your
banks, reads receipts into categorized line items with AI, and learns how you categorize over time.

Everything lives in a single SQLite file on a machine you control. Nothing is published to the
public internet, and there is one shared login for the whole household.

> **Not financial advice.** This software handles real financial data and connects to real bank
> accounts. It is provided as is, without warranty (see [LICENSE](LICENSE)). Review the code, keep
> backups, and use it at your own risk.

## Contents

- [Features](#features) · [How it works](#how-it-works) · [What you need](#what-you-need)
- [Quick start](#quick-start) · [Getting Plaid keys](#getting-plaid-keys) · [First steps in the app](#first-steps-in-the-app)
- [Using it day to day](#using-it-day-to-day) · [Configuration](#configuration) · [Commands](#commands)
- [Hosting](#hosting-it-so-your-phones-can-reach-it) · [Backups and restoring](#backups) · [Updating](#updating)
- [Costs](#what-it-costs) · [Troubleshooting](#troubleshooting) · [FAQ](#faq)
- [Privacy and security](#privacy-and-security) · [Development](#development) · [License](#license)

## Features

- **Zero-based budget.** Groups and lines, planned vs spent, and an "every dollar assigned" check.
  Each month starts as a copy of the last one that you confirm or adjust.
- **Live bank sync** through [Plaid](https://plaid.com): checking, savings, credit cards and, for
  balances only, investment accounts. Deduplication keeps overlapping data from being counted twice.
- **Receipts.** Photograph a receipt; the AI reads every line item and sorts each into a budget
  line, so one grocery trip can split across Groceries, Body Care and Pharmacy.
- **Review queue.** Low-confidence transactions come to you one card at a time. Approving one can
  teach the app a rule for next time.
- **Activity.** A searchable, filterable ledger of every transaction, with notes, recategorizing and
  "keep out of the budget" for one-off spending.
- **Funds and Savings Pool.** Sinking funds for mid-term goals, with leftover money sweeping into a
  shared pool you allocate by hand.
- **Subscriptions.** Track recurring charges, see what is renewing soon, and let the app detect
  recurring charges, price changes and missed renewals.
- **Trends.** Planned vs spent by month, any category over time, and the biggest movers.
- **Money.** Account balances over time.
- **Installable on a phone** (PWA).

## How it works

- **One shared budget.** There are no per-person accounts or attribution anywhere. The household is one
  financial unit, with one login.
- **Zero-based, month by month.** Each month holds groups of budget lines with a *planned* amount.
  Spent and remaining are always calculated from your transactions when a page loads, never stored,
  so they cannot drift out of sync. A new month starts as a copy of the previous one.
- **Money is integer cents** everywhere in the code and database. Amounts are only formatted as dollars
  on screen.
- **Transactions come from Plaid.** Each sync pulls new and changed transactions, skips ones it has
  already seen, and turns pending charges into their posted versions without duplicating them. Two
  genuinely separate same-day purchases of the same amount are both kept.
- **Categorization is layered:** your own rules first, then how you categorized the same merchant before,
  then an AI suggestion. A confidence score decides whether it is applied quietly or sent to the Review
  queue. Accepting or fixing a card teaches the app for next time.
- **Receipts** are read by an AI vision model into line items, each sorted into a budget line, and are
  matched to the bank transaction when it posts. The receipt then replaces the single lump-sum charge
  in your totals, so nothing is counted twice.
- **Everything is in one SQLite file** (`dev.db`) plus a folder of receipt and fund photos (`storage/`).
  That is all you need to back up.
- **Timezone.** All month and day boundaries use one timezone (`APP_TIMEZONE`).

[architecture/architecture.md](architecture/architecture.md) has the system diagram and full feature list. [docs/DESIGN.md](docs/DESIGN.md) is the full specification, including the data model and every algorithm.

## What you need

- **Node.js 22 or newer** and a computer that can stay on (a home PC, mini PC, Raspberry Pi or a VPS).
- An **[Anthropic API key](https://console.anthropic.com/)** for receipt reading and categorization.
  Usage and estimated cost are shown under Settings.
- A **[Plaid](https://dashboard.plaid.com/) developer account** to sync banks. Plaid's Sandbox
  (fake banks) is free and good for trying the app out; real banks require Plaid's production
  access, whose availability and pricing are decided by Plaid.

## Quick start

```bash
git clone https://github.com/sskaar/Financial-Skaaring.git budgeting
cd budgeting
npm install
npm run setup
```

`npm run setup` is an interactive walkthrough that does everything in one pass:

1. Asks for the **household password** (stored only as a hash) and generates the two secrets the app needs.
2. Asks for your **timezone**.
3. Asks for your **Anthropic API key** (receipts and categorization).
4. Asks for your **Plaid** client ID, secret and environment, then checks them with Plaid before saving.
5. Optionally sets a **backup folder**.
6. Creates the database and loads the starter budget (groups and lines, including Tithe/Charity, with
   no accounts, names or transactions in it).
7. Optionally lets you **add accounts by hand**, then offers to build and start the app.

It is safe to run again: anything already in `.env` is kept unless you choose to change it. To start
later: `npm run build && npm start`, then open http://localhost:3000. For development with hot
reload use `npm run dev`.

Prefer to do it by hand? Copy `.env.example` to `.env`, fill it in (see Configuration), then run
`npx prisma migrate deploy` and `npx prisma db seed`. `npm run hash-password -- "<password>"`
prints the password hash. If `AUTH_PASSWORD_HASH` or `AUTH_SESSION_SECRET` is missing, every page
stays locked by design.

### Getting Plaid keys

1. Create a developer account at https://dashboard.plaid.com/.
2. Copy the **client ID** and **secret** from Team Settings > Keys. Use the Sandbox secret first.
3. In Sandbox, link a bank in the app and sign in with Plaid's test credentials
   (`user_good` / `pass_good`). The accounts and transactions are fake, which makes it a safe way to
   explore the app.
4. For real banks, request Production access in the Plaid dashboard, then switch `PLAID_ENV` to
   `production` and use the production secret. Many banks sign in on their own website and return
   you to the app, which needs an HTTPS address listed under **Allowed redirect URIs** in the Plaid
   dashboard, set as `PLAID_REDIRECT_URI`.

### Trying it without real bank data

Set `PLAID_ENV="sandbox"` and link a test bank (see [Getting Plaid keys](#getting-plaid-keys)). You
get realistic fake accounts and transactions, so you can explore the Review queue, Activity and Trends
without touching a real account. To start over, stop the app, delete `dev.db` and run
`npx prisma migrate deploy && npx prisma db seed`.

### First steps in the app

1. **Settings:** connect your banks (**Connect a bank account**), or add an account by hand and link
   it later. Accounts are never pre-created.
2. **Budget:** add your paychecks under Income, then set a planned amount for each line until the
   top banner says every dollar is assigned. Rename, add or remove groups and lines to fit your life.
3. **Review:** work through the cards. Choose a category, or accept the suggestion.
4. **Receipts:** take a photo of a receipt; it is read, split into line items, and matched to the
   transaction when it posts.
5. **Funds** and **Subscriptions** are optional; **Trends** fills in as months accumulate.
6. At month end, use the roll-forward form on the Budget page to start the next month from the
   current one.

## Using it day to day

- **Dashboard:** this month at a glance: planned vs spent per line, an overspend banner, upcoming
  subscription renewals, how many transactions need review, and a button to sync banks now.
- **Budget:** edit planned amounts, add paychecks, and roll the month forward. The banner shows how many
  dollars are still unassigned. Confirming a month with a nonzero balance warns you but never blocks you.
- **Review:** new or uncertain transactions appear as cards. Choose the category, accept the suggestion,
  or mark something as kept out of the budget.
- **Activity:** search and filter every transaction, open one to recategorize it, add a note or keep it
  out of the budget. One-off spending such as a move or a medical bill can be excluded; the row stays so
  the next sync does not re-import it.
- **Receipts:** photograph a receipt from your phone. Line items are categorized and attached to the
  matching transaction.
- **Funds:** savings goals with an icon or your own photo. Leftover money from each month sweeps into a
  shared Savings Pool, which you can allocate into any Fund by hand.
- **Subscriptions:** recurring charges with the next renewal and monthly and yearly cost. The app suggests
  ones it finds, and flags price changes and renewals that did not arrive.
- **Trends:** planned vs spent over time, any category across months, and the biggest movers.
- **Money:** balances of your accounts over time.
- **Settings:** accounts, bank connections, sync status, and AI usage with estimated cost.
- **Demo button:** blurs every number so you can show the app to someone without sharing your figures.

## Configuration

All settings live in `.env`; [.env.example](.env.example) is the full reference.

| Variable | Required | Purpose |
|---|---|---|
| `DATABASE_URL` | yes | SQLite file, `file:./dev.db` by default |
| `AUTH_PASSWORD_HASH` | yes | Household password hash (written by `npm run setup`) |
| `AUTH_SESSION_SECRET` | yes | Signs login cookies. Set once; changing it logs everyone out |
| `ANTHROPIC_API_KEY` | for receipts and AI categorization | Server-side only |
| `PLAID_CLIENT_ID`, `PLAID_SECRET`, `PLAID_ENV` | for bank sync | `sandbox` or `production` |
| `PLAID_REDIRECT_URI` | for some real banks | HTTPS URL registered in the Plaid dashboard |
| `DATA_ENCRYPTION_KEY` | for bank sync | 64 hex characters; encrypts stored Plaid tokens |
| `APP_TIMEZONE` | no | IANA timezone for month and day windows. Default `America/Chicago` |
| `BACKUP_DEST_DIR`, `BACKUP_RETENTION_DAYS` | no | Where backups go and how long they are kept |

Choose `APP_TIMEZONE` before you sync anything and leave it alone afterwards.

## Commands

| Command | What it does |
|---|---|
| `npm run setup` | Interactive first-time setup (safe to rerun) |
| `npm run dev` | Development server with hot reload |
| `npm run build` / `npm start` | Production build / serve it on port 3000, all interfaces |
| `npm run plaid-sync` | Pull new transactions from every linked bank (safe to repeat) |
| `npm run backup` | Snapshot the database and photos into `BACKUP_DEST_DIR` |
| `npm run hash-password -- "<pw>"` | Print a password hash (to change the password by hand) |
| `npm run encrypt-secrets` | Encrypt any stored bank tokens that are still plain text |
| `npm test` / `npm run typecheck` / `npm run lint` | Tests, types, lint |

## Hosting it so your phones can reach it

The app is meant for a private network, not the open internet. The simplest free way to reach it from
your phones, anywhere, is **[Tailscale](https://tailscale.com)**: a private network between your own
devices. Nothing is opened on your router and nothing is exposed publicly.

### 1. Run it on the host machine

```bash
npm run build
npm start        # listens on all interfaces, port 3000
```

Check it at http://localhost:3000 on the host first.

### 2. Put the host and your phones on one Tailscale network

1. Create a free account at https://login.tailscale.com/ (sign in with Google, Microsoft, Apple or GitHub).
2. Install Tailscale on the **host machine** (https://tailscale.com/download) and sign in.
3. Install the **Tailscale app** on each phone (App Store or Google Play) and sign in with the **same
   account**. Others in the household can use the same account on their phone, or you can share the host
   machine with their own account from the Tailscale admin console.
4. In the Tailscale app or the admin console (https://login.tailscale.com/admin/machines), note the host's
   **name** and its **100.x.y.z address**.
5. On a phone with Tailscale switched on, open `http://<host-name-or-100.x.y.z>:3000`, sign in with the
   household password, then use **Share > Add to Home Screen** (iPhone Safari) or **Install app**
   (Android Chrome).

Traffic between your devices is already encrypted end to end by Tailscale, even though the address starts
with `http://`.

If the phone cannot connect, allow inbound TCP port 3000 on the host firewall for private networks. On
Windows, in an administrator PowerShell:

```powershell
New-NetFirewallRule -DisplayName "Budgeting App" -Direction Inbound -Protocol TCP -LocalPort 3000 -Action Allow -Profile Private
```

### 3. HTTPS (needed for some real banks)

Banks that sign in through their own website (Plaid's OAuth flow) need an **https** return address.
Tailscale can provide one for free: enable **MagicDNS** and **HTTPS Certificates** in the admin console
(DNS page), then run `tailscale serve --bg 3000` on the host. The app is then available at
`https://<host-name>.<your-tailnet>.ts.net`. Put that address plus `/settings` in `PLAID_REDIRECT_URI` and in
Plaid's Allowed redirect URIs, and use it on your phones from then on.

### 4. Keep it running after reboots and crashes

**Windows** (no administrator rights needed). Run each once from the project folder in PowerShell:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\register-server-task.ps1     # keep-alive, checks every 2 minutes
powershell -ExecutionPolicy Bypass -File scripts\register-plaid-sync-task.ps1 # daily 3am bank sync
powershell -ExecutionPolicy Bypass -File scripts\register-backup-task.ps1     # daily 3:30am backup
```

The server task starts the app whenever nothing is listening on port 3000, so it recovers from a crash and,
after a reboot, as soon as you sign in to Windows. It cannot start before anyone signs in; for that, run the
app as a service with [NSSM](https://nssm.cc) or `pm2` instead. Logs go to `logs/`. Also set the PC not to
sleep.

**Linux:** use `pm2` (or a systemd unit), plus cron for the sync and backup.

```bash
npm i -g pm2
pm2 start npm --name budget -- start && pm2 save && pm2 startup   # then run the command pm2 prints
crontab -e   # add these two lines:
0 3 * * *  cd /path/to/budgeting && npm run plaid-sync >> logs/plaid-sync.log 2>&1
30 3 * * * cd /path/to/budgeting && npm run backup >> logs/backup.log 2>&1
```

**macOS:** the same `pm2` and cron lines work, or use `launchd`.

Syncing is safe to repeat, and the dashboard has a sync-now button.

### Backups

`npm run backup` copies the database (using SQLite's online backup, safe while the app runs) and
your receipt photos into a timestamped folder under `BACKUP_DEST_DIR`, and removes ones older than
`BACKUP_RETENTION_DAYS`. Schedule it daily and point it at a location that is not the same disk as
the app. Keep a copy of `DATA_ENCRYPTION_KEY` somewhere safe outside the backups: without it, saved
bank connections cannot be decrypted and each bank must be linked again.

**Restoring.** Stop the app, then copy `dev.db` from the backup folder over the one in the project
folder (delete any `dev.db-wal` and `dev.db-shm` beside it), copy the backup's `receipts` and `funds`
folders into `storage/`, make sure `.env` has the same `DATA_ENCRYPTION_KEY` as before, and start the
app again.

### Updating

```bash
git pull
npm install
npx prisma migrate deploy
npm run build
# restart the server
```

## What it costs

- **The software:** free (Apache 2.0).
- **Hosting:** whatever machine you already have, or a small VPS.
- **Anthropic:** pay per use. Categorizing a transaction is a small text request and reading a receipt is
  an image request; Settings shows token counts and an estimated cost for each, so you can watch it. Rules
  and history are tried before the AI, so cost falls as the app learns.
- **Plaid:** Sandbox is free. Production access and pricing are set by Plaid and may require an
  application, so check their current terms before you rely on it.

## Troubleshooting

| Symptom | Likely cause and fix |
|---|---|
| Every page redirects to the login, or you cannot sign in | `AUTH_PASSWORD_HASH` or `AUTH_SESSION_SECRET` is empty. Run `npm run setup` again. |
| Everyone was logged out | `AUTH_SESSION_SECRET` changed. Set it once and leave it. |
| "Connect a bank account" fails | Check `PLAID_CLIENT_ID`, `PLAID_SECRET` and that `PLAID_ENV` matches the secret you used. Rerun `npm run setup` to test them. |
| A real bank sends you away and then errors | Set `PLAID_REDIRECT_URI` to an HTTPS address and register the same address in the Plaid dashboard. |
| Bank connections stop working after a restore | `DATA_ENCRYPTION_KEY` differs from the one the tokens were saved with. Restore the original key, or link the banks again. |
| Receipts or suggestions never appear | `ANTHROPIC_API_KEY` is empty or invalid. Settings lists recent AI calls. |
| Phone cannot open the app | Both devices must be on the same Tailscale network. If it still fails, allow inbound TCP port 3000 in the host firewall for your private network. |
| The phone shows an old version after an update | Close and reopen the home-screen app; the service worker refreshes pages on the next load. |
| "database is locked" | Two heavy writes collided; retry. Avoid copying `dev.db` while the app runs. Use `npm run backup`. |
| `npm install` fails building `better-sqlite3` | Use Node 22 or newer; on Linux install a C++ toolchain (`build-essential`). |

## FAQ

**Can two people use it at the same time?** Yes. Both sign in with the same password and see the same budget.

**Can I use it without Plaid?** Not for transactions: Plaid is the only source. You can still keep accounts,
a budget and receipts, but spending will not appear without a connection.

**Does it work outside the US?** Plaid supports a limited set of countries and banks; check their
coverage. The timezone is configurable, and amounts are shown in dollars.

**Is my bank password stored?** No. Plaid handles the sign-in; the app stores only an access token, and it is
encrypted with `DATA_ENCRYPTION_KEY`.

**How do I change the password?** Run `npm run setup` and answer yes to changing it.

**How do I move to a new computer?** Install the project there, copy `.env`, `dev.db` and `storage/`
across, and start it.

## Privacy and security

- Your data stays on your machine except for what a single request needs: a receipt image or a
  transaction description goes to Anthropic, and Plaid handles bank access.
- `.env`, the database, receipt photos and backups are gitignored. Never commit them.
- The login is one shared password with a signed cookie, and the app is designed to sit behind a
  private network such as Tailscale. Do not expose it publicly without adding HTTPS and your own
  protection in front of it.

## Development

Next.js App Router, TypeScript (strict), Prisma with SQLite, Tailwind, TanStack Query, Zod, Vitest.
Tests use a throwaway SQLite file and never touch your `dev.db`. CI runs typecheck, lint and tests.

```
src/app/          pages and components
src/server/       logic: budget, categorization, receipts, plaid, import (helpers), subscriptions,
                  transactions, wealth, auth, ai
prisma/           schema, migration and starter-budget seed
scripts/          setup, backup, sync and hosting helpers
docs/DESIGN.md    the specification
```

Contributions are welcome: open an issue before a large change, keep one concern per pull request, and add
tests (the dedup and budget math are the highest priority).

```bash
npm test             # unit tests (Vitest)
npm run typecheck    # TypeScript
npm run lint
```

The design is documented in [docs/DESIGN.md](docs/DESIGN.md), and [CLAUDE.md](CLAUDE.md) lists the
rules contributors follow, such as money always being integer cents and totals always being derived
rather than stored. Server logic lives in `src/server/` as small, tested modules; pages and
components live in `src/app/`.

## License

[Apache License 2.0](LICENSE). Anyone may use, modify and share this software, including commercially, as long as they keep the license and copyright notices and mark their changes. Contributors keep ownership of their own work; nothing here transfers ownership of the project to anyone who uses it. The software is provided without warranty.
