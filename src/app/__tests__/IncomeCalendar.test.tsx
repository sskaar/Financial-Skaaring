import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IncomeCalendar, type CalendarIncome } from "../IncomeCalendar";

const recordIncomeReceivedAction = vi.fn(async (_fd: FormData) => undefined);
const addExtraIncomeAction = vi.fn(async (_prev: unknown, _fd: FormData) => ({}) as { error?: string });
const clearIncomeReceivedAction = vi.fn(async (_fd: FormData) => undefined);
const deleteExtraIncomeAction = vi.fn(async (_fd: FormData) => undefined);

vi.mock("../actions", () => ({
  recordIncomeReceivedAction: (fd: FormData) => recordIncomeReceivedAction(fd),
  addExtraIncomeAction: (prev: unknown, fd: FormData) => addExtraIncomeAction(prev, fd),
  clearIncomeReceivedAction: (fd: FormData) => clearIncomeReceivedAction(fd),
  deleteExtraIncomeAction: (fd: FormData) => deleteExtraIncomeAction(fd),
}));

beforeEach(() => {
  recordIncomeReceivedAction.mockClear();
  addExtraIncomeAction.mockReset();
  addExtraIncomeAction.mockImplementation(async () => ({}));
});

afterEach(() => cleanup());

// November 2026: 30 days, and the 1st is a Sunday.
const incomes: CalendarIncome[] = [
  { id: "e1", source: "Paycheck C", expectedCents: 170000, expectedDate: "2026-11-08", actualCents: 224197, receivedDate: "2026-11-13", isExtra: false },
  { id: "e2", source: "Paycheck B", expectedCents: 170000, expectedDate: "2026-11-22", actualCents: null, receivedDate: null, isExtra: false },
  { id: "s1", source: "Paycheck A", expectedCents: 200000, expectedDate: "2026-11-08", actualCents: null, receivedDate: null, isExtra: false },
  { id: "x1", source: "Bonus", expectedCents: 50000, expectedDate: "2026-11-05", actualCents: 50000, receivedDate: "2026-11-05", isExtra: true },
];

function renderCalendar() {
  return render(<IncomeCalendar budgetMonthId="m-nov" year={2026} month={11} todayIso="2026-11-14" incomes={incomes} />);
}

const day = (label: RegExp) => screen.getByRole("button", { name: label });

describe("IncomeCalendar grid", () => {
  it("shows every day of the month, starting on the right weekday", () => {
    renderCalendar();
    const dayButtons = screen.getAllByRole("button", { name: /November \d+/ });
    expect(dayButtons).toHaveLength(30);
    // Nov 1, 2026 is a Sunday, so the first day lands in the first column.
    expect(day(/Sunday, November 1\b/)).toBeTruthy();
    expect(day(/Saturday, November 14\b/)).toBeTruthy();
  });

  it("marks days with received pay and days where pay is only expected", () => {
    renderCalendar();
    expect(day(/November 13, 1 received/)).toBeTruthy(); // Paycheck C's deposit
    expect(day(/November 22, 1 expected/)).toBeTruthy(); // their second paycheck, not yet in
    // Two paychecks were planned for the 8th, but Paycheck C's already arrived (on the 13th), so
    // only Paycheck A's is still "expected" there.
    expect(day(/November 8, 1 expected/)).toBeTruthy();
    expect(day(/November 5, 1 received/)).toBeTruthy(); // the extra bonus
  });
});

