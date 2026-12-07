import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { InlineEditableText, InlineEditableTextTestId } from "./InlineEditableText";

const T = InlineEditableTextTestId;

function setup(props: Partial<Parameters<typeof InlineEditableText>[0]> = {}) {
  const onSave = vi.fn();
  const user = userEvent.setup();
  render(<InlineEditableText ariaLabel="Name" onSave={onSave} value="Acme" {...props} />);
  return { onSave, user };
}

// Blurs the input from a bubbling keydown listener, i.e. after the component's own
// Enter/Esc handler but before React re-renders: the still-mounted input sees the
// blur, which is exactly the double-save race the guard must stop.
function setupBlurAfterKey() {
  const onSave = vi.fn();
  const user = userEvent.setup();
  render(
    <div onKeyDown={(e) => (e.target as HTMLElement).blur()}>
      <InlineEditableText ariaLabel="Name" onSave={onSave} value="Acme" />
    </div>,
  );
  return { onSave, user };
}

describe("InlineEditableText", () => {
  it("shows the value, or the placeholder with the accessible name when empty", () => {
    const { unmount } = render(
      <InlineEditableText ariaLabel="Name" onSave={vi.fn()} value="Acme" />,
    );
    expect(screen.getByTestId(T.Root)).toHaveTextContent("Acme");
    expect(screen.getByTestId(T.Root)).toHaveRole("button");
    unmount();
    render(
      <InlineEditableText ariaLabel="Description" onSave={vi.fn()} placeholder="Add…" value="" />,
    );
    expect(screen.getByTestId(T.Root)).toHaveTextContent("Add…");
    expect(screen.getByTestId(T.Root)).toHaveAccessibleName("Description");
  });

  it("click opens a focused input; blur saves the new value exactly once", async () => {
    const { onSave, user } = setup();
    await user.click(screen.getByTestId(T.Root));
    const input = screen.getByTestId(T.Input);
    expect(input).toHaveFocus();
    await user.clear(input);
    await user.type(input, "new");
    fireEvent.blur(input);
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith("new");
    expect(screen.queryByTestId(T.Input)).toBeNull();
  });

  it("Enter saves once and the following blur does not save again", async () => {
    const { onSave, user } = setupBlurAfterKey();
    await user.click(screen.getByTestId(T.Root));
    const input = screen.getByTestId(T.Input);
    fireEvent.change(input, { target: { value: "New" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith("New");
    expect(screen.getByTestId(T.Root)).toBeInTheDocument();
  });

  it("Esc reverts without saving, even when a blur follows", async () => {
    const { onSave, user } = setupBlurAfterKey();
    await user.click(screen.getByTestId(T.Root));
    const input = screen.getByTestId(T.Input);
    fireEvent.change(input, { target: { value: "zzz" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByTestId(T.Root)).toHaveTextContent("Acme");
  });

  it("does not save an unchanged or whitespace-only edit", async () => {
    const { onSave, user } = setup();
    await user.click(screen.getByTestId(T.Root));
    await user.type(screen.getByTestId(T.Input), "  {Enter}");
    expect(onSave).not.toHaveBeenCalled();
  });

  it("required: an empty value reverts and does not save", async () => {
    const { onSave, user } = setup({ required: true });
    await user.click(screen.getByTestId(T.Root));
    await user.clear(screen.getByTestId(T.Input));
    await user.keyboard("{Enter}");
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByTestId(T.Root)).toHaveTextContent("Acme");
  });

  it("multiline: Shift+Enter keeps editing, Enter saves", async () => {
    const { onSave, user } = setup({ multiline: true, value: "a" });
    await user.click(screen.getByTestId(T.Root));
    const input = screen.getByTestId(T.Input);
    expect(input.tagName).toBe("TEXTAREA");
    await user.type(input, "{Shift>}{Enter}{/Shift}b");
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByTestId(T.Input)).toBeInTheDocument();
    await user.keyboard("{Enter}");
    expect(onSave).toHaveBeenCalledWith("a\nb");
  });

  it("a caller data-testid replaces the root id and suffixes the input", async () => {
    const { user } = setup({ "data-testid": "company-name" });
    await user.click(screen.getByTestId("company-name"));
    expect(screen.getByTestId("company-name-input")).toBeInTheDocument();
  });

  it("disabled: the display does not open the editor", async () => {
    const { user } = setup({ disabled: true });
    expect(screen.getByTestId(T.Root)).toBeDisabled();
    await user.click(screen.getByTestId(T.Root));
    expect(screen.queryByTestId(T.Input)).toBeNull();
  });
});
