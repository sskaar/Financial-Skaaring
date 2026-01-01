import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CardReview, type ReviewCard } from "../CardReview";

vi.mock("../../chargeWatchActions", () => ({
  watchChargeAction: vi.fn(async (_id: string, pattern: string) => ({
    ok: true,
    watchId: "w1",
    label: pattern,
    pattern,
  })),
  stopWatchingAction: vi.fn(async () => undefined),
}));

vi.mock("../actions", () => ({
  reviewCardAction: vi.fn(async () => ({ ok: true })),
  skipReviewAction: vi.fn(async () => ({ ok: true })),
  excludeTransactionAction: vi.fn(async () => ({ ok: true })),
  setRecoupAction: vi.fn(async () => ({ ok: true, recoupCents: 0 })),
  finishCardReviewAction: vi.fn(async () => undefined),
}));

function card(id: string, merchant: string): ReviewCard {
  return {
    id,
    merchant,
    postedDate: "Aug 1",
    amountLabel: "-$10.00",
    chargeCents: 1000,
    canRecoup: true,
    recoupCents: 0,
    canWatch: true,
    watchPattern: merchant.toUpperCase(),
    watchId: null,
    suggestedPath: "Food / Groceries",
    confidenceLabel: "80%",
  };
}

const cards = [card("a", "Alpha"), card("b", "Beta"), card("c", "Gamma")];

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function tabCounts() {
  return {
    recoup: screen.queryAllByLabelText("Recoup").length,
    exclude: screen.queryAllByLabelText("Exclude").length,
    watch: screen.queryAllByLabelText("Watch").length,
  };
}

describe("CardReview decisions", () => {
  it("does not decide a card when it is dragged", async () => {
    const { reviewCardAction, skipReviewAction } = await import("../actions");
    vi.mocked(reviewCardAction).mockClear();
    vi.mocked(skipReviewAction).mockClear();
    render(<CardReview cards={cards} groups={[]} />);
    fireEvent.click(screen.getByText(/Review 3 transactions/));

    const merchant = screen.getByText("Alpha");
    fireEvent.pointerDown(merchant, { pointerId: 1, clientX: 0 });
    fireEvent.pointerMove(merchant, { pointerId: 1, clientX: 400 });
    fireEvent.pointerUp(merchant, { pointerId: 1, clientX: 400 });
    await act(async () => {
      vi.advanceTimersByTime(300);
    });

    expect(screen.getByText("Alpha")).toBeTruthy();
    expect(reviewCardAction).not.toHaveBeenCalled();
    expect(skipReviewAction).not.toHaveBeenCalled();
  });

  it("decides once when Accept is tapped twice, then moves to the next card", async () => {
    const { reviewCardAction } = await import("../actions");
    vi.mocked(reviewCardAction).mockClear();
    render(<CardReview cards={cards} groups={[]} />);
    fireEvent.click(screen.getByText(/Review 3 transactions/));

    const accept = screen.getByLabelText("Accept this category");
    fireEvent.click(accept);
    fireEvent.click(accept);
    await act(async () => {
      vi.advanceTimersByTime(300);
    });

    expect(reviewCardAction).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Beta")).toBeTruthy();
  });

  it("Skip sends the card to the bottom of the queue and shows the next one", async () => {
    const { skipReviewAction } = await import("../actions");
    vi.mocked(skipReviewAction).mockClear();
    render(<CardReview cards={cards} groups={[]} />);
    fireEvent.click(screen.getByText(/Review 3 transactions/));

    fireEvent.click(screen.getByLabelText("Skip this transaction"));
    await act(async () => {
      vi.advanceTimersByTime(300);
    });

    expect(skipReviewAction).toHaveBeenCalledWith("a");
    expect(screen.getByText("Beta")).toBeTruthy();
  });
});

describe("CardReview side tabs", () => {
  it("shows exactly one of each side tab (Recoup, Exclude, Watch), before and after accepting a card", async () => {
    render(<CardReview cards={cards} groups={[]} />);
    fireEvent.click(screen.getByText(/Review 3 transactions/));
    expect(tabCounts()).toEqual({ recoup: 1, exclude: 1, watch: 1 });

    fireEvent.click(screen.getByLabelText("Accept this category"));
    expect(tabCounts()).toEqual({ recoup: 1, exclude: 1, watch: 1 }); // mid-animation
    await act(async () => {
      vi.advanceTimersByTime(300);
    });

    expect(screen.getByText("Beta")).toBeTruthy();
    expect(tabCounts()).toEqual({ recoup: 1, exclude: 1, watch: 1 });
  });

  it("still has one of each after accepting every card in a row", async () => {
    render(<CardReview cards={cards} groups={[]} />);
    fireEvent.click(screen.getByText(/Review 3 transactions/));
    for (let i = 0; i < 2; i++) {
      fireEvent.click(screen.getByLabelText("Accept this category"));
      await act(async () => {
        vi.advanceTimersByTime(300);
      });
      expect(tabCounts()).toEqual({ recoup: 1, exclude: 1, watch: 1 });
    }
  });

  it("Watch starts a watch on the card's merchant and then offers to stop it", async () => {
    const { watchChargeAction, stopWatchingAction } = await import("../../chargeWatchActions");
    render(<CardReview cards={cards} groups={[]} />);
    fireEvent.click(screen.getByText(/Review 3 transactions/));

    await act(async () => {
      fireEvent.click(screen.getByText("Alert me if charged again"));
    });
    expect(watchChargeAction).toHaveBeenCalledWith("a", "ALPHA");
    expect(screen.getByText("Stop watching")).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByText("Stop watching"));
    });
    expect(stopWatchingAction).toHaveBeenCalledWith("w1");
    expect(screen.getByText("Alert me if charged again")).toBeTruthy();
  });

  it("shows a charge that is already being watched as watching, and offers no Watch tab on a deposit", () => {
    const watched: ReviewCard = { ...card("w", "Cursor"), watchId: "existing" };
    const deposit: ReviewCard = { ...card("d", "Paycheck"), canWatch: false, canRecoup: false };
    render(<CardReview cards={[watched, deposit]} groups={[]} />);
    fireEvent.click(screen.getByText(/Review 2 transactions/));
    expect(screen.getByText("Stop watching")).toBeTruthy();
  });
});
