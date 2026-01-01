/**
 * One-command backup (docs/DESIGN.md §16.5): snapshots the live SQLite DB
 * plus the receipt-image folder into a timestamped directory under
 * BACKUP_DEST_DIR, then prunes anything older than BACKUP_RETENTION_DAYS.
 *
 * Run via `npm run backup` (wired to a daily scheduled job — see
 * scripts/backup.ps1 for Windows Task Scheduler / scripts/backup.sh for
 * cron). Financial data loss is this app's worst-case failure (CLAUDE.md),
 * so this uses better-sqlite3's own online backup API rather than a raw
 * file copy — safe to run while the app itself is running and writing to
 * the DB, unlike copying the file bytes directly.
 */
import "dotenv/config";
import Database from "better-sqlite3";
import { cp, mkdir, readdir, rm, stat } from "node:fs/promises";
import path from "node:path";

const DEFAULT_DEST_DIR = path.join(process.cwd(), "backups");
const DEFAULT_RETENTION_DAYS = 30;

function resolveDbPath(): string {
  const url = process.env.DATABASE_URL ?? "file:./dev.db";
  const match = /^file:(.+)$/.exec(url);
  if (!match) {
    throw new Error(`Unsupported DATABASE_URL for backup: ${JSON.stringify(url)} (expected "file:...")`);
  }
  return path.resolve(process.cwd(), match[1]);
}

function resolveDestRoot(): string {
  return process.env.BACKUP_DEST_DIR ? path.resolve(process.env.BACKUP_DEST_DIR) : DEFAULT_DEST_DIR;
}

function resolveRetentionDays(): number {
  const raw = process.env.BACKUP_RETENTION_DAYS;
  if (!raw) return DEFAULT_RETENTION_DAYS;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_RETENTION_DAYS;
}

/** e.g. "2026-08-08_20-45-03" — sorts lexicographically in creation order, safe as a folder name. */
function timestampFolderName(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}` +
    `_${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`
  );
}

/** Online backup via SQLite's own backup API — consistent even while the app is mid-write. */
async function backupDatabase(dbPath: string, destDbPath: string): Promise<void> {
  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    await db.backup(destDbPath);
  } finally {
    db.close();
  }
}

/** Receipt images are immutable once written, so a plain recursive copy (no online-backup API needed) is safe. */
async function backupReceiptImages(destReceiptsDir: string): Promise<number> {
  const receiptsRoot = path.join(process.cwd(), "storage", "receipts");
  let entries: string[];
  try {
    entries = await readdir(receiptsRoot);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw err;
  }

  const files = entries.filter((f) => f !== ".gitkeep");
  if (files.length === 0) return 0;

  await mkdir(destReceiptsDir, { recursive: true });
  await cp(receiptsRoot, destReceiptsDir, { recursive: true });
  return files.length;
}

/** Deletes backup folders older than retentionDays so a local/home-machine destination doesn't grow unbounded. */
async function pruneOldBackups(destRoot: string, retentionDays: number): Promise<string[]> {
  let entries: string[];
  try {
    entries = await readdir(destRoot);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }

  const cutoffMs = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
  const pruned: string[] = [];
  for (const entry of entries) {
    const entryPath = path.join(destRoot, entry);
    const info = await stat(entryPath);
    if (info.isDirectory() && info.mtimeMs < cutoffMs) {
      await rm(entryPath, { recursive: true, force: true });
      pruned.push(entry);
    }
  }
  return pruned;
}

async function main(): Promise<void> {
  const dbPath = resolveDbPath();
  const destRoot = resolveDestRoot();
  const retentionDays = resolveRetentionDays();

  const destFolder = path.join(destRoot, timestampFolderName(new Date()));
  await mkdir(destFolder, { recursive: true });

  await backupDatabase(dbPath, path.join(destFolder, "dev.db"));
  const receiptCount = await backupReceiptImages(path.join(destFolder, "receipts"));
  const pruned = await pruneOldBackups(destRoot, retentionDays);

  console.log(`Backup complete: ${destFolder}`);
  console.log(`  - dev.db snapshotted via SQLite's online backup API`);
  console.log(`  - ${receiptCount} receipt image(s) copied`);
  if (pruned.length > 0) {
    console.log(
      `  - pruned ${pruned.length} backup(s) older than ${retentionDays} day(s): ${pruned.join(", ")}`,
    );
  }
  if (!process.env.BACKUP_DEST_DIR) {
    console.log(
      `  - NOTE: writing to the local placeholder ${destRoot}. docs/DESIGN.md §16.5 wants a genuine ` +
        `second location (an external drive or cloud-synced folder) — set BACKUP_DEST_DIR in .env once one is available.`,
    );
  }
}

main().catch((err) => {
  console.error("Backup failed:", err);
  process.exitCode = 1;
});
