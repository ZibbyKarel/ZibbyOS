import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { MetricStrip, MetricStripTestId } from "./MetricStrip";
import type { MetricStripItem } from "./MetricStrip";

const ITEMS: MetricStripItem[] = [
  { label: "Projects", value: "04" },
  { label: "Open tasks", value: "12", hint: "3 blocked" },
  { label: "Spend today", value: "$18.40" },
];

describe("MetricStrip", () => {
  it("renders one metric per item", () => {
    render(<MetricStrip items={ITEMS} />);
    expect(screen.getAllByTestId(MetricStripTestId.Label)).toHaveLength(3);
    expect(screen.getAllByTestId(MetricStripTestId.Value)).toHaveLength(3);
  });

  it("renders label and value text", () => {
    render(<MetricStrip items={ITEMS} />);
    expect(screen.getByTestId(`${MetricStripTestId.Item}-0`)).toHaveTextContent("Projects");
    expect(screen.getByTestId(`${MetricStripTestId.Item}-0`)).toHaveTextContent("04");
  });

  it("renders the hint only for items that specify one", () => {
    render(<MetricStrip items={ITEMS} />);
    expect(screen.getAllByTestId(MetricStripTestId.Hint)).toHaveLength(1);
    expect(screen.getByTestId(MetricStripTestId.Hint)).toHaveTextContent("3 blocked");
  });

  it("sizes the value: compact by default, hero on request", () => {
    const { rerender } = render(<MetricStrip items={ITEMS} />);
    expect(screen.getAllByTestId(MetricStripTestId.Value)[0]).toHaveClass("text-[22px]");
    rerender(<MetricStrip items={ITEMS} size="hero" />);
    expect(screen.getAllByTestId(MetricStripTestId.Value)[0]).toHaveClass("text-[42px]");
  });

  it("renders the unit and a trend sparkline only when given", () => {
    render(
      <MetricStrip items={[{ label: "Success", value: "96", unit: "%", trend: [1, 2, 3] }]} />,
    );
    expect(screen.getByTestId(MetricStripTestId.Unit)).toHaveTextContent("%");
    expect(screen.getByTestId(MetricStripTestId.Trend)).toBeInTheDocument();
  });

  it("keys a column by its id and renders a node value plus an action", () => {
    render(
      <MetricStrip
        items={[
          {
            id: "state",
            label: "State",
            value: <strong>Draft</strong>,
            action: <button type="button">Ready</button>,
          },
        ]}
      />,
    );
    const item = screen.getByTestId(`${MetricStripTestId.Item}-state`);
    expect(item).toHaveTextContent("Draft");
    expect(screen.getByTestId(MetricStripTestId.Action)).toHaveTextContent("Ready");
    const row = screen.getByTestId(MetricStripTestId.ValueRow);
    expect(row).toContainElement(screen.getByTestId(MetricStripTestId.Value));
    expect(row).toContainElement(screen.getByTestId(MetricStripTestId.Action));
    expect(row.className).toContain("flex-wrap");
  });

  it("renders no action slot when an item has none", () => {
    render(<MetricStrip items={ITEMS} />);
    expect(screen.queryByTestId(MetricStripTestId.Action)).toBeNull();
  });
});
