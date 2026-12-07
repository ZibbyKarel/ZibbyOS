import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { render } from "../../utils/testRender";
import { ZibbyContextChip, ZibbyContextChipTestId } from "./ZibbyContextChip";

describe("ZibbyContextChip", () => {
  it("shows label and text, and a labelled remove button", async () => {
    const onClose = vi.fn();
    render(
      <ZibbyContextChip closeLabel="Remove context" label="About" onClose={onClose}>
        PR #1
      </ZibbyContextChip>,
    );
    expect(screen.getByTestId(ZibbyContextChipTestId.Label)).toHaveTextContent("About");
    expect(screen.getByTestId(ZibbyContextChipTestId.Text)).toHaveTextContent("PR #1");
    const close = screen.getByTestId(ZibbyContextChipTestId.Close);
    expect(close).toHaveAccessibleName("Remove context");
    await userEvent.click(close);
    expect(onClose).toHaveBeenCalledOnce();
  });
});