describe("tapping a day", () => {
  it("opens that day's panel, and tapping it again closes it", () => {
    renderCalendar();
    expect(screen.queryByText("Add income on this day")).toBeNull();

    fireEvent.click(day(/November 15\b/));
    expect(screen.getByRole("heading", { name: "Sunday, November 15" })).toBeTruthy();
    expect(screen.getByText("Add income on this day")).toBeTruthy();

    fireEvent.click(day(/November 15\b/));
    expect(screen.queryByText("Add income on this day")).toBeNull();
  });

  it("lists what was received that day with an Undo, and Remove for extra income", () => {
    renderCalendar();

    fireEvent.click(day(/November 13\b/));
    expect(screen.getByText(/\$2,241\.97 received/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
    fireEvent.click(day(/November 13\b/)); // close

    fireEvent.click(day(/November 5\b/));
    expect(screen.getByText(/\$500\.00 received · extra/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Remove" })).toBeTruthy();
  });

  it("shows which paychecks were expected that day", () => {
    renderCalendar();
    fireEvent.click(day(/November 22\b/));
    expect(screen.getByText(/Expected today: Paycheck B, \$1,700\.00/)).toBeTruthy();
  });
});

describe("adding income on a day", () => {
  it("pre-selects the planned paycheck nearest that day and fills in its expected amount", () => {
    renderCalendar();
    fireEvent.click(day(/November 21\b/)); // nearest waiting paycheck is the 22nd

    const select = screen.getByRole("combobox") as HTMLSelectElement;
    expect(select.value).toBe("e2");
    expect((screen.getByPlaceholderText("0.00") as HTMLInputElement).value).toBe("1700.00");
    // Only paychecks still waiting are offered — not the one already received.
    const options = within(select).getAllByRole("option").map((o) => o.textContent);
    expect(options.some((o) => o?.includes("Paycheck C"))).toBe(false);
    expect(options.some((o) => o?.includes("Paycheck A"))).toBe(true);
    expect(options.at(-1)).toMatch(/Something else/);
  });

  it("marks the chosen paycheck received on the tapped day, with the amount typed", async () => {
    renderCalendar();
    fireEvent.click(day(/November 21\b/));
    fireEvent.change(screen.getByPlaceholderText("0.00"), { target: { value: "1848.29" } });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Add income" }));
    });

    expect(recordIncomeReceivedAction).toHaveBeenCalledTimes(1);
    const fd = recordIncomeReceivedAction.mock.calls[0][0];
    expect(fd.get("incomeId")).toBe("e2");
    expect(fd.get("receivedDollars")).toBe("1848.29");
    expect(fd.get("receivedDate")).toBe("2026-11-21");
    expect(addExtraIncomeAction).not.toHaveBeenCalled();
  });

  it("'Something else' asks for a name and adds extra income instead", async () => {
    renderCalendar();
    fireEvent.click(day(/November 20\b/));
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "__extra" } });
    expect((screen.getByPlaceholderText("0.00") as HTMLInputElement).value).toBe(""); // no plan amount to prefill
    fireEvent.change(screen.getByPlaceholderText(/Bonus, extra paycheck/), { target: { value: "Third paycheck" } });
    fireEvent.change(screen.getByPlaceholderText("0.00"), { target: { value: "1827.88" } });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Add income" }));
    });

    expect(addExtraIncomeAction).toHaveBeenCalledTimes(1);
    const fd = addExtraIncomeAction.mock.calls[0][1];
    expect(fd.get("budgetMonthId")).toBe("m-nov");
    expect(fd.get("source")).toBe("Third paycheck");
    expect(fd.get("receivedDollars")).toBe("1827.88");
    expect(fd.get("receivedDate")).toBe("2026-11-20");
    expect(recordIncomeReceivedAction).not.toHaveBeenCalled();
  });

  it("shows the reason when an extra income is refused, and keeps what was typed", async () => {
    addExtraIncomeAction.mockImplementation(async () => ({ error: "Give the income a name" }));
    renderCalendar();
    fireEvent.click(day(/November 20\b/));
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "__extra" } });
    fireEvent.change(screen.getByPlaceholderText("0.00"), { target: { value: "100" } });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Add income" }));
    });

    expect(screen.getByRole("alert").textContent).toBe("Give the income a name");
    expect((screen.getByPlaceholderText("0.00") as HTMLInputElement).value).toBe("100");
  });

  it("with no planned paycheck left waiting, goes straight to 'Something else'", () => {
    const allReceived = incomes.map((i) => (i.actualCents === null ? { ...i, actualCents: i.expectedCents, receivedDate: "2026-11-02" } : i));
    render(<IncomeCalendar budgetMonthId="m-nov" year={2026} month={11} todayIso="2026-11-14" incomes={allReceived} />);

    fireEvent.click(day(/November 25\b/));

    expect((screen.getByRole("combobox") as HTMLSelectElement).value).toBe("__extra");
    expect(screen.getByPlaceholderText(/Bonus, extra paycheck/)).toBeTruthy();
  });
});
