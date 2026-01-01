/**
 * Serves a Fund's custom image (docs/DESIGN.md §10.x Funds).
 *
 * Fund images live outside `public/` (see src/server/budget/fundImages.ts) so
 * they are never served statically without passing through the household
 * login — this route sits behind the same src/middleware.ts gate as every
 * other non-login route, unlike the receipts equivalent which predates auth.
 */
import { NextResponse } from "next/server";
import { readFundImage } from "@/server/budget/fundImages";
import { prisma } from "@/server/db";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await params;

  const line = await prisma.budgetLine.findUnique({
    where: { id },
    select: { imagePath: true },
  });

  if (!line?.imagePath) {
    return NextResponse.json({ error: "Fund image not found" }, { status: 404 });
  }

  try {
    const { data, contentType } = await readFundImage(line.imagePath);
    return new NextResponse(new Uint8Array(data), {
      headers: {
        "Content-Type": contentType,
        // Private household data — never cached by a shared/CDN cache. The
        // URL is stable per fund, so `must-revalidate` is what makes a
        // replaced photo show up instead of the browser holding the old one.
        "Cache-Control": "private, max-age=0, must-revalidate",
      },
    });
  } catch (err) {
    console.error(`[funds:image] failed to read image for budget line ${id}:`, err);
    return NextResponse.json({ error: "Fund image not found" }, { status: 404 });
  }
}
