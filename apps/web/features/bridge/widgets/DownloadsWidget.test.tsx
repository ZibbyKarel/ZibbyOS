import type { DownloadBatch } from "@zibby/contracts";
import { ProgressRingTestId } from "@zibby/design-system";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders, screen } from "../../../test/render";
import { batch, item } from "../../downloads/testing/fixtures";
import type { BridgeWidget } from "../grid/layout";
import { DownloadsWidget, DownloadsWidgetTestId as Id } from "./DownloadsWidget";
import type { BridgeWidgetProps } from "./registry";

const api = vi.hoisted(() => ({ batches: [] as unknown[], collected: 0 }));
vi.mock("../../downloads/queries", () => ({
  useDownloadBatchesQuery: () => ({ data: api.batches as DownloadBatch[], isPending: false }),
  useDownloadCollectorQuery: () => ({
    data: { entries: Array.from({ length: api.collected }, (_, i) => ({ id: `c${i}` })) },
  }),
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
    expect(screen.getByTestId(Id.Active).textContent).toBe("1 aktivních");
    expect(screen.getByTestId(Id.Collected).textContent).toBe("3 ve sběrači");
    expect(onEmptyChange).toHaveBeenLastCalledWith(false);
    expect(onCountChange).toHaveBeenLastCalledWith(expect.objectContaining({ count: 4 }));
    expect(screen.getByRole("link")).toHaveAttribute("href", "/work/downloads");
  });
});
