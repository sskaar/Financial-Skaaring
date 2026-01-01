import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DeleteReceiptButton } from "../[id]/DeleteReceiptButton";

const deleteReceiptAction = vi.fn(async (_prev: unknown, _formData: FormData) => ({}) as { error?: string });

vi.mock("../actions", () => ({
  deleteReceiptAction: (prev: unknown, formData: FormData) => deleteReceiptAction(prev, formData),
}));

beforeEach(() => {
  deleteReceiptAction.mockClear();
  deleteReceiptAction.mockImplementation(async () => ({}));
});

afterEach(() => {
  cleanup();
});

describe("DeleteReceiptButton", () => {
  it("starts as one plain button; nothing is deleted and no confirmation shows yet", () => {
    render(<DeleteReceiptButton receiptId="r1" lineItemCount={22} linkedToTransaction={false} />);

    expect(screen.getByText("Delete receipt")).toBeTruthy();
    expect(screen.queryByText("Delete this receipt?")).toBeNull();
    expect(deleteReceiptAction).not.toHaveBeenCalled();
  });

  it("asks for confirmation first, saying what will be lost, and Cancel backs out without deleting", () => {
    render(<DeleteReceiptButton receiptId="r1" lineItemCount={22} linkedToTransaction={false} />);

    fireEvent.click(screen.getByText("Delete receipt"));
    expect(screen.getByText("Delete this receipt?")).toBeTruthy();
    expect(screen.getByText(/22 line items/)).toBeTruthy();
    expect(screen.getByText(/can.t be undone/)).toBeTruthy();

    fireEvent.click(screen.getByText("Cancel"));
    expect(screen.queryByText("Delete this receipt?")).toBeNull();
    expect(screen.getByText("Delete receipt")).toBeTruthy();
    expect(deleteReceiptAction).not.toHaveBeenCalled();
  });

  it("warns that a linked receipt's bank charge goes back to a single category", () => {
    render(<DeleteReceiptButton receiptId="r1" lineItemCount={3} linkedToTransaction />);

    fireEvent.click(screen.getByText("Delete receipt"));

    expect(screen.getByText(/bank charge stays/)).toBeTruthy();
  });

  it("uses the singular for one line item", () => {
    render(<DeleteReceiptButton receiptId="r1" lineItemCount={1} linkedToTransaction={false} />);

    fireEvent.click(screen.getByText("Delete receipt"));

    expect(screen.getByText(/1 line item,/)).toBeTruthy();
  });

  it("only the confirm button deletes, sending this receipt's id", async () => {
    render(<DeleteReceiptButton receiptId="receipt-42" lineItemCount={5} linkedToTransaction={false} />);
    fireEvent.click(screen.getByText("Delete receipt"));

    await act(async () => {
      fireEvent.click(screen.getByText("Yes, delete it"));
    });

    expect(deleteReceiptAction).toHaveBeenCalledTimes(1);
    const formData = deleteReceiptAction.mock.calls[0][1];
    expect(formData.get("receiptId")).toBe("receipt-42");
  });

  it("shows the reason when the delete is refused, and keeps the confirmation open", async () => {
    deleteReceiptAction.mockImplementation(async () => ({ error: "This receipt is still being read. Try again when it finishes." }));
    render(<DeleteReceiptButton receiptId="r1" lineItemCount={5} linkedToTransaction={false} />);
    fireEvent.click(screen.getByText("Delete receipt"));

    await act(async () => {
      fireEvent.click(screen.getByText("Yes, delete it"));
    });

    expect(screen.getByRole("alert").textContent).toMatch(/still being read/);
    expect(screen.getByText("Yes, delete it")).toBeTruthy();
  });
});
