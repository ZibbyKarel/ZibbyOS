import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { render } from "../../utils/testRender";
import { ZibbyVoiceDock, ZibbyVoiceDockTestId } from "./ZibbyVoiceDock";

describe("ZibbyVoiceDock", () => {
  it("renders the state line, the live transcript (interim muted) and the hints", () => {
    render(
      <ZibbyVoiceDock
        final="Hand the rebase"
        hints={<span>Esc cancel</span>}
        interim="to the agent"
        status="Listening · English"
      />,
    );
    expect(screen.getByTestId(ZibbyVoiceDockTestId.Status)).toHaveTextContent(
      "Listening · English",
    );
    const transcript = screen.getByTestId(ZibbyVoiceDockTestId.Transcript);
    expect(transcript).toHaveAttribute("aria-live", "polite");
    expect(transcript).toHaveTextContent("Hand the rebase to the agent");
    expect(screen.getByTestId(ZibbyVoiceDockTestId.Interim)).toHaveClass("text-ink-3");
    expect(screen.getByTestId(ZibbyVoiceDockTestId.Hints)).toHaveTextContent("Esc cancel");
  });

  it("the wave follows the mic level and is hidden from assistive tech", () => {
    const { rerender } = render(<ZibbyVoiceDock level={0} status="s" />);
    expect(screen.getByTestId(ZibbyVoiceDockTestId.Wave)).toHaveAttribute("aria-hidden", "true");
    const bars = () => screen.getAllByTestId(ZibbyVoiceDockTestId.WaveBar);
    expect(bars()).toHaveLength(7);
    expect(bars()[2]).toHaveStyle({ transform: "scaleY(0.2)" });
    rerender(<ZibbyVoiceDock level={1} status="s" />);
    expect(bars()[2]).toHaveStyle({ transform: "scaleY(1)" });
  });
});
