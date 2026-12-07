import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { render } from "../../utils/testRender";
import { ZibbyQueue, ZibbyQueueRow, ZibbyQueueTestId } from "./ZibbyQueue";

describe("ZibbyQueue", () => {
  it("renders a labelled group with a header and numbered rows", () => {
    render(
      <ZibbyQueue header="Queue · 2" label="Queued messages">
        <ZibbyQueueRow index={1}>first</ZibbyQueueRow>
        <ZibbyQueueRow actions={<button type="button">x</button>} index={2}>
          second
        </ZibbyQueueRow>
      </ZibbyQueue>,
    );
    const root = screen.getByTestId(ZibbyQueueTestId.Root);
    expect(root).toHaveRole("group");
    expect(root).toHaveAccessibleName("Queued messages");
    expect(screen.getByTestId(ZibbyQueueTestId.Header)).toHaveTextContent("Queue · 2");
    const rows = screen.getAllByTestId(ZibbyQueueTestId.Row);
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByTestId(ZibbyQueueTestId.Num)).toHaveTextContent("1");
    expect(within(rows[1]!).getByTestId(ZibbyQueueTestId.Num)).toHaveTextContent("2");
    expect(within(rows[1]!).getByTestId(ZibbyQueueTestId.Actions)).toHaveTextContent("x");
    expect(rows[0]).not.toHaveAttribute("data-held");
  });

  it("marks the held row and shows its status", () => {
    render(
      <ZibbyQueueRow held index={1} status="Held">
        waiting
      </ZibbyQueueRow>,
    );
    expect(screen.getByTestId(ZibbyQueueTestId.Row)).toHaveAttribute("data-held", "true");
    expect(screen.getByTestId(ZibbyQueueTestId.Status)).toHaveTextContent("Held");
  });
});
