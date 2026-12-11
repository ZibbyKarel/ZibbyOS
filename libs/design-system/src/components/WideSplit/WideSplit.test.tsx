import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { render } from "../../utils/testRender";
import { WideSplit, WideSplitTestId } from "./WideSplit";

describe("WideSplit", () => {
  it("renders main and aside", () => {
    render(<WideSplit aside={<i>side</i>}>main</WideSplit>);
    expect(screen.getByTestId(WideSplitTestId.Root)).toHaveTextContent("main");
    expect(screen.getByTestId(WideSplitTestId.Aside)).toHaveTextContent("side");
  });

  it("side layout keeps main and aside", () => {
    render(
      <WideSplit aside={<i>side</i>} layout="side">
        main
      </WideSplit>,
    );
    expect(screen.getByTestId(WideSplitTestId.Aside)).toHaveTextContent("side");
  });
});
