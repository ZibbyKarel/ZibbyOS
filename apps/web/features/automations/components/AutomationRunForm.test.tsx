import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TextAreaFieldTestId } from "@zibby/design-system";
import { renderWithProviders, screen } from "../../../test/render";
import { AutomationRunForm, AutomationRunFormTestId } from "./AutomationRunForm";

const mutate = vi.fn();
vi.mock("../mutations", () => ({
  useTriggerAutomationMutation: () => ({ mutate, isPending: false }),
}));

beforeEach(() => mutate.mockClear());

describe("AutomationRunForm", () => {
  it("sends the trimmed prompt with the trigger and closes", async () => {
    const onClose = vi.fn();
    renderWithProviders(<AutomationRunForm automationId="digest" onClose={onClose} />);
    await userEvent.type(
      screen.getByTestId(TextAreaFieldTestId.Control),
      "  chci projít včerejšek ",
    );
    await userEvent.click(screen.getByTestId(AutomationRunFormTestId.Run));
    expect(mutate.mock.calls[0]![0]).toEqual({
      params: { id: "digest" },
      body: { prompt: "chci projít včerejšek" },
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("sends an empty body when the prompt is blank", async () => {
    renderWithProviders(<AutomationRunForm automationId="digest" onClose={() => {}} />);
    await userEvent.click(screen.getByTestId(AutomationRunFormTestId.Run));
    expect(mutate.mock.calls[0]![0]).toEqual({ params: { id: "digest" }, body: {} });
  });
});
