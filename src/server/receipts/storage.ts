/**
 * Local, private receipt-image storage (docs/DESIGN.md §12: receipt images
 * are private household data; the phase task explicitly calls out that this
 * must NOT default to `public/`, which Next.js serves statically with no
 * server-side gate). Files here are only ever read back out through the
 * dynamic route handler at src/app/api/receipts/[id]/image/route.ts, which
 * can later grow an auth check (DESIGN.md §12/§15 item 4, still OPEN and out
 * of scope for this phase) without moving anything on disk.
 *
 * Deliberately a plain `node:fs/promises`-backed module, not a DB-tracked
 * blob store — Receipt.imagePath (§6) already carries everything needed to
 * find a file back on disk, and CLAUDE.md's "never store computed values"
 * rule doesn't apply to file bytes.
 */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

/** All receipt images live under this directory (gitignored — see .gitignore). */
export const RECEIPT_STORAGE_ROOT = path.join(process.cwd(), "storage", "receipts");

// The image formats this whole receipt pipeline accepts end-to-end. This
// happens to be the same 4 formats src/server/ai/adapter.ts's
// `extractReceipt` accepts from the Anthropic vision API — both represent
// "common web/phone camera photo formats" independently, so the two lists
// are kept separate (no cross-import between src/server/ai/ and
// src/server/receipts/) rather than sharing one "canonical" constant.
const EXTENSION_BY_MIME = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
} as const;

const MIME_BY_EXTENSION: Record<string, string> = Object.fromEntries(
  Object.entries(EXTENSION_BY_MIME).map(([mime, ext]) => [ext, mime]),
);

export type SupportedReceiptMime = keyof typeof EXTENSION_BY_MIME;

export function isSupportedReceiptMime(mime: string): mime is SupportedReceiptMime {
  return Object.prototype.hasOwnProperty.call(EXTENSION_BY_MIME, mime);
}

/**
 * Saves an uploaded receipt image to local storage and returns the
 * `imagePath` to store on the Receipt row (docs/DESIGN.md §6) — a bare
 * filename, relative to `RECEIPT_STORAGE_ROOT`, never an absolute path.
 * The filename's extension is derived from `mime` (not the client-supplied
 * original filename, which is untrusted) so the route handler can recover
 * the correct `Content-Type` later without a separate DB column.
 */
export async function saveReceiptImage(image: Buffer, mime: SupportedReceiptMime): Promise<string> {
  await mkdir(RECEIPT_STORAGE_ROOT, { recursive: true });
  const fileName = `${randomUUID()}.${EXTENSION_BY_MIME[mime]}`;
  await writeFile(path.join(RECEIPT_STORAGE_ROOT, fileName), image);
  return fileName;
}

export interface StoredReceiptImage {
  data: Buffer;
  contentType: string;
}

/**
 * Reads a stored receipt image back off disk for the route handler.
 * `imagePath` is internal data we generated ourselves (see
 * `saveReceiptImage`), but this still resolves it strictly against the
 * storage root and refuses anything that would escape it (e.g. a stray
 * `../`) — defense in depth for private household data (§12), cheap enough
 * to always apply.
 */
export async function readReceiptImage(imagePath: string): Promise<StoredReceiptImage> {
  const root = path.resolve(RECEIPT_STORAGE_ROOT);
  const resolved = path.resolve(root, imagePath);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    throw new Error(`Refusing to read receipt image outside storage root: ${JSON.stringify(imagePath)}`);
  }

  const ext = path.extname(imagePath).slice(1).toLowerCase();
  const contentType = MIME_BY_EXTENSION[ext] ?? "application/octet-stream";
  const data = await readFile(resolved);
  return { data, contentType };
}

/**
 * Deletes a stored receipt image. Applies the same containment rule as
 * `readReceiptImage` — refusing anything that resolves outside the storage root
 * (a stray `../`), and the root directory itself — because this one removes
 * files instead of reading them. A file that's already gone is not an error
 * (`force`), so a retry after a partial failure can't get stuck. Never recursive.
 */
export async function deleteReceiptImage(imagePath: string): Promise<void> {
  const root = path.resolve(RECEIPT_STORAGE_ROOT);
  const resolved = path.resolve(root, imagePath);
  if (!resolved.startsWith(root + path.sep)) {
    throw new Error(`Refusing to delete receipt image outside storage root: ${JSON.stringify(imagePath)}`);
  }
  await rm(resolved, { force: true });
}
