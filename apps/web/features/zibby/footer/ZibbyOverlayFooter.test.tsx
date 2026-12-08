import { fireEvent } from "@testing-library/react";
import { SliderTestId } from "@zibby/design-system";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders, screen } from "../../../test/render";
import { ZIBBY_VOICE_PAUSE_KEY } from "../voice/voicePrefs";
import { ZibbyOverlayFooter, ZibbyOverlayFooterTestId } from "./ZibbyOverlayFooter";

function renderFooter(mode: "ptt" | "handsfree") {
  return renderWithProviders(
    <ZibbyOverlayFooter mode={mode} muted={false} onModeChange={vi.fn()} onMutedChange={vi.fn()} />,
  );
}

describe("ZibbyOverlayFooter pause slider", () => {
  beforeEach(() => window.localStorage.clear());

  it("is hidden in push-to-talk mode", () => {
    renderFooter("ptt");
    expect(screen.queryByTestId(ZibbyOverlayFooterTestId.Pause)).not.toBeInTheDocument();
  });

  it("shows in hands-free mode with the 1.5 s default and persists changes", () => {
    renderFooter("handsfree");
    const input = screen.getByTestId(SliderTestId.Input) as HTMLInputElement;
    expect(input).toHaveAttribute("min", "500");
    expect(input).toHaveAttribute("max", "10000");
    expect(input).toHaveAttribute("step", "500");
    expect(input.value).toBe("1500");
    fireEvent.change(input, { target: { value: "3000" } });
    expect(window.localStorage.getItem(ZIBBY_VOICE_PAUSE_KEY)).toBe("3000");
    expect((screen.getByTestId(SliderTestId.Input) as HTMLInputElement).value).toBe("3000");
  });
});
