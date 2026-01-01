import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { MonthPoint } from "@/server/budget/trends";
import { TrendsChart } from "../TrendsChart";

afterEach(cleanup);

const point = (month: number, plannedCents: number, spentCents: number, inProgress = false): MonthPoint => ({
  year: 2026,
  month,
  plannedCents,
  spentCents,
  inProgress,
});

const series = [point(10, 100000, 90000), point(11, 100000, 120000), point(12, 100000, 30000, true)];

describe("TrendsChart", () => {
  it("shows a legend for both series and the same numbers in a table", () => {
    render(<TrendsChart title="Planned vs spent" series={series} />);
    const legend = screen.getAllByRole("list")[0];
    expect(legend.textContent).toContain("Planned");
    expect(legend.textContent).toContain("Spent");
    const table = screen.getByRole("table", { hidden: true });
    expect(table.textContent).toContain("Dec 2026 (so far)");
    expect(table.textContent).toContain("$1,200.00");
    // Totals: planned $3,000, spent $2,400.
    expect(table.textContent).toContain("$3,000.00");
    expect(table.textContent).toContain("$2,400.00");
  });

  it("reads each month with the arrow keys and closes with Escape", () => {
    render(<TrendsChart title="Planned vs spent" series={series} />);
    const group = screen.getByRole("group", { name: /Planned vs spent/ });
    fireEvent.focus(group);
    // Focus lands on the latest month, which is still in progress.
    expect(screen.getByRole("status").textContent).toContain("Dec 2026 (so far)");
    fireEvent.keyDown(group, { key: "ArrowLeft" });
    const tip = screen.getByRole("status").textContent ?? "";
    expect(tip).toContain("Nov 2026");
    expect(tip).toContain("$1,200.00");
    expect(tip).toContain("Over by");
    expect(tip).toContain("$200.00");
    fireEvent.keyDown(group, { key: "Home" });
    expect(screen.getByRole("status").textContent).toContain("Under by");
    fireEvent.keyDown(group, { key: "Escape" });
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("says so, instead of drawing an empty chart, when nothing was planned or spent", () => {
    render(<TrendsChart title="Empty" series={[point(11, 0, 0), point(12, 0, 0, true)]} />);
    expect(screen.getByText("Nothing planned or spent in these months yet.")).toBeTruthy();
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("describes the totals for assistive technology", () => {
    render(<TrendsChart title="Planned vs spent" series={series} />);
    expect(screen.getByRole("img").getAttribute("aria-label")).toContain("$2,400.00 spent against $3,000.00 planned over 3 months");
  });
});
