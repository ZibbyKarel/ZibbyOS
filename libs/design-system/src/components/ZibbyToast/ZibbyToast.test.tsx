import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { render } from "../../utils/testRender";
import { ZibbyToast, ZibbyToastTestId } from "./ZibbyToast";

describe("ZibbyToast", () => {
  it("renders the message as a status", () => {
    render(<ZibbyToast message="Conversation deleted" />);
    const root = screen.getByTestId(ZibbyToastTestId.Root);
    expect(root).toHaveClass("h-10", "rounded-[12px]");
    expect(root).toHaveRole("status");
    expect(screen.getByTestId(ZibbyToastTestId.Message)).toHaveTextContent("Conversation deleted");
  });

  it("renders no action without a label", () => {
    render(<ZibbyToast message="Saved" onAction={vi.fn()} />);
    expect(screen.queryByTestId(ZibbyToastTestId.Action)).not.toBeInTheDocument();
  });

  it("fires onAction from the action button, by mouse and keyboard", async () => {
    const user = userEvent.setup();
    const onAction = vi.fn();
    render(<ZibbyToast actionLabel="Undo" message="Deleted" onAction={onAction} />);
    const action = screen.getByTestId(ZibbyToastTestId.Action);
    expect(action).toHaveRole("button");
    expect(action).toHaveAccessibleName("Undo");
    await user.click(action);
    action.focus();
    await user.keyboard("{Enter}");
    expect(onAction).toHaveBeenCalledTimes(2);
  });

  it("error tone is an alert card with a labelled close button", async () => {
    const onClose = vi.fn();
    render(<ZibbyToast closeLabel="Close" message="Not saved" onClose={onClose} tone="error" />);
    expect(screen.getByTestId(ZibbyToastTestId.Root)).toHaveRole("alert");
    const close = screen.getByTestId(ZibbyToastTestId.Close);
    expect(close).toHaveAccessibleName("Close");
    await userEvent.click(close);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("draws the time line only with a duration", () => {
    const { rerender } = render(<ZibbyToast message="Saved" tone="ok" />);
    expect(screen.queryByTestId(ZibbyToastTestId.Timer)).not.toBeInTheDocument();
    rerender(<ZibbyToast durationMs={5000} message="Saved" tone="ok" />);
    expect(screen.getByTestId(ZibbyToastTestId.Timer)).toBeInTheDocument();
  });
});
