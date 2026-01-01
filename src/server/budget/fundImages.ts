/**
 * Local, private Fund-image storage (docs/DESIGN.md §10.x Funds, §12 privacy).
 *
 * Deliberately mirrors src/server/receipts/storage.ts rather than sharing a
 * module with it: same shape, different lifecycle. A receipt image is
 * write-once evidence tied to a Receipt row; a Fund image is a mutable piece
 * of decoration the household can replace or remove at will, which is why
 * this module has `deleteFundImage` and that one doesn't. Keeping them
 * separate also keeps `storage/funds` and `storage/receipts` independently
 * prunable by the backup script.
 *
 * Files live OUTSIDE `public/` for the same reason receipts do: anything in
 * `public/` is served statically by Next with no server-side gate, and this
 * app is entirely behind a household login (§12). They are read back only
 * through src/app/api/funds/[id]/image/route.ts, which sits behind the same
 * middleware as every other route.
 */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

/** All Fund images live under this directory (gitignored — see .gitignore). */
export const FUND_IMAGE_STORAGE_ROOT = path.join(process.cwd(), "storage", "funds");

// Ordinary phone-camera / web photo formats. Intentionally the same four the
// receipt pipeline accepts, but declared independently here — these two lists
// answer different questions ("what can Claude's vision API read" vs. "what
// can a browser display as a fund thumbnail") and shouldn't move together.
const EXTENSION_BY_MIME = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
} as const;

const MIME_BY_EXTENSION: Record<string, string> = Object.fromEntries(
  Object.entries(EXTENSION_BY_MIME).map(([mime, ext]) => [ext, mime]),
);

export type SupportedFundImageMime = keyof typeof EXTENSION_BY_MIME;

export function isSupportedFundImageMime(mime: string): mime is SupportedFundImageMime {
  return Object.prototype.hasOwnProperty.call(EXTENSION_BY_MIME, mime);
}

/** Largest accepted upload. Comfortably above a modern phone photo, well under
 *  next.config.ts's 15mb Server Action body limit. */
export const MAX_FUND_IMAGE_BYTES = 8 * 1024 * 1024;

/**
 * Saves an uploaded Fund image and returns the bare filename to store in
 * `BudgetLine.imagePath` — relative to FUND_IMAGE_STORAGE_ROOT, never an
 * absolute path. The extension comes from the validated `mime`, not from the
 * client-supplied filename (which is untrusted), so the route handler can
 * recover the Content-Type later without another DB column.
 */
export async function saveFundImage(image: Buffer, mime: SupportedFundImageMime): Promise<string> {
  await mkdir(FUND_IMAGE_STORAGE_ROOT, { recursive: true });
  const fileName = `${randomUUID()}.${EXTENSION_BY_MIME[mime]}`;
  await writeFile(path.join(FUND_IMAGE_STORAGE_ROOT, fileName), image);
  return fileName;
}

export interface StoredFundImage {
  data: Buffer;
  contentType: string;
}

/**
 * Resolves `imagePath` strictly inside the storage root, refusing anything
 * that escapes it. These paths are values we generated ourselves, but this is
 * cheap defense-in-depth against a hand-edited DB row or a future code path
 * that forwards user input here by mistake.
 */
function resolveInsideRoot(imagePath: string): string {
  const root = path.resolve(FUND_IMAGE_STORAGE_ROOT);
  const resolved = path.resolve(root, imagePath);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    throw new Error(`Refusing to touch fund image outside storage root: ${JSON.stringify(imagePath)}`);
  }
  return resolved;
}

/** Reads a stored Fund image back off disk for the route handler. */
export async function readFundImage(imagePath: string): Promise<StoredFundImage> {
  const resolved = resolveInsideRoot(imagePath);
  const ext = path.extname(imagePath).slice(1).toLowerCase();
  const contentType = MIME_BY_EXTENSION[ext] ?? "application/octet-stream";
  const data = await readFile(resolved);
  return { data, contentType };
}

/**
 * Deletes a stored Fund image. Never throws for an already-missing file: this
 * runs when a household replaces or removes a fund photo, and a file that is
 * already gone means the desired end state is satisfied. Failing there would
 * block the DB update and leave the row pointing at a file that doesn't exist.
 */
export async function deleteFundImage(imagePath: string): Promise<void> {
  const resolved = resolveInsideRoot(imagePath);
  try {
    await unlink(resolved);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
    throw err;
  }
}
