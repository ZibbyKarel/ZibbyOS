import { beforeEach, describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { DropdownTestId } from "@zibby/design-system";
import type { Team } from "@zibby/contracts";
import { renderWithProviders as render, screen } from "../../../test/render";
import { TeamSettingsPanel } from "./TeamSettingsPanel";

let integrations: { kind: string }[] = [];
vi.mock("../../companies", () => ({
  useCompaniesQuery: () => ({ data: [{ id: "acme", name: "Acme" }] }),
}));
vi.mock("../../integrations/queries", () => ({
  useCompanyIntegrationsQuery: () => ({ data: integrations }),
}));

const team: Team = { id: "platform", name: "Platform", slug: "acme/platform", companyId: "x" };

beforeEach(() => {
  integrations = [];
});

async function pickCompany(label: string) {
  await userEvent.click(screen.getByTestId(DropdownTestId.Trigger));
  const option = screen.getAllByTestId(DropdownTestId.Option).find((o) => o.textContent === label);
  await userEvent.click(option as HTMLElement);
}

describe("TeamSettingsPanel", () => {
  it("picking a company saves its id; picking none saves null", async () => {
    const onSave = vi.fn();
    render(<TeamSettingsPanel onSave={onSave} team={team} />);
    await pickCompany("Acme");
    expect(onSave).toHaveBeenLastCalledWith({ companyId: "acme" });
    await pickCompany("Bez firmy");
    expect(onSave).toHaveBeenLastCalledWith({ companyId: null });
  });

  it("clearing the code owner saves null", async () => {
    const onSave = vi.fn();
    render(<TeamSettingsPanel onSave={onSave} team={team} />);
    await userEvent.click(screen.getByTestId("team-slug"));
    await userEvent.clear(screen.getByTestId("team-slug-input"));
    await userEvent.keyboard("{Enter}");
    expect(onSave).toHaveBeenCalledWith({ slug: null });
  });

  it("shows the board row only when the company has a Jira account", () => {
    const { unmount } = render(<TeamSettingsPanel onSave={vi.fn()} team={team} />);
    expect(screen.queryByTestId("team-board")).not.toBeInTheDocument();
    unmount();
    integrations = [{ kind: "jira" }];
    render(<TeamSettingsPanel onSave={vi.fn()} team={team} />);
    expect(screen.getByTestId("team-board")).toBeInTheDocument();
  });
});
