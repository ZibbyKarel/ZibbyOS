import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { render } from "../../utils/testRender";
import { LaneHead, LaneMatrix, LaneMatrixTestId } from "./LaneMatrix";

describe("LaneMatrix", () => {
  const columns = [
    { key: "a", header: <LaneHead meaning="Never starts" title="Manual" /> },
    { key: "b", header: <LaneHead title="Auto" tone="auto" /> },
  ];

  it("renders column heads, row heads and one cell per column", () => {
    render(
      <LaneMatrix
        columns={columns}
        rowHeader="Company"
        rows={[
          { key: "x", header: "Acme", cells: ["one", "two"] },
          { key: "y", header: "Team", nested: true, cells: ["three", "four"] },
        ]}
      />,
    );
    expect(screen.getByTestId(`${LaneMatrixTestId.Head}-a`)).toHaveTextContent("Never starts");
    expect(screen.getByTestId(`${LaneMatrixTestId.RowHead}-x`)).toHaveTextContent("Acme");
    expect(screen.getByTestId(`${LaneMatrixTestId.Cell}-y-b`)).toHaveTextContent("four");
  });

  it("draws a tree connector only for nested rows", () => {
    render(
      <LaneMatrix
        columns={columns}
        rowHeader="Company"
        rows={[
          { key: "x", header: "Acme", cells: ["", ""] },
          { key: "y", header: "Team", nested: true, cells: ["", ""] },
        ]}
      />,
    );
    expect(screen.getAllByTestId(LaneMatrixTestId.Connector)).toHaveLength(1);
  });

  it("runs a rail from the parent down the nested rows and stops it at the last elbow", () => {
    render(
      <LaneMatrix
        columns={columns}
        rowHeader="Company"
        rows={[
          { key: "x", header: "Acme", cells: ["", ""] },
          { key: "y", header: "Team", nested: true, cells: ["", ""] },
          { key: "z", header: "Ops", nested: true, nestedLast: true, cells: ["", ""] },
          { key: "w", header: "Solo", cells: ["", ""] },
        ]}
      />,
    );
    const rail = (key: string) =>
      within(screen.getByTestId(`${LaneMatrixTestId.RowHead}-${key}`)).getByTestId(
        LaneMatrixTestId.Rail,
      );
    // The parent gets a stub from its label down, so the line is continuous.
    // Anchored to the label's icon centre, not the middle of the (possibly tall) cell.
    expect(rail("x")).toHaveClass("top-[25px]", "bottom-0");
    expect(rail("y")).toHaveClass("bottom-0");
    expect(rail("z")).toHaveClass("h-[26px]");
    expect(
      within(screen.getByTestId(`${LaneMatrixTestId.RowHead}-z`)).getByTestId(
        LaneMatrixTestId.Connector,
      ),
    ).toHaveClass("top-[25px]");
    expect(rail("z")).not.toHaveClass("bottom-0");
    // A row without nested rows under it has no rail.
    expect(
      within(screen.getByTestId(`${LaneMatrixTestId.RowHead}-w`)).queryByTestId(
        LaneMatrixTestId.Rail,
      ),
    ).toBeNull();
  });

  it("renders a control row as one spanning nested cell that ends the rail", () => {
    render(
      <LaneMatrix
        columns={columns}
        rowHeader="Company"
        rows={[
          { key: "x", header: "Acme", cells: ["", ""] },
          { key: "y", header: "Team", nested: true, cells: ["", ""] },
          { key: "more", kind: "control", header: <button type="button">Show all</button> },
        ]}
      />,
    );
    const control = screen.getByTestId(`${LaneMatrixTestId.ControlRow}-more`);
    expect(control).toHaveTextContent("Show all");
    expect(control).toHaveAttribute("colspan", "3");
    expect(screen.queryByTestId(`${LaneMatrixTestId.Cell}-more-a`)).toBeNull();
    expect(within(control).getByTestId(LaneMatrixTestId.Rail)).toHaveClass("h-[26px]");
    expect(within(control).getByTestId(LaneMatrixTestId.Connector)).toBeInTheDocument();
    expect(
      within(screen.getByTestId(`${LaneMatrixTestId.RowHead}-y`)).getByTestId(
        LaneMatrixTestId.Rail,
      ),
    ).toHaveClass("bottom-0");
  });
});
