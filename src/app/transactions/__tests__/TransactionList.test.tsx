import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TransactionRow } from "@/server/transactions/rows";
import { TransactionList } from "../TransactionList";

vi.mock("../actions", () => ({
  loadMoreTransactionsAction: vi.fn(),
  getTransactionDetailAction: vi.fn(async () => null),
  saveNoteAction: vi.fn(),
  setExcludedAction: vi.fn(),
  changeCategoryAction: vi.fn(),
  saveRecoupAction: vi.fn(),
  saveCountsTowardAction: vi.fn(),
  startWatchAction: vi.fn(),
  stopWatchAction: vi.fn(),
}));

// jsdom has no IntersectionObserver; the list falls back to its Show more button.
beforeEach(() => {
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      disconnect() {}
      unobserve() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function row(overrides: Partial<TransactionRow>): TransactionRow {
  return {
    id: "r",
    day: "2026-12-04",
    title: "Store",
    rawDescription: "STORE",
    amountCents: -1000,
    status: "posted",
    accountName: "Checking",
    kind: "spending",
    categoryGroup: "Food",
    categoryLabel: "Groceries",
    splitItemCount: null,
    reviewed: true,
    excluded: false,
    recoupCents: 0,
    countsTowardMonth: null,
    receiptId: null,
    note: "",
    ...overrides,
  };
}

const base = {
  query: "",
  today: "2026-12-04",
  groups: [],
  filtersActive: false,
};

describe("TransactionList", () => {
  it("groups rows under day headings and labels each kind", () => {
    render(
      <TransactionList
        {...base}
        initialCursor={null}
        initialRows={[
          row({ id: "a", title: "Chipotle", day: "2026-12-04" }),
          row({ id: "b", title: "Paycheck", day: "2026-12-03", kind: "income", amountCents: 250000, categoryGroup: null, categoryLabel: null }),
          row({ id: "c", title: "To Savings", day: "2026-12-03", kind: "transfer", amountCents: -50000, categoryGroup: null, categoryLabel: null }),
          row({ id: "d", title: "Mystery", day: "2026-12-02", categoryGroup: null, categoryLabel: null, reviewed: false }),
          row({ id: "e", title: "Costco", day: "2026-12-02", categoryGroup: null, categoryLabel: null, splitItemCount: 12 }),
        ]}
      />,
    );
    expect(screen.getByText("Today")).toBeTruthy();
    expect(screen.getByText("Yesterday")).toBeTruthy();
    expect(screen.getByText("Wed, Dec 2")).toBeTruthy();
    expect(screen.getByText("Groceries")).toBeTruthy();
    expect(screen.getByText("Income")).toBeTruthy();
    expect(screen.getByText("Transfer")).toBeTruthy();
    expect(screen.getByText("Uncategorized")).toBeTruthy();
    expect(screen.getByText("To review")).toBeTruthy();
    expect(screen.getByText("Split · 12 items")).toBeTruthy();
    // Money in reads with a plus; spending does not.
    expect(screen.getByText("+$2,500.00")).toBeTruthy();
    // Three $10.00 rows, plus the Dec 4 day total in its heading.
    expect(screen.getAllByText("$10.00")).toHaveLength(4);
  });

  it("marks pending and kept-out rows", () => {
    render(
      <TransactionList
        {...base}
        initialCursor={null}
        initialRows={[row({ id: "p", status: "pending" }), row({ id: "x", title: "Wedding", excluded: true })]}
      />,
    );
    expect(screen.getByText("Pending")).toBeTruthy();
    expect(screen.getByText("Out of budget")).toBeTruthy();
  });

  it("shows an empty state, with a reset link only when filters are active", () => {
    const { rerender } = render(<TransactionList {...base} initialCursor={null} initialRows={[]} />);
    expect(screen.getByText("No transactions found")).toBeTruthy();
    expect(screen.queryByText("Reset filters")).toBeNull();
    rerender(<TransactionList {...base} initialCursor={null} initialRows={[]} filtersActive />);
    expect(screen.getByText("Reset filters")).toBeTruthy();
  });

  it("appends the next page for the same filters and never repeats a row", async () => {
    const { loadMoreTransactionsAction } = await import("../actions");
    vi.mocked(loadMoreTransactionsAction).mockResolvedValueOnce({
      rows: [row({ id: "a", title: "Already here" }), row({ id: "n", title: "Next page", day: "2026-12-01" })],
      nextCursor: null,
    });
    render(
      <TransactionList
        {...base}
        query="range=all"
        initialCursor="2026-12-04|a"
        initialRows={[row({ id: "a", title: "Already here" })]}
      />,
    );
    await act(async () => {
      fireEvent.click(screen.getByText("Show more"));
    });
    await waitFor(() => expect(screen.getByText("Next page")).toBeTruthy());
    expect(loadMoreTransactionsAction).toHaveBeenCalledWith("range=all", "2026-12-04|a");
    expect(screen.getAllByText("Already here")).toHaveLength(1);
    expect(screen.queryByText("Show more")).toBeNull();
  });

  it("opens the detail sheet for a tapped row and closes it with Escape", async () => {
    render(<TransactionList {...base} initialCursor={null} initialRows={[row({ id: "a", title: "Chipotle" })]} />);
    await act(async () => {
      fireEvent.click(screen.getByText("Chipotle"));
    });
    expect(screen.getByRole("dialog", { name: "Chipotle" })).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
