import type { DownloadBatch } from "@zibby/contracts";
import { DialogTestId, ProgressRingTestId } from "@zibby/design-system";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders, screen } from "../../../test/render";
import { batch, item } from "../../downloads/testing/fixtures";
import { AddLinksDialogTestId as Links } from "../../downloads/components/AddLinksDialog";
import { DownloadQueueControlsTestId as Controls } from "../../downloads/components/DownloadQueueControls";
import type { BridgeWidget } from "../grid/layout";
import { DownloadsWidget, DownloadsWidgetTestId as Id } from "./DownloadsWidget";
import { type BridgeWidgetProps, WIDGETS } from "./registry";

const api = vi.hoisted(() => ({
  batches: [] as unknown[],
  collected: 0,
  batchesError: false,
  collectorError: false,
  stopped: false,
  refetch: vi.fn(),
  setControl: vi.fn(),
}));
vi.mock("../../downloads/queries", () => ({
  useDownloadBatchesQuery: () => ({
    data: api.batchesError ? undefined : (api.batches as DownloadBatch[]),
    isPending: false,
    isError: api.batchesError,
    refetch: api.refetch,
  }),
  useDownloadCollectorQuery: () => ({
    data: api.collectorError
      ? undefined
      : { entries: Array.from({ length: api.collected }, (_, i) => ({ id: `c${i}` })) },
    isPending: false,
    isError: api.collectorError,
    refetch: api.refetch,
  }),
  useDownloadControlQuery: () => ({ data: { stopped: api.stopped } }),
  useDownloadProvidersQuery: () => ({ data: [] }),
}));
vi.mock("../../downloads/mutations", () => ({
  useSetDownloadControlMutation: () => ({
    mutate: api.setControl,
    isPending: false,
    error: null,
  }),
  useAddCollectorLinksMutation: () => ({ mutate: vi.fn(), reset: vi.fn(), isPending: false }),
}));

const widget: BridgeWidget = { id: "w-d", type: "downloads", x: 0, y: 0, w: 4, h: 4 };
const onEmptyChange = vi.fn();
const onCountChange = vi.fn();
const props: BridgeWidgetProps = {
  widget,
  adding: false,
  onEmptyChange,
  onCountChange,
  selection: null,
  onOpen: vi.fn(),
  epicClosed: {},
  onEpicToggle: vi.fn(),
};

