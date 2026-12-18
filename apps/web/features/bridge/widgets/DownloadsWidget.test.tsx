import type { DownloadBatch } from "@zibby/contracts";
import { ProgressRingTestId } from "@zibby/design-system";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders, screen } from "../../../test/render";
import { batch, item } from "../../downloads/testing/fixtures";
import type { BridgeWidget } from "../grid/layout";
import { DownloadsWidget, DownloadsWidgetTestId as Id } from "./DownloadsWidget";
import type { BridgeWidgetProps } from "./registry";

const api = vi.hoisted(() => ({
  batches: [] as unknown[],
  collected: 0,
  batchesError: false,
  collectorError: false,
  stopped: false,
  refetch: vi.fn(),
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
