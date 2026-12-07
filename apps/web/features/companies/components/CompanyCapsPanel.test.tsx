import { describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import type { Company } from "@zibby/contracts";
import { renderWithProviders as render, screen } from "../../../test/render";
import { companyUsage } from "../companyUsage";
import { CompanyCapsPanel, CompanyCapsPanelTestId } from "./CompanyCapsPanel";

const budget: NonNullable<Company["budget"]> = { dailyRuns: 3, monthlyCostCapUsd: 20 };
const t = (k: string) => k;

function renderPanel(saving = false) {
  const onSaveBudget = vi.fn();
  render(
    <CompanyCapsPanel
      budget={budget}
      onSaveBudget={onSaveBudget}
      saving={saving}
      t={t}
      usage={companyUsage(budget, undefined, new Set())}
    />,
  );
  return onSaveBudget;
}

describe("CompanyCapsPanel", () => {
  it("edits a cap in place and sends the whole merged budget", async () => {
    const onSaveBudget = renderPanel();
    const cell = `${CompanyCapsPanelTestId.Cap}-monthly-spend`;
    await userEvent.click(screen.getByTestId(cell));
    const input = screen.getByTestId(`${cell}-input`);
    await userEvent.clear(input);
    await userEvent.type(input, "50{Enter}");
    expect(onSaveBudget).toHaveBeenCalledWith({ ...budget, monthlyCostCapUsd: 50 });
  });

  it("an invalid cap reverts without saving", async () => {
    const onSaveBudget = renderPanel();
    const cell = `${CompanyCapsPanelTestId.Cap}-daily-runs`;
    await userEvent.click(screen.getByTestId(cell));
    const input = screen.getByTestId(`${cell}-input`);
    await userEvent.clear(input);
    await userEvent.type(input, "abc{Enter}");
    expect(onSaveBudget).not.toHaveBeenCalled();
  });

  it("cap cells are disabled while a save is pending", () => {
    renderPanel(true);
    expect(screen.getByTestId(`${CompanyCapsPanelTestId.Cap}-weekly-runs`)).toBeDisabled();
  });
});
