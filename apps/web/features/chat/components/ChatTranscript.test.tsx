import { render, screen } from "@testing-library/react";
import { ZibbyOrbTestId } from "@zibby/design-system";
import { describe, expect, it, vi } from "vitest";
import { ChatTranscript } from "./ChatTranscript";

let status: { paused: boolean; mode: string } = { paused: false, mode: "auto" };
vi.mock("../../autopilot/queries", () => ({ useAutopilotQuery: () => ({ data: status }) }));
vi.mock("next-intl", () => ({
  useLocale: () => "en",
  useTranslations: () => (key: string) => key,
}));

describe("ChatTranscript message orb", () => {
  it.each([
    [{ paused: false, mode: "auto" }, "speak"],
    [{ paused: false, mode: "semi" }, "think"],
    [{ paused: false, mode: "manual" }, "sleep"],
    [{ paused: true, mode: "auto" }, "sleep"],
  ])("shows the mode's state for %o", (next, expected) => {
    status = next;
    render(<ChatTranscript thinking messages={[]} />);
    expect(screen.getByTestId(ZibbyOrbTestId.Root)).toHaveAttribute("data-state", expected);
  });
});
