import { readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  FUND_IMAGE_STORAGE_ROOT,
  deleteFundImage,
  isSupportedFundImageMime,
  readFundImage,
  saveFundImage,
} from "../fundImages";

const written: string[] = [];

async function save(bytes: string, mime: Parameters<typeof saveFundImage>[1]) {
  const name = await saveFundImage(Buffer.from(bytes), mime);
  written.push(name);
  return name;
}

afterEach(async () => {
  await Promise.all(
    written.splice(0).map((name) =>
      rm(path.join(FUND_IMAGE_STORAGE_ROOT, name), { force: true }),
    ),
  );
});

describe("isSupportedFundImageMime", () => {
  it("accepts the four ordinary photo formats", () => {
    for (const mime of ["image/jpeg", "image/png", "image/webp", "image/gif"]) {
      expect(isSupportedFundImageMime(mime)).toBe(true);
    }
  });

  it("rejects anything else, including lookalikes and prototype keys", () => {
    for (const mime of ["image/svg+xml", "text/html", "application/pdf", "", "constructor", "toString"]) {
      expect(isSupportedFundImageMime(mime)).toBe(false);
    }
  });
});

describe("saveFundImage / readFundImage", () => {
  it("round-trips bytes and derives Content-Type from the mime, not the filename", async () => {
    const name = await save("fake-png-bytes", "image/png");

    // Bare filename, never a path — this is what lands in BudgetLine.imagePath.
    expect(name).not.toContain("/");
    expect(name).not.toContain("\\");
    expect(name.endsWith(".png")).toBe(true);

    const { data, contentType } = await readFundImage(name);
    expect(data.toString()).toBe("fake-png-bytes");
    expect(contentType).toBe("image/png");
  });

  it("gives every upload a distinct name so one fund never overwrites another", async () => {
    const a = await save("a", "image/jpeg");
    const b = await save("b", "image/jpeg");
    expect(a).not.toBe(b);
    expect((await readFundImage(a)).data.toString()).toBe("a");
    expect((await readFundImage(b)).data.toString()).toBe("b");
  });

  it("refuses to read outside the storage root", async () => {
    // A traversal attempt must be rejected before it ever reaches the disk.
    await expect(readFundImage("../../package.json")).rejects.toThrow(/outside storage root/);
    await expect(readFundImage(path.join("..", "..", ".env"))).rejects.toThrow(/outside storage root/);
  });
});

describe("deleteFundImage", () => {
  it("removes the file", async () => {
    const name = await save("bytes", "image/webp");
    await deleteFundImage(name);
    await expect(readFundImage(name)).rejects.toThrow();
  });

  it("is a no-op when the file is already gone", async () => {
    // Replacing/removing a fund photo must not fail just because the file
    // vanished — the desired end state is already satisfied, and throwing
    // would block the DB update and strand a dangling imagePath.
    const name = await save("bytes", "image/png");
    await deleteFundImage(name);
    await expect(deleteFundImage(name)).resolves.toBeUndefined();
  });

  it("refuses to delete outside the storage root", async () => {
    const canary = path.join(FUND_IMAGE_STORAGE_ROOT, "..", "..", "fund-image-canary.txt");
    await writeFile(canary, "do not delete");
    try {
      await expect(deleteFundImage("../../fund-image-canary.txt")).rejects.toThrow(/outside storage root/);
      expect(await readFile(canary, "utf8")).toBe("do not delete");
    } finally {
      await rm(canary, { force: true });
    }
  });
});
