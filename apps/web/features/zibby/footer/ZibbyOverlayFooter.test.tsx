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

describe("ZibbyOverlayFooter stop square", () => {
  it("shows a labelled stop square while Zibby reads and calls onStopSpeaking", () => {
    const onStop = vi.fn();
    renderWithProviders(
      <ZibbyOverlayFooter
        speaking
        mode="ptt"
        muted={false}
        onModeChange={vi.fn()}
        onMutedChange={vi.fn()}
        onStopSpeaking={onStop}
      />,
    );
    const stop = screen.getByTestId(ZibbyOverlayFooterTestId.StopSpeaking);
    expect(stop).toHaveAccessibleName("Zastavit čtení");
    fireEvent.click(stop);
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it("is absent when not speaking, when muted, or when voice is unavailable", () => {
    const base = { mode: "ptt" as const, onModeChange: vi.fn(), onMutedChange: vi.fn() };
    const { unmount: u1 } = renderWithProviders(
      <ZibbyOverlayFooter {...base} muted={false} speaking={false} />,
    );
    expect(screen.queryByTestId(ZibbyOverlayFooterTestId.StopSpeaking)).toBeNull();
    u1();
    const { unmount: u2 } = renderWithProviders(<ZibbyOverlayFooter {...base} muted speaking />);
    expect(screen.queryByTestId(ZibbyOverlayFooterTestId.StopSpeaking)).toBeNull();
    u2();
    renderWithProviders(<ZibbyOverlayFooter {...base} speaking voiceUnavailable muted={false} />);
    expect(screen.queryByTestId(ZibbyOverlayFooterTestId.StopSpeaking)).toBeNull();
  });
});
