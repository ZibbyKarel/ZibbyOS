import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DialogTestId } from "@zibby/design-system";
import { act, renderWithProviders, screen } from "../../test/render";
import { DesktopUpdateHost, DesktopUpdateHostTestId } from "./DesktopUpdateHost";
import type { DesktopUpdateState } from "./desktopUpdate";

let mockRuns: { status: string }[] = [];
vi.mock("../runs/useLiveRuns", () => ({ useLiveRuns: () => mockRuns }));
let mockBooted = true;
vi.mock("../../components/layout/BootSplash/BootSplash", () => ({
  useBootDone: () => mockBooted,
}));

type Win = { zibbyDesktop?: unknown };
let emit: (state: DesktopUpdateState) => void = () => undefined;
const ack = vi.fn();
const intent = vi.fn();

function installBridge(): void {
  (window as unknown as Win).zibbyDesktop = {
    update: {
      onState: (cb: (s: DesktopUpdateState) => void) => {
        emit = cb;
        return () => undefined;
      },
      ack,
      intent,
    },
  };
}

const offer = () =>
  act(() => emit({ status: "available", version: "2.0.0", notes: "Faster chat." }));

describe("DesktopUpdateHost", () => {
  beforeEach(() => {
    mockRuns = [];
    installBridge();
  });
  afterEach(() => {
    delete (window as unknown as Win).zibbyDesktop;
    vi.clearAllMocks();
  });

  it("renders nothing without the desktop bridge (plain browser, old app)", () => {
    delete (window as unknown as Win).zibbyDesktop;
    const { container } = renderWithProviders(<DesktopUpdateHost />);
    expect(container.firstElementChild).toBeEmptyDOMElement(); // only the providers' root
    (window as unknown as Win).zibbyDesktop = { checkForUpdates: vi.fn() };
    renderWithProviders(<DesktopUpdateHost />);
    expect(screen.queryByTestId(DialogTestId.Root)).toBeNull();
  });

  it("acks and shows the offer with the version and notes", () => {
    renderWithProviders(<DesktopUpdateHost />);
    expect(screen.queryByTestId(DialogTestId.Root)).toBeNull();
    offer();
    expect(ack).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId(DialogTestId.Title)).toHaveTextContent("2.0.0");
    expect(screen.getByTestId(DesktopUpdateHostTestId.Notes)).toHaveTextContent("Faster chat.");
    expect(screen.queryByTestId(DesktopUpdateHostTestId.Runs)).toBeNull();
  });

  it.each([
    [DesktopUpdateHostTestId.Install, "install"],
    [DesktopUpdateHostTestId.Later, "later"],
    [DesktopUpdateHostTestId.Skip, "skip"],
  ] as const)("%s sends only the %s intent", async (button, expected) => {
    renderWithProviders(<DesktopUpdateHost />);
    offer();
    await userEvent.click(screen.getByTestId(button));
    expect(intent).toHaveBeenCalledTimes(1);
    expect(intent).toHaveBeenCalledWith(expected);
  });

  it("closing the offer means Later", async () => {
    renderWithProviders(<DesktopUpdateHost />);
    offer();
    await userEvent.click(screen.getByTestId(DialogTestId.CloseButton));
    expect(intent).toHaveBeenCalledWith("later");
  });

  it("counts only the runs a restart stops", () => {
    mockRuns = [{ status: "running" }, { status: "pending" }, { status: "scheduled" }];
    renderWithProviders(<DesktopUpdateHost />);
    offer();
    expect(screen.getByTestId(DesktopUpdateHostTestId.Runs)).toHaveTextContent("2");
  });

  it("neither shows nor acks the offer while the boot splash still covers the app", () => {
    mockBooted = false;
    try {
      renderWithProviders(<DesktopUpdateHost />);
      offer();
      expect(ack).not.toHaveBeenCalled();
      expect(screen.queryByTestId(DialogTestId.Root)).toBeNull();
    } finally {
      mockBooted = true;
    }
  });

  it("follows the download, then the error, and hides on idle", () => {
    renderWithProviders(<DesktopUpdateHost />);
    act(() => emit({ status: "downloading", version: "2.0.0", progress: 0.42 }));
    expect(screen.getByTestId(DesktopUpdateHostTestId.Progress)).toBeInTheDocument();
    act(() => emit({ status: "error", version: "2.0.0", error: "sha256 mismatch" }));
    expect(screen.getByTestId(DesktopUpdateHostTestId.Error)).toHaveTextContent("sha256 mismatch");
    act(() => emit({ status: "idle" }));
    expect(screen.queryByTestId(DialogTestId.Root)).toBeNull();
    expect(ack).not.toHaveBeenCalled();
  });
});
