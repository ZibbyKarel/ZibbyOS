import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { MachineConfig } from "@zibby/contracts";
import { ZibbySectionTestId } from "@zibby/design-system";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderAutonomy } from "../test/renderAutonomy";
import { ContainerTestId } from "@zibby/design-system";
import { ModePopoverTestId } from "./ModePopover";
import { ActiveCompanyControl, ActiveCompanyControlTestId } from "./ActiveCompanyControl";

let companies = [
  { id: "acme", name: "Acme" },
  { id: "beta", name: "Beta" },
];
let config: MachineConfig = { cloneRoot: "/c", generatedRoot: "/g", companies: ["acme"] };
const mutate = vi.fn();

vi.mock("../../companies", () => ({ useCompaniesQuery: () => ({ data: companies }) }));
vi.mock("../../machine", () => ({
  useMachineConfigQuery: () => ({ data: config }),
  useUpdateMachineConfigMutation: () => ({ mutate, isPending: false }),
}));

const option = (id: string) => screen.getByTestId(`${ActiveCompanyControlTestId.Option}-${id}`);

beforeEach(() => {
  mutate.mockReset();
  companies = [
    { id: "acme", name: "Acme" },
    { id: "beta", name: "Beta" },
  ];
  config = { cloneRoot: "/c", generatedRoot: "/g", companies: ["acme"] };
});

describe("ActiveCompanyControl", () => {
  it("renders nothing without companies", () => {
    companies = [];
    renderAutonomy(<ActiveCompanyControl />);
    expect(screen.queryByTestId(ZibbySectionTestId.CompanyButton)).toBeNull();
  });

  it("names the one active company", () => {
    renderAutonomy(<ActiveCompanyControl />);
    const button = screen.getByTestId(ZibbySectionTestId.CompanyButton);
    expect(button).toHaveTextContent("Acme");
    expect(button).toHaveAccessibleName("Aktivní firma: Acme");
  });

  it("reads an empty list as all companies", () => {
    config = { ...config, companies: [] };
    renderAutonomy(<ActiveCompanyControl />);
    expect(screen.getByTestId(ZibbySectionTestId.CompanyButton)).toHaveTextContent("Všechny firmy");
  });

  it("compact shows the logo only", () => {
    renderAutonomy(<ActiveCompanyControl compact />);
    expect(screen.getByTestId(ZibbySectionTestId.CompanyButton)).not.toHaveTextContent("Acme");
  });

  it("picking a company saves it as the only one and closes the picker", async () => {
    renderAutonomy(<ActiveCompanyControl />);
    await userEvent.click(screen.getByTestId(ZibbySectionTestId.CompanyButton));
    expect(option("acme")).toHaveAttribute("aria-current", "true");
    expect(option("beta")).not.toHaveAttribute("aria-current");
    await userEvent.click(option("beta"));
    expect(mutate.mock.calls[0]?.[0]).toEqual({ body: { companies: ["beta"] } });
    expect(screen.queryByTestId(ModePopoverTestId.Panel)).toBeNull();
  });

  it("picking all saves an empty list", async () => {
    renderAutonomy(<ActiveCompanyControl compact />);
    await userEvent.click(screen.getByTestId(ZibbySectionTestId.CompanyButton));
    await userEvent.click(option("all"));
    expect(mutate.mock.calls[0]?.[0]).toEqual({ body: { companies: [] } });
    expect(screen.queryByTestId(`${ActiveCompanyControlTestId.Option}-all`)).toBeNull();
  });

  it("centres the picker on the company segment and pads its content", async () => {
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      left: 500,
      right: 600,
      top: 10,
      bottom: 42,
      width: 100,
      height: 32,
    } as DOMRect);
    renderAutonomy(<ActiveCompanyControl />);
    await userEvent.click(screen.getByTestId(ZibbySectionTestId.CompanyButton));
    const panel = screen.getByTestId(ModePopoverTestId.Panel);
    // segment centre 550, panel width 320 -> left 390
    expect(panel.style.left).toBe("390px");
    expect(panel.querySelector(`[data-testid="${ContainerTestId.Root}"]`)).toHaveStyle({
      padding: "var(--sp-150) var(--sp-150) var(--sp-150) var(--sp-150)",
    });
    rect.mockRestore();
  });
});
