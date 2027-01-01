import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { renderWithProviders as render, screen } from "../../../test/render";
import {
  ChangeDestinationDialog,
  ChangeDestinationDialogTestId as Id,
} from "./ChangeDestinationDialog";

describe("ChangeDestinationDialog", () => {
  it("saves the trimmed folder, and only a filled one", async () => {
    const onSave = vi.fn();
    render(<ChangeDestinationDialog busy={false} count={2} onClose={vi.fn()} onSave={onSave} />);
    expect(screen.getByTestId(Id.Save)).toBeDisabled();
    await userEvent.type(screen.getByTestId(Id.Field), " /Users/x/Movies ");
    await userEvent.click(screen.getByTestId(Id.Save));
    expect(onSave).toHaveBeenCalledWith("/Users/x/Movies");
  });
});
