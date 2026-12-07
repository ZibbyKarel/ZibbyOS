import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { render } from "../../utils/testRender";
import {
  ZibbyComposerButtonsTestId,
  ZibbySendButton,
  ZibbyStopButton,
} from "./ZibbyComposerButtons";

describe("ZibbySendButton", () => {
  it("is a labelled 34 px accent button that fires onClick", async () => {
    const onClick = vi.fn();
    render(<ZibbySendButton label="Send" onClick={onClick} />);
    const btn = screen.getByTestId(ZibbyComposerButtonsTestId.Send);
    expect(btn).toHaveAccessibleName("Send");
    expect(btn).toHaveClass("h-[34px]", "w-[34px]", "bg-accent");
    await userEvent.click(btn);
    expect(onClick).toHaveBeenCalledOnce();
  });

  it("looks raised and muted when disabled", () => {
    render(<ZibbySendButton disabled label="Send" />);
    const btn = screen.getByTestId(ZibbyComposerButtonsTestId.Send);
    expect(btn).toBeDisabled();
    expect(btn).toHaveClass("bg-raised", "text-ink-3");
  });
});

describe("ZibbyStopButton", () => {
  it("is a rose-outlined labelled button with an optional kbd", async () => {
    const onClick = vi.fn();
    render(
      <ZibbyStopButton kbd="Esc" label="Stop the turn" onClick={onClick}>
        Stop
      </ZibbyStopButton>,
    );
    const btn = screen.getByTestId(ZibbyComposerButtonsTestId.Stop);
    expect(btn).toHaveAccessibleName("Stop the turn");
    expect(btn).toHaveTextContent("Stop");
    expect(btn).toHaveClass("text-state-err");
    expect(screen.getByTestId(ZibbyComposerButtonsTestId.StopKbd)).toHaveTextContent("Esc");
    await userEvent.click(btn);
    expect(onClick).toHaveBeenCalledOnce();
  });
});
