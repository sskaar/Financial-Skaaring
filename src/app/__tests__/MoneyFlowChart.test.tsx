import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { MoneyFlowChart } from "../MoneyFlowChart";
import type { MoneyFlowDay } from "@/server/budget/moneyFlowSeries";

afterEach(() => cleanup());

// November, through the 14th. Two paychecks land on the 13th.
function novemberDays(overrides: Record<number, Partial<MoneyFlowDay>> = {}): MoneyFlowDay[] {
  const base: Record<number, Partial<MoneyFlowDay>> = {
    2: { outCents: 8666 },
    5: { outCents: 1000 },
    13: { inCents: 427018, outCents: 2000 },
  };
  return Array.from({ length: 30 }, (_, i) => ({
    day: i + 1,
    inCents: 0,
    outCents: 0,
    ...base[i + 1],
    ...overrides[i + 1],
  }));
}

function renderChart(days = novemberDays(), throughDay = 14) {
  return render(<MoneyFlowChart year={2026} throughDay={throughDay} days={days} monthName="November" />);
}

// SVG <g> elements also carry the "group" role, so find the chart by its accessible name.
const group = () => screen.getByRole("group", { name: /left and right arrow keys/ });

describe("MoneyFlowChart", () => {
  it("has a legend naming both series, and describes the whole chart for assistive tech", () => {
    renderChart();

    expect(screen.getByText("Money in")).toBeTruthy();
    expect(screen.getByText("Money out")).toBeTruthy();
    const svg = screen.getByRole("img");
    expect(svg.getAttribute("aria-label")).toBe(
      "November 2026: $4,270.18 money in and $116.66 money out through day 14.",
    );
  });

  it("draws exactly two step lines, in the validated in/out colors", () => {
    const { container } = renderChart();

    const inLine = container.querySelectorAll('path[stroke="var(--viz-in)"]');
    const outLine = container.querySelectorAll('path[stroke="var(--viz-out)"]');
    expect(inLine).toHaveLength(1);
    expect(outLine).toHaveLength(1);
    // Step lines (horizontal then vertical moves), not smoothed curves.
    expect(inLine[0].getAttribute("d")).toMatch(/H .* V /);
    expect(inLine[0].getAttribute("stroke-width")).toBe("2");
  });

  it("labels each line's end value once (not a number on every point), plus a clean y axis", () => {
    renderChart();

    expect(screen.getByText("$4,270")).toBeTruthy();
    expect(screen.getByText("$117")).toBeTruthy();
    // Axis: $0..$5,000 in $1,000 steps, in full (the axis stays under $10,000).
    for (const tick of ["$0", "$1,000", "$2,000", "$3,000", "$4,000", "$5,000"]) {
      expect(screen.getByText(tick)).toBeTruthy();
    }
  });

  it("drops the end labels when the two lines end too close together to read, leaving the legend, tooltip and table", () => {
    // In and out end at nearly the same height.
    renderChart(novemberDays({ 13: { inCents: 11000, outCents: 10990 }, 2: { outCents: 0 }, 5: { outCents: 0 } }));

    expect(screen.queryByText("$110")).toBeNull();
  });

  it("shows a table view with the same numbers, for days that had activity, plus totals", () => {
    renderChart();

    const table = screen.getByRole("table", { hidden: true });
    const rows = within(table).getAllByRole("row", { hidden: true });
    // header + Nov 2 + Nov 5 + Nov 13 + total
    expect(rows).toHaveLength(5);
    expect(within(table).getByText("Nov 2")).toBeTruthy();
    expect(within(table).getByText("Nov 13")).toBeTruthy();
    expect(within(rows[3]).getByText("$4,270.18")).toBeTruthy(); // Nov 13's deposit
    const total = rows[4];
    expect(within(total).getByText("Total")).toBeTruthy();
    expect(within(total).getAllByText("$4,270.18").length).toBeGreaterThan(0);
    expect(within(total).getByText("$116.66")).toBeTruthy();
  });

  it("explains an empty month instead of drawing an empty chart", () => {
    renderChart(novemberDays({ 2: { outCents: 0 }, 5: { outCents: 0 }, 13: { inCents: 0, outCents: 0 } }));

    expect(screen.getByText(/No money in or out recorded for November yet/)).toBeTruthy();
    expect(screen.queryByRole("img")).toBeNull();
  });
});

describe("MoneyFlowChart tooltip", () => {
  it("is hidden until the chart is focused or hovered, then lists both series for a day", () => {
    renderChart();
    expect(screen.queryByRole("status")).toBeNull();

    fireEvent.focus(group());

    const tip = screen.getByRole("status");
    expect(within(tip).getByText("Nov 14")).toBeTruthy(); // starts on the latest day
    expect(within(tip).getByText("$4,270.18")).toBeTruthy();
    expect(within(tip).getByText("$116.66")).toBeTruthy();
    expect(within(tip).getByText("Money in")).toBeTruthy();
    expect(within(tip).getByText("Money out")).toBeTruthy();
  });

  it("arrow keys step a day at a time, and the tooltip shows that day's movement", () => {
    renderChart();
    fireEvent.focus(group());

    fireEvent.keyDown(group(), { key: "ArrowLeft" }); // 14 -> 13
    let tip = screen.getByRole("status");
    expect(within(tip).getByText("Nov 13")).toBeTruthy();
    expect(within(tip).getByText(/\+\$4,270 that day/)).toBeTruthy();
    expect(within(tip).getByText(/\+\$20 that day/)).toBeTruthy(); // the $20 that went out that day

    fireEvent.keyDown(group(), { key: "ArrowLeft" }); // 13 -> 12: nothing moved that day
    tip = screen.getByRole("status");
    expect(within(tip).getByText("Nov 12")).toBeTruthy();
    expect(within(tip).queryByText(/that day/)).toBeNull();
  });

  it("Home and End jump to the first day and the last day with data; Escape closes it", () => {
    renderChart();
    fireEvent.focus(group());

    fireEvent.keyDown(group(), { key: "Home" });
    expect(within(screen.getByRole("status")).getByText("Nov 1")).toBeTruthy();
    fireEvent.keyDown(group(), { key: "End" });
    expect(within(screen.getByRole("status")).getByText("Nov 14")).toBeTruthy();
    fireEvent.keyDown(group(), { key: "Escape" });
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("never reads past the last day with data", () => {
    renderChart();
    fireEvent.focus(group());

    for (let i = 0; i < 5; i++) fireEvent.keyDown(group(), { key: "ArrowRight" });

    expect(within(screen.getByRole("status")).getByText("Nov 14")).toBeTruthy();
  });

  it("net is the gap between the lines, with a sign when money out is ahead", () => {
    renderChart(novemberDays({ 2: { outCents: 900000 } })); // far more out than in by day 2
    fireEvent.focus(group());
    fireEvent.keyDown(group(), { key: "Home" });
    fireEvent.keyDown(group(), { key: "ArrowRight" }); // day 2

    expect(within(screen.getByRole("status")).getByText(/−\$9,000\.00/)).toBeTruthy();
  });

  it("closes when focus leaves the chart", () => {
    renderChart();
    fireEvent.focus(group());
    expect(screen.getByRole("status")).toBeTruthy();

    fireEvent.blur(group());

    expect(screen.queryByRole("status")).toBeNull();
  });
});
