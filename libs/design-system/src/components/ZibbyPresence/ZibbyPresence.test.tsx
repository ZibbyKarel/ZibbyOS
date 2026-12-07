import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { render } from "../../utils/testRender";
import { StatusDotTestId } from "../StatusDot/StatusDot";
import { ZibbyPresence, ZibbyPresenceTestId } from "./ZibbyPresence";

describe("ZibbyPresence", () => {
  it("renders the title over a tone-coloured state line with dot and elapsed", () => {
    render(<ZibbyPresence elapsed="2:14" status="Thinking…" title="Morning" tone="thinking" />);
    expect(screen.getByTestId(ZibbyPresenceTestId.Title)).toHaveTextContent("Morning");
    const line = screen.getByTestId(ZibbyPresenceTestId.Line);
    expect(line).toHaveTextContent("Thinking…");
    expect(line).toHaveClass("text-state-think");
    expect(line).toContainElement(screen.getByTestId(StatusDotTestId.Root));
    const elapsed = screen.getByTestId(ZibbyPresenceTestId.Elapsed);
    expect(elapsed).toHaveTextContent("2:14");
    expect(elapsed).toHaveAttribute("aria-hidden", "true");
  });

  it("renders the subtitle slot only when given", () => {
    const { rerender } = render(<ZibbyPresence status="Ready" title="T" tone="idle" />);
    expect(screen.queryByTestId(ZibbyPresenceTestId.Subtitle)).toBeNull();
    rerender(<ZibbyPresence status="Ready" subtitle="abc12345…" title="T" tone="idle" />);
    expect(screen.getByTestId(ZibbyPresenceTestId.Subtitle)).toHaveTextContent("abc12345…");
  });

  it("has no elapsed without one; read-only title without onRename", () => {
    render(<ZibbyPresence status="Ready" title="New chat" tone="idle" />);
    expect(screen.queryByTestId(ZibbyPresenceTestId.Elapsed)).toBeNull();
    expect(screen.getByTestId(ZibbyPresenceTestId.Title)).not.toHaveRole("button");
  });

  it("click renames inline: Enter commits, Esc cancels", async () => {
    const user = userEvent.setup();
    const onRename = vi.fn();
    render(
      <ZibbyPresence
        onRename={onRename}
        status="Ready"
        title="Old"
        titleInputLabel="Title"
        tone="idle"
      />,
    );
    await user.click(screen.getByTestId(ZibbyPresenceTestId.Title));
    const input = screen.getByTestId(ZibbyPresenceTestId.TitleInput);
    expect(input).toHaveAccessibleName("Title");
    expect(input).toHaveFocus();
    await user.clear(input);
    await user.type(input, "New{Enter}");
    expect(onRename).toHaveBeenCalledWith("New");
    expect(screen.queryByTestId(ZibbyPresenceTestId.TitleInput)).toBeNull();

    await user.click(screen.getByTestId(ZibbyPresenceTestId.Title));
    await user.type(screen.getByTestId(ZibbyPresenceTestId.TitleInput), "x{Escape}");
    expect(onRename).toHaveBeenCalledOnce();
  });

  it("controlled renaming opens the input", () => {
    render(<ZibbyPresence renaming onRename={vi.fn()} status="s" title="T" tone="idle" />);
    expect(screen.getByTestId(ZibbyPresenceTestId.TitleInput)).toHaveValue("T");
  });
});
