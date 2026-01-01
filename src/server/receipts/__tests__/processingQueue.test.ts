import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MAX_CONCURRENT_RECEIPTS,
  PROCESSING_WINDOW_MS,
  createReceiptProcessor,
  receiptProcessingState,
} from "@/server/receipts/processingQueue";

/**
 * The background queue is what lets a second receipt be scanned while the first
 * is still being read. These are the ways it could go wrong quietly: processing
 * one receipt twice (duplicate line items), running too many at once, or one
 * failure stopping the rest.
 */

/** A `run` the test controls: each call parks until `release(id)` is called. */
function controllableRun() {
  const started: string[] = [];
  const releases = new Map<string, () => void>();
  let inFlight = 0;
  let peak = 0;
  const run = (id: string) =>
    new Promise<void>((resolve) => {
      started.push(id);
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      releases.set(id, () => {
        inFlight -= 1;
        resolve();
      });
    });
  return {
    run,
    started,
    peak: () => peak,
    release: (id: string) => releases.get(id)?.(),
  };
}

/** Lets queued microtasks (the queue's promise chain) run. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("createReceiptProcessor", () => {
  it("starts a receipt right away and tracks it until it finishes", async () => {
    const c = controllableRun();
    const processor = createReceiptProcessor({ run: c.run, maxConcurrent: 3 });

    processor.start("r1");
    await flush();

    expect(c.started).toEqual(["r1"]);
    expect(processor.isActive("r1")).toBe(true);

    c.release("r1");
    await flush();
    expect(processor.isActive("r1")).toBe(false);
  });

  it("runs a second receipt while the first is still processing (the point of the queue)", async () => {
    const c = controllableRun();
    const processor = createReceiptProcessor({ run: c.run, maxConcurrent: 3 });

    processor.start("first");
    processor.start("second");
    await flush();

    expect(c.started).toEqual(["first", "second"]);
    expect(processor.isActive("first")).toBe(true);
    expect(processor.isActive("second")).toBe(true);
  });

  it("never processes the same receipt twice at once, however many times it is started", async () => {
    const c = controllableRun();
    const processor = createReceiptProcessor({ run: c.run, maxConcurrent: 3 });

    processor.start("r1");
    processor.start("r1");
    processor.start("r1");
    await flush();

    expect(c.started).toEqual(["r1"]);
  });

  it("allows a receipt to be started again once its earlier run has finished", async () => {
    const c = controllableRun();
    const processor = createReceiptProcessor({ run: c.run, maxConcurrent: 3 });

    processor.start("r1");
    await flush();
    c.release("r1");
    await flush();
    processor.start("r1");
    await flush();

    expect(c.started).toEqual(["r1", "r1"]);
  });

  it("caps how many run at once and works through the rest as slots free up", async () => {
    const c = controllableRun();
    const processor = createReceiptProcessor({ run: c.run, maxConcurrent: 2 });

    for (const id of ["a", "b", "c", "d"]) processor.start(id);
    await flush();
    expect(c.started).toEqual(["a", "b"]); // c and d wait their turn
    expect(processor.isActive("c")).toBe(true); // queued counts as active, so it can't be re-queued

    c.release("a");
    await flush();
    expect(c.started).toEqual(["a", "b", "c"]);

    c.release("b");
    c.release("c");
    await flush();
    expect(c.started).toEqual(["a", "b", "c", "d"]);
    c.release("d");
    await flush();

    expect(c.peak()).toBe(2);
    expect(processor.isActive("d")).toBe(false);
  });

  it("a failing receipt is logged and cleared, and does not stop the ones behind it", async () => {
    const seen: string[] = [];
    const processor = createReceiptProcessor({
      maxConcurrent: 1,
      run: async (id) => {
        seen.push(id);
        if (id === "bad") throw new Error("boom");
      },
    });

    processor.start("bad");
    processor.start("good");
    await flush();
    await flush();

    expect(seen).toEqual(["bad", "good"]);
    expect(processor.isActive("bad")).toBe(false);
    expect(processor.isActive("good")).toBe(false);
    expect(console.error).toHaveBeenCalled();
  });

  it("survives a run that throws synchronously", async () => {
    const processor = createReceiptProcessor({
      maxConcurrent: 1,
      run: () => {
        throw new Error("sync boom");
      },
    });

    processor.start("r1");
    await flush();

    expect(processor.isActive("r1")).toBe(false);
  });

  it("uses a sensible default cap", () => {
    expect(MAX_CONCURRENT_RECEIPTS).toBeGreaterThanOrEqual(2);
  });
});

describe("receiptProcessingState", () => {
  const now = new Date("2026-11-14T12:00:00Z");
  const fresh = new Date(now.getTime() - 30_000);
  const old = new Date(now.getTime() - PROCESSING_WINDOW_MS - 1000);
  const idle = { start: () => undefined, isActive: () => false };
  const busy = { start: () => undefined, isActive: () => true };

  it("is done once the pipeline has finished (reconciled or unmatched)", () => {
    expect(receiptProcessingState({ id: "r", status: "reconciled", createdAt: old }, idle, now)).toBe("done");
    expect(receiptProcessingState({ id: "r", status: "unmatched", createdAt: old }, idle, now)).toBe("done");
  });

  it("is processing while this process is working on it, however old it is", () => {
    expect(receiptProcessingState({ id: "r", status: "unprocessed", createdAt: old }, busy, now)).toBe("processing");
    expect(receiptProcessingState({ id: "r", status: "extracted", createdAt: old }, busy, now)).toBe("processing");
  });

  it("is processing for a freshly uploaded receipt nothing here is tracking yet", () => {
    expect(receiptProcessingState({ id: "r", status: "unprocessed", createdAt: fresh }, idle, now)).toBe("processing");
  });

  it("is stalled when it is unfinished, old, and nothing is working on it — so Retry is offered", () => {
    expect(receiptProcessingState({ id: "r", status: "unprocessed", createdAt: old }, idle, now)).toBe("stalled");
    expect(receiptProcessingState({ id: "r", status: "extracted", createdAt: old }, idle, now)).toBe("stalled");
  });
});
