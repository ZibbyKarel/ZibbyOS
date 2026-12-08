import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { render } from "../../utils/testRender";
import { CountPill, CountPillTestId } from "./CountPill";

describe("CountPill", () => {
  it("shows the count and exposes an optional accessible name", () => {
    render(<CountPill ariaLabel="3 own settings">3</CountPill>);
    const pill = screen.getByTestId(CountPillTestId.Root);
    expect(pill).toHaveTextContent("3");
    expect(pill).toHaveAccessibleName("3 own settings");
  });
});
