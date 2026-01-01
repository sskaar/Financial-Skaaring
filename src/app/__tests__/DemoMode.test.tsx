import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEMO_EVENT, DEMO_STORAGE_KEY, DemoMode } from "../DemoMode";
import { DemoToggle } from "../DemoToggle";

beforeEach(() => {
  window.localStorage.clear();
  delete document.documentElement.dataset.demo;
  delete document.documentElement.dataset.demoReady;
});
afterEach(() => cleanup());

const blurred = (el: Element) => el.hasAttribute("data-demo-blur");

function setDemo(on: boolean) {
  window.localStorage.setItem(DEMO_STORAGE_KEY, on ? "1" : "0");
  act(() => {
    window.dispatchEvent(new Event(DEMO_EVENT));
  });
}

describe("demo mode", () => {
  it("blurs every element holding a number and leaves plain text alone", () => {
    render(
      <>
        <DemoMode />
        <p data-testid="amount">$4,462.00 left</p>
        <p data-testid="label">Remaining Budget</p>
        <svg>
          <text data-testid="axis">$50K</text>
        </svg>
      </>,
    );
    expect(blurred(screen.getByTestId("amount"))).toBe(false);
    setDemo(true);
    expect(document.documentElement.dataset.demo).toBe("on");
    expect(document.documentElement.dataset.demoReady).toBe("1");
    expect(blurred(screen.getByTestId("amount"))).toBe(true);
    expect(blurred(screen.getByTestId("axis"))).toBe(true);
    expect(blurred(screen.getByTestId("label"))).toBe(false);
  });

  it("leaves calendar dates readable but still blurs money next to them", () => {
    render(
      <>
        <DemoMode />
        <p data-testid="short">Nov 15</p>
        <p data-testid="long">Friday, November 14, 2026</p>
        <p data-testid="month">November 2026</p>
        <p data-testid="split">
          {"Nov"} {14}
        </p>
        <p data-testid="slash">11/14/2026</p>
        <p data-testid="iso">2026-11-14</p>
        <p data-testid="progress">Day 15 of 30</p>
        <p data-testid="through">50% through the month</p>
        <p data-testid="mixed">Nov 14: $45.20</p>
        <button data-testid="calendar-day" data-demo-keep>
          15
        </button>
        <p data-testid="plain-number">15 receipts</p>
      </>,
    );
    setDemo(true);
    for (const id of ["short", "long", "month", "split", "slash", "iso", "progress", "through", "calendar-day"]) {
      expect(blurred(screen.getByTestId(id)), id).toBe(false);
    }
    expect(blurred(screen.getByTestId("mixed"))).toBe(true);
    expect(blurred(screen.getByTestId("plain-number"))).toBe(true);
  });

  it("covers numbers that appear or change after it is turned on", async () => {
    const { rerender } = render(
      <>
        <DemoMode />
        <p data-testid="live">Updating</p>
      </>,
    );
    setDemo(true);
    expect(blurred(screen.getByTestId("live"))).toBe(false);

    rerender(
      <>
        <DemoMode />
        <p data-testid="live">$12.00</p>
        <p data-testid="added">Total 99</p>
      </>,
    );
    await waitFor(() => expect(blurred(screen.getByTestId("live"))).toBe(true));
    await waitFor(() => expect(blurred(screen.getByTestId("added"))).toBe(true));
  });

  it("blurs an input holding a number, including as it is typed", async () => {
    render(
      <>
        <DemoMode />
        <input data-testid="money" defaultValue="125.50" />
        <input data-testid="name" defaultValue="Groceries" />
      </>,
    );
    setDemo(true);
    expect(blurred(screen.getByTestId("money"))).toBe(true);
    expect(blurred(screen.getByTestId("name"))).toBe(false);
    fireEvent.input(screen.getByTestId("name"), { target: { value: "Groceries 2" } });
    expect(blurred(screen.getByTestId("name"))).toBe(true);
  });

  it("turning it off removes every blur", () => {
    render(
      <>
        <DemoMode />
        <p data-testid="amount">$5</p>
      </>,
    );
    setDemo(true);
    expect(blurred(screen.getByTestId("amount"))).toBe(true);
    setDemo(false);
    expect(blurred(screen.getByTestId("amount"))).toBe(false);
    expect(document.documentElement.dataset.demo).toBeUndefined();
  });

  it("the Demo button toggles it and remembers the choice", () => {
    render(
      <>
        <DemoMode />
        <DemoToggle />
        <p data-testid="amount">$5</p>
      </>,
    );
    const button = screen.getByRole("button", { name: "Demo" });
    expect(button.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(button);
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(window.localStorage.getItem(DEMO_STORAGE_KEY)).toBe("1");
    expect(blurred(screen.getByTestId("amount"))).toBe(true);
    expect(blurred(button)).toBe(false); // the button itself must stay usable
    fireEvent.click(button);
    expect(window.localStorage.getItem(DEMO_STORAGE_KEY)).toBe("0");
    expect(blurred(screen.getByTestId("amount"))).toBe(false);
  });
});
