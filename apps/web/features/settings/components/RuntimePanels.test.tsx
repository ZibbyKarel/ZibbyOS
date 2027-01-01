import { SystemConfigSchema } from "@zibby/contracts";
import { fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { renderSettings as render, screen, within } from "../testing/renderSettings";
import { RuntimePanels, RuntimePanelsTestId } from "./RuntimePanels";

const config = SystemConfigSchema.parse({});

const { save } = vi.hoisted(() => ({ save: vi.fn() }));
vi.mock("../../system", () => ({
  useSystemConfigQuery: () => ({ data: config }),
  useSetSystemConfigMutation: () => ({ mutateAsync: save, isPending: false }),
}));
vi.mock("../../downloads/queries", () => ({
  useDownloadProvidersQuery: () => ({
    data: [{ id: "webshare", name: "Webshare.cz", maxParallel: 2 }],
  }),
}));

describe("RuntimePanels", () => {
  it("offers the native folder picker in the desktop app", () => {
    (window as unknown as { zibbyDesktop?: unknown }).zibbyDesktop = { pickDirectory: vi.fn() };
    render(<RuntimePanels />);
    expect(screen.getByRole("button", { name: "Vybrat složku…" })).toBeInTheDocument();
    delete (window as unknown as { zibbyDesktop?: unknown }).zibbyDesktop;
  });

  it("lists the goal engine heartbeat with the other schedulers", () => {
    render(<RuntimePanels />);
    expect(screen.getByTestId(`${RuntimePanelsTestId.Tick}-goalEngineTickMs`)).toBeInTheDocument();
    expect(screen.getAllByText("Cíle").length).toBeGreaterThan(0);
  });

  it("names each provider's own limit next to the download limit", () => {
    render(<RuntimePanels />);
    expect(screen.getByText(/Bez účtu: Webshare\.cz 2\./)).toBeInTheDocument();
    expect(screen.getByTestId(RuntimePanelsTestId.MaxDownloads)).toBeInTheDocument();
    expect(screen.getByTestId(RuntimePanelsTestId.DownloadDir)).toHaveValue("~/Downloads");
  });

  it("saves stuckRunMinutes 45", async () => {
    save.mockReset();
    render(<RuntimePanels />);
    const input = within(screen.getByTestId(RuntimePanelsTestId.StuckMinutes)).getByTestId(
      "settings-stepper-input",
    );
    fireEvent.change(input, { target: { value: "45" } });
    expect(input).toHaveValue("45");
    await userEvent.click(screen.getAllByRole("button", { name: /Uložit/ })[0] as HTMLElement);
    expect(save).toHaveBeenCalledWith({
      body: expect.objectContaining({ stuckRunMinutes: 45 }),
    });
  });

  it("flags a folder the API would refuse", async () => {
    render(<RuntimePanels />);
    const dir = screen.getByTestId(RuntimePanelsTestId.DownloadDir);
    await userEvent.clear(dir);
    await userEvent.type(dir, "films");
    expect(screen.getByText("Složka musí začínat / nebo ~/.")).toBeInTheDocument();
  });

  it("has the clipboard watch off by default, explains what it keeps, and saves it with the document", async () => {
    save.mockReset();
    render(<RuntimePanels />);
    const toggle = screen.getByTestId(RuntimePanelsTestId.ClipboardWatch);
    expect(toggle).not.toBeChecked();
    expect(screen.getByText(/Nic dalšího ze schránky se neukládá/)).toBeInTheDocument();
    expect(screen.getByText(/jen v desktopové aplikaci/)).toBeInTheDocument();
    await userEvent.click(toggle);
    await userEvent.click(screen.getAllByRole("button", { name: /Uložit/ })[0] as HTMLElement);
    expect(save).toHaveBeenCalledWith({
      body: expect.objectContaining({ downloadClipboardWatch: true }),
    });
  });
});