describe("DownloadsWidget", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.batches = [];
    api.collected = 0;
    api.batchesError = false;
    api.collectorError = false;
    api.stopped = false;
  });

  it("links the ring to the downloads page and drops the separate link", () => {
    renderWithProviders(<DownloadsWidget {...props} />);
    const link = screen.getByRole("link");
    expect(link).toBe(screen.getByTestId(Id.Summary));
    expect(link).toHaveAttribute("href", "/work/downloads");
    expect(link).toContainElement(screen.getByTestId(ProgressRingTestId.Root));
    expect(link).toContainElement(screen.getByTestId(Id.Files));
    expect(screen.queryByText("Otevřít stahování")).not.toBeInTheDocument();
  });

  it("plays and stops the queue from the widget", async () => {
    const { unmount } = renderWithProviders(<DownloadsWidget {...props} />);
    await userEvent.click(screen.getByTestId(Controls.Stop));
    expect(api.setControl).toHaveBeenLastCalledWith({ body: { stopped: true } });
    unmount();
    api.stopped = true;
    renderWithProviders(<DownloadsWidget {...props} />);
    await userEvent.click(screen.getByRole("button", { name: "Spustit stahování" }));
    expect(api.setControl).toHaveBeenLastCalledWith({ body: { stopped: false } });
  });

  it("stays open while stopped, so the queue can be started", () => {
    api.stopped = true;
    renderWithProviders(<DownloadsWidget {...props} />);
    expect(onEmptyChange).toHaveBeenLastCalledWith(false);
  });

  it("opens the add-links dialog from the header +", async () => {
    const onAddingChange = vi.fn();
    renderWithProviders(<DownloadsWidget {...props} adding onAddingChange={onAddingChange} />);
    expect(screen.getByTestId(Links.Links)).toBeInTheDocument();
    await userEvent.click(screen.getByTestId(DialogTestId.CloseButton));
    expect(onAddingChange).toHaveBeenCalledWith(false);
  });

  it.each([
    [3, 2, "30px"],
    [4, 4, "44px"],
  ])("sizes the ring for a %i×%i widget", (w, h, width) => {
    renderWithProviders(<DownloadsWidget {...props} widget={{ ...widget, w, h }} />);
    expect(screen.getByTestId(ProgressRingTestId.Root).style.width).toBe(width);
  });

  it("keeps the ring and controls above the counts", () => {
    renderWithProviders(<DownloadsWidget {...props} />);
    const top = screen.getByTestId(Id.Top);
    expect(top).toContainElement(screen.getByTestId(Id.Summary));
    expect(top).toContainElement(screen.getByTestId(Controls.Start));
    for (const below of [Id.Active, Id.Collected])
      expect(
        top.compareDocumentPosition(screen.getByTestId(below)) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
  });

  it("offers the header + in the registry", () => {
    expect(WIDGETS.downloads.addable).toBe(true);
  });

  it("says when the operator stopped every download", () => {
    const { unmount } = renderWithProviders(<DownloadsWidget {...props} />);
    expect(screen.queryByTestId(Id.Stopped)).not.toBeInTheDocument();
    unmount();
    api.stopped = true;
    renderWithProviders(<DownloadsWidget {...props} />);
    expect(screen.getByTestId(Id.Stopped).textContent).toBe("Stahování je zastavené");
  });

  it("is empty with nothing active and an empty collector", () => {
    renderWithProviders(<DownloadsWidget {...props} />);
    expect(onEmptyChange).toHaveBeenLastCalledWith(true);
  });

  it("shows the overall ring, file counts, active and collector counts", () => {
    api.collected = 3;
    api.batches = [
      batch({
        items: [
          item({ id: "a", state: "downloading", size: 100, receivedBytes: 50 }),
          item({ id: "b", state: "done", size: 100, receivedBytes: 100 }),
        ],
      }),
    ];
    renderWithProviders(<DownloadsWidget {...props} />);
    expect(screen.getByTestId(ProgressRingTestId.Root)).toHaveAttribute("aria-valuenow", "75");
    expect(screen.getByTestId(Id.Files).textContent).toBe("1 z 2 souborů");
    expect(screen.getByTestId(Id.Active).textContent).toBe("1 aktivní");
    expect(screen.getByTestId(Id.Collected).textContent).toBe("3 odkazy ve sběrači");
    expect(onEmptyChange).toHaveBeenLastCalledWith(false);
    expect(onCountChange).toHaveBeenLastCalledWith(expect.objectContaining({ count: 1 }));
    expect(screen.getByRole("link")).toHaveAttribute("href", "/work/downloads");
  });

  it("stays open with only collected links, counting just the active downloads", () => {
    api.collected = 2;
    renderWithProviders(<DownloadsWidget {...props} />);
    expect(onEmptyChange).toHaveBeenLastCalledWith(false);
    expect(onCountChange).toHaveBeenLastCalledWith(expect.objectContaining({ count: 0 }));
    expect(screen.getByTestId(Id.Active).textContent).toBe("0 aktivních");
    expect(screen.getByTestId(Id.Collected).textContent).toBe("2 odkazy ve sběrači");
  });

  it.each(["batches", "collector"] as const)(
    "shows the error state, not an empty widget, when the %s cannot be read",
    async (which) => {
      if (which === "batches") api.batchesError = true;
      else api.collectorError = true;
      renderWithProviders(<DownloadsWidget {...props} />);
      expect(onEmptyChange).toHaveBeenLastCalledWith(false);
      expect(screen.queryByTestId(Id.Active)).not.toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: "Zkusit znovu" }));
      expect(api.refetch).toHaveBeenCalled();
    },
  );
});
