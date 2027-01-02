import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CountGrid, CountGridTestId } from "./CountGrid";

describe("CountGrid", () => {
  it("truncates a long label and keeps it readable as a title", () => {
    render(<CountGrid items={[{ id: "a", label: "Awaiting merge", value: 1 }]} />);
    expect(screen.getByTitle("Awaiting merge")).toHaveClass("truncate");
  });

  it("lays out two columns when asked", () => {
    const items = [{ id: "a", label: "A", value: 1 }];
    const { rerender } = render(<CountGrid items={items} />);
    expect(screen.getByTestId(CountGridTestId.Root)).toHaveClass("grid-cols-3");
    rerender(<CountGrid cols={2} items={items} />);
    expect(screen.getByTestId(CountGridTestId.Root)).toHaveClass("grid-cols-2");
  });

  it("renders link cells and plain cells", () => {
    render(
      <CountGrid
        items={[
          { id: "a", label: "Běží", value: 2, tone: "run", href: "/runs?x=1", testId: "cell-a" },
          { id: "b", label: "Celkem", value: 0 },
        ]}
      />,
    );
    expect(screen.getByTestId("cell-a")).toHaveAttribute("href", "/runs?x=1");
    expect(screen.getByTestId(CountGridTestId.Cell)).toHaveTextContent("Celkem0");
  });
});
