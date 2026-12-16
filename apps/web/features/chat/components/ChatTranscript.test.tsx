import { render, screen } from "@testing-library/react";
import { ZibbyOrbTestId } from "@zibby/design-system";
import { describe, expect, it, vi } from "vitest";
import { ChatTranscript } from "./ChatTranscript";

let status: { paused: boolean } = { paused: false };
vi.mock("../../autonomy/queries", () => ({ useAutonomyQuery: () => ({ data: status }) }));
vi.mock("next-intl", () => ({
  useLocale: () => "en",
  useTranslations: () => (key: string) => key,
}));

describe("ChatTranscript message orb", () => {
  it.each([
    [{ paused: false }, "speak"],
    [{ paused: true }, "sleep"],
  ])("shows the duty state for %o", (next, expected) => {
    status = next;
    render(<ChatTranscript thinking messages={[]} />);
    expect(screen.getByTestId(ZibbyOrbTestId.Root)).toHaveAttribute("data-state", expected);
  });
});
