/**
 * Serves a stored receipt image (docs/DESIGN.md §12: receipt images are
 * private household data, so they live outside `public/` and are only ever
 * read back out through this server-side-gated dynamic route — see
 * src/server/receipts/storage.ts's header for the full rationale). No auth
 * check yet (§12/§15 item 4 is still OPEN, out of scope for this phase) —
 * this route is the seam a future auth middleware would sit in front of,
 * without moving the files themselves.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/server/db";
import { readReceiptImage } from "@/server/receipts/storage";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await params;

  const receipt = await prisma.receipt.findUnique({ where: { id } });
  if (!receipt) {
    return NextResponse.json({ error: "Receipt not found" }, { status: 404 });
  }

  try {
    const { data, contentType } = await readReceiptImage(receipt.imagePath);
    return new NextResponse(new Uint8Array(data), {
      headers: {
        "Content-Type": contentType,
        // Private household data — never cached by a shared/CDN cache.
        "Cache-Control": "private, max-age=3600",
      },
    });
  } catch (err) {
    console.error(`[receipts:image] failed to read image for receipt ${id}:`, err);
    return NextResponse.json({ error: "Image not found" }, { status: 404 });
  }
}
