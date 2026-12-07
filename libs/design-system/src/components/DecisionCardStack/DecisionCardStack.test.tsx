import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { render } from "../../utils/testRender";
import { DecisionCardStack, DecisionCardStackTestId } from "./DecisionCardStack";

describe("DecisionCardStack", () => {
  it("peeks and counts the rest, then reveals them", async () => {
    render(
      <DecisionCardStack>
        <p>a</p>
        <p>b</p>
        <p>c</p>
      </DecisionCardStack>,
    );
    expect(screen.getAllByTestId(DecisionCardStackTestId.Peek)).toHaveLength(2);
    expect(screen.getByTestId(DecisionCardStackTestId.More)).toHaveTextContent("+2 more");
    await userEvent.click(screen.getByTestId(DecisionCardStackTestId.More));
    expect(screen.queryByTestId(DecisionCardStackTestId.Peek)).toBeNull();
    expect(screen.queryByTestId(DecisionCardStackTestId.More)).toBeNull();
  });

  it("a single card has no peeks", () => {
    render(
      <DecisionCardStack>
        <p>a</p>
      </DecisionCardStack>,
    );
    expect(screen.queryByTestId(DecisionCardStackTestId.More)).toBeNull();
  });
});
