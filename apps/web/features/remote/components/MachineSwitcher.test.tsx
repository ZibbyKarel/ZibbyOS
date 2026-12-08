import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChipTestId, DialogTestId, MenuButtonTestId, StatusDotTestId } from "@zibby/design-system";
import { renderWithProviders, screen, waitFor, within } from "../../../test/render";
import type { DesktopInstance, DesktopTarget } from "../../../state/desktopTarget";
import { MachineSwitcher, MachineSwitcherTestId } from "./MachineSwitcher";

let mockIdentity: { id: string; name: string | null; hostname: string } | undefined;
let mockHealthy = true;
vi.mock("../../machine", () => ({ useMachineIdentityQuery: () => ({ data: mockIdentity }) }));
vi.mock("../../health", () => ({ useHealthQuery: () => ({ isSuccess: mockHealthy }) }));

const HOME: DesktopInstance = {
  instanceId: "home-1",
  name: "Home Mac",
  apiUrl: "https://home.ts.net:8443",
  online: true,
  active: false,
};
const list = vi.fn<() => Promise<DesktopInstance[]>>();
const switchTo = vi.fn<(id: string | null) => Promise<"cancelled" | "switching">>();
const add = vi.fn();

function setBridge(target: DesktopTarget | null) {
  (window as unknown as { zibbyDesktop: unknown }).zibbyDesktop = {
    target,
    instances: { list, add, switchTo },
  };
}

const LOCAL: DesktopTarget = {
  mode: "local",
  apiUrl: "http://localhost:4333",
  instanceId: "office-1",
  name: "Kancelář",
  localName: "Kancelář",
};
const REMOTE: DesktopTarget = {
  mode: "remote",
  apiUrl: HOME.apiUrl,
  instanceId: HOME.instanceId,
  name: "Home Mac",
  localName: "Kancelář",
};

const item = (id: string) => screen.getByTestId(`${MenuButtonTestId.Item}-${id}`);

describe("MachineSwitcher (todo-40)", () => {
  beforeEach(() => {
    list.mockReset().mockResolvedValue([HOME]);
    switchTo.mockReset().mockResolvedValue("switching");
    mockHealthy = true;
    mockIdentity = { id: "office-1", name: "Kancelář", hostname: "mac" };
  });
  afterEach(() => {
    delete (window as unknown as { zibbyDesktop?: unknown }).zibbyDesktop;
  });

  it("local: the trigger shows the name and the menu lists this computer, instances and Add", async () => {
    setBridge(LOCAL);
    renderWithProviders(<MachineSwitcher />);
    const trigger = screen.getByTestId(MachineSwitcherTestId.Trigger);
    expect(trigger).toHaveTextContent("Kancelář");
    expect(within(trigger).getByTestId(StatusDotTestId.Dot)).toHaveClass("bg-ok");
    // The dot's state is in the accessible name, not only its colour; the menu is named.
    expect(trigger).toHaveAccessibleName("Kancelář (online)");
    expect(screen.queryByTestId(MachineSwitcherTestId.Back)).toBeNull();

    await userEvent.click(trigger);
    expect(item("local")).toHaveTextContent("Tento počítač");
    expect(item("local")).toHaveTextContent("Kancelář");
    await waitFor(() => expect(item("instance-home-1")).toHaveTextContent("Home Mac"));
    expect(item("instance-home-1")).toHaveTextContent("online");
    expect(item("add")).toHaveTextContent("Přidat instanci…");
    expect(screen.getByTestId(MenuButtonTestId.Menu)).toHaveAccessibleName("Přepnout počítač");

    await userEvent.click(item("instance-home-1"));
    expect(switchTo).toHaveBeenCalledWith("home-1");
  });

  it("marks an unreachable API with the error dot", () => {
    mockHealthy = false;
    setBridge(LOCAL);
    renderWithProviders(<MachineSwitcher />);
    const trigger = screen.getByTestId(MachineSwitcherTestId.Trigger);
    expect(within(trigger).getByTestId(StatusDotTestId.Dot)).toHaveClass("bg-bad");
  });

  it("opens the add dialog from the menu", async () => {
    setBridge(LOCAL);
    renderWithProviders(<MachineSwitcher />);
    await userEvent.click(screen.getByTestId(MachineSwitcherTestId.Trigger));
    await userEvent.click(item("add"));
    expect(screen.getByTestId(DialogTestId.Root)).toBeInTheDocument();
  });

  it("remote: labels the chip 'Remote: <name>' and Back switches to this computer", async () => {
    // Offline remote: no identity, the name falls back to the target's.
    mockIdentity = undefined;
    mockHealthy = false;
    setBridge(REMOTE);
    renderWithProviders(<MachineSwitcher />);
    const trigger = screen.getByTestId(MachineSwitcherTestId.Trigger);
    expect(trigger).toHaveTextContent("Remote: Home Mac");
    expect(trigger).toHaveAccessibleName("Remote: Home Mac (offline)");
    await userEvent.click(screen.getByTestId(MachineSwitcherTestId.Back));
    expect(switchTo).toHaveBeenCalledWith(null);
  });

  it("without a bridge renders a static chip and no menu", () => {
    renderWithProviders(<MachineSwitcher />);
    const chip = screen.getByTestId(MachineSwitcherTestId.Root);
    expect(chip).toHaveTextContent("Kancelář");
    expect(chip).toHaveAccessibleName("Kancelář (online)");
    expect(within(chip).getByTestId(ChipTestId.Dot)).toBeInTheDocument();
    expect(screen.queryByTestId(MachineSwitcherTestId.Trigger)).toBeNull();
    expect(list).not.toHaveBeenCalled();
  });

  it("probes the instances only when the menu opens, not on mount or on the closing click", async () => {
    setBridge(LOCAL);
    renderWithProviders(<MachineSwitcher />);
    const trigger = screen.getByTestId(MachineSwitcherTestId.Trigger);
    expect(list).not.toHaveBeenCalled();
    await userEvent.click(trigger);
    await waitFor(() => expect(list).toHaveBeenCalledTimes(1));
    await userEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(list).toHaveBeenCalledTimes(1);
  });

  it("disables switching while a switch is pending", async () => {
    switchTo.mockReturnValue(new Promise(() => {}));
    setBridge(REMOTE);
    renderWithProviders(<MachineSwitcher />);
    await userEvent.click(screen.getByTestId(MachineSwitcherTestId.Back));
    expect(screen.getByTestId(MachineSwitcherTestId.Back)).toBeDisabled();
    await userEvent.click(screen.getByTestId(MachineSwitcherTestId.Trigger));
    await waitFor(() => expect(item("instance-home-1")).toHaveAttribute("aria-disabled", "true"));
    expect(item("local")).toHaveAttribute("aria-disabled", "true");
    expect(switchTo).toHaveBeenCalledTimes(1);
  });

  it("shows a failed switch, but stays silent when the operator cancels", async () => {
    setBridge(REMOTE);
    switchTo.mockResolvedValueOnce("cancelled");
    renderWithProviders(<MachineSwitcher />);
    await userEvent.click(screen.getByTestId(MachineSwitcherTestId.Back));
    await waitFor(() => expect(switchTo).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId(MachineSwitcherTestId.Error)).toBeNull();
    switchTo.mockRejectedValueOnce(new Error("ipc"));
    await userEvent.click(screen.getByTestId(MachineSwitcherTestId.Back));
    expect(await screen.findByTestId(MachineSwitcherTestId.Error)).toHaveTextContent(
      "Přepnutí se nepovedlo.",
    );
  });
});
