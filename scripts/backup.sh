#!/usr/bin/env bash
# One-command backup (docs/DESIGN.md §16.5) — cron entry point. Delegates to
# scripts/backup.ts (the real cross-platform logic); this file only pins the
# working directory so it can be pointed at directly from a crontab entry,
# no matter what directory cron invokes it from.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
npm run backup
