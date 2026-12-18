import { renderSettings as render, screen } from "../testing/renderSettings";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MachineConfig } from "@zibby/contracts";
import { MachineSection, MachineSectionTestId } from "./MachineSection";
import { PanelActionsTestId } from "./PanelActions";

const DEFAULTS: MachineConfig = {
  cloneRoot: "/Users/karel/Projects",
  generatedRoot: "/Users/karel/Documents/AI/Generated",
};

const { targetRef } = vi.hoisted(() => ({ targetRef: { current: null as unknown } }));
vi.mock("../../../state/desktopTarget", () => ({
  getDesktopTarget: () => targetRef.current,
  isRemoteMode: () => false,
}));

let config: MachineConfig = { ...DEFAULTS };
const setConfig = vi.fn();

vi.mock("../../machine", () => ({
  useMachineConfigQuery: () => ({ data: config }),
  useMachineIdentityQuery: () => ({ data: { id: "i1", name: "Home Mac", hostname: "home" } }),
  useUpdateMachineConfigMutation: () => ({ mutateAsync: setConfig, isPending: false }),
}));

vi.mock("../../companies", () => ({
  useCompaniesQuery: () => ({
    data: [
      { id: "acme", name: "Acme" },
      { id: "beta", name: "Beta" },
    ],
  }),
}));

beforeEach(() => {
  setConfig.mockReset();
  setConfig.mockResolvedValue(undefined);
  config = { ...DEFAULTS };
  targetRef.current = null;
});

describe("MachineSection", () => {
  it("offers the native folder picker in the desktop app", () => {
    (window as unknown as { zibbyDesktop?: unknown }).zibbyDesktop = { pickDirectory: vi.fn() };
    render(<MachineSection />);
    expect(screen.getAllByRole("button", { name: "Vybrat složku…" }).length).toBe(3);
    delete (window as unknown as { zibbyDesktop?: unknown }).zibbyDesktop;
  });

  it("shows no remote note locally and names the remote machine in remote mode", () => {
    const { unmount } = render(<MachineSection />);
    expect(screen.queryByTestId(MachineSectionTestId.RemoteNote)).not.toBeInTheDocument();
    unmount();
    targetRef.current = { mode: "remote", apiUrl: "http://x", instanceId: "i1", name: "Home Mac" };
    render(<MachineSection />);
    expect(screen.getByTestId(MachineSectionTestId.RemoteNote)).toHaveTextContent("Home Mac");
  });

  it("seeds the clone-root field from the loaded config", () => {
    render(<MachineSection />);
    expect(screen.getByTestId(MachineSectionTestId.CloneRoot)).toHaveValue("/Users/karel/Projects");
  });

  it("saves the edited clone root", async () => {
    render(<MachineSection />);
    const input = screen.getByTestId(MachineSectionTestId.CloneRoot);
    await userEvent.clear(input);
    await userEvent.type(input, "/Volumes/data/zibby-clones");
    await userEvent.click(screen.getByTestId(PanelActionsTestId.Save));
    expect(setConfig).toHaveBeenCalledWith({ body: { cloneRoot: "/Volumes/data/zibby-clones" } });
  });

  it("disables Save when the field is cleared", async () => {
    render(<MachineSection />);
    await userEvent.clear(screen.getByTestId(MachineSectionTestId.CloneRoot));
    expect(screen.getByTestId(PanelActionsTestId.Save)).toBeDisabled();
  });

  it("saves only the edited generated root and warns that old files stay put", async () => {
    render(<MachineSection />);
    const input = screen.getByTestId(MachineSectionTestId.GeneratedRoot);
    expect(input).toHaveValue("/Users/karel/Documents/AI/Generated");
    await userEvent.clear(input);
    await userEvent.type(input, "/Volumes/data/generated");
    expect(screen.getByText(/does not move existing files|nepřesune existující/)).toBeVisible();
    await userEvent.click(screen.getByTestId(PanelActionsTestId.Save));
    expect(setConfig).toHaveBeenCalledWith({ body: { generatedRoot: "/Volumes/data/generated" } });
  });

  it("seeds the vault field from config.vaultPath and saves an edit", async () => {
    config = { ...DEFAULTS, vaultPath: "~/Vault" };
    render(<MachineSection />);
    const input = screen.getByTestId(MachineSectionTestId.VaultPath);
    expect(input).toHaveValue("~/Vault");
    await userEvent.clear(input);
    await userEvent.type(input, "/Volumes/brain");
    await userEvent.click(screen.getByTestId(PanelActionsTestId.Save));
    expect(setConfig).toHaveBeenCalledWith({ body: { vaultPath: "/Volumes/brain" } });
  });

  it("clearing the vault field sends vaultPath: null (unset)", async () => {
    config = { ...DEFAULTS, vaultPath: "~/Vault" };
    render(<MachineSection />);
    await userEvent.clear(screen.getByTestId(MachineSectionTestId.VaultPath));
    await userEvent.click(screen.getByTestId(PanelActionsTestId.Save));
    expect(setConfig).toHaveBeenCalledWith({ body: { vaultPath: null } });
  });

  it("starts empty and is not dirty when vaultPath is unset", async () => {
    render(<MachineSection />);
    expect(screen.getByTestId(MachineSectionTestId.VaultPath)).toHaveValue("");
    expect(screen.queryByTestId(PanelActionsTestId.Save)).not.toBeInTheDocument();
  });

  describe("computer name (todo-38)", () => {
    const ID = "3f2b8c1e-4d5a-4b6c-8e9f-0a1b2c3d4e5f";
    beforeEach(() => {
      config = { ...DEFAULTS, instanceId: ID, name: "Kancelář" };
    });

    it("seeds the name and shows the instance id in the hint", () => {
      render(<MachineSection />);
      expect(screen.getByTestId(MachineSectionTestId.Name)).toHaveValue("Kancelář");
      expect(screen.getByText(new RegExp(ID))).toBeInTheDocument();
    });

    it("saves only the edited name", async () => {
      render(<MachineSection />);
      const input = screen.getByTestId(MachineSectionTestId.Name);
      await userEvent.clear(input);
      await userEvent.type(input, " Domů ");
      await userEvent.click(screen.getByTestId(PanelActionsTestId.Save));
      expect(setConfig).toHaveBeenCalledWith({ body: { name: "Domů" } });
    });

    it("disables Save for an empty name", async () => {
      render(<MachineSection />);
      await userEvent.clear(screen.getByTestId(MachineSectionTestId.Name));
      expect(screen.getByTestId(PanelActionsTestId.Save)).toBeDisabled();
    });
  });

  it("no longer edits companies", () => {
    render(<MachineSection />);
    expect(screen.queryAllByTestId(/^machine-company/)).toHaveLength(0);
  });
});
