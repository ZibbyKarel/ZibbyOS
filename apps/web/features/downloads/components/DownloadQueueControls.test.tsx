import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders as render, screen } from "../../../test/render";
import { PROVIDERS, batch, item } from "../testing/fixtures";
import { DownloadQueueControls, DownloadQueueControlsTestId as Id } from "./DownloadQueueControls";

const api = vi.hoisted(() => ({
  batches: [] as unknown[],
  stopped: false,
  setControl: vi.fn(),
}));
vi.mock("../queries", () => ({
  useDownloadBatchesQuery: () => ({ data: api.batches }),
  useDownloadProvidersQuery: () => ({ data: PROVIDERS }),
  useDownloadControlQuery: () => ({ data: { stopped: api.stopped } }),
}));
vi.mock("../mutations", () => ({
  useSetDownloadControlMutation: () => ({
    mutate: api.setControl,
    isPending: false,
    error: null,
  }),
}));

beforeEach(() => {
  api.batches = [];
  api.stopped = false;
  api.setControl.mockReset();
});

describe("DownloadQueueControls", () => {
  it("stops a running queue; start is disabled then", async () => {
    render(<DownloadQueueControls />);
    expect(screen.getByTestId(Id.Start)).toBeDisabled();
    await userEvent.click(screen.getByTestId(Id.Stop));
    expect(api.setControl).toHaveBeenCalledWith({ body: { stopped: true } });
  });

  it("asks before a stop that loses progress", async () => {
    api.batches = [batch({ items: [item({ state: "downloading", receivedBytes: 10 })] })];
    render(<DownloadQueueControls />);
    await userEvent.click(screen.getByTestId(Id.Stop));
    expect(api.setControl).not.toHaveBeenCalled();
    await userEvent.click(screen.getByTestId(Id.StopConfirm));
    expect(api.setControl).toHaveBeenCalledWith({ body: { stopped: true } });
  });

  it("names its icon-only buttons when compact", () => {
    render(<DownloadQueueControls compact />);
    expect(screen.getByTestId(Id.Start)).toHaveAccessibleName("Spustit stahování");
    expect(screen.getByTestId(Id.Stop)).toHaveAccessibleName("Zastavit vše");
    expect(screen.getByTestId(Id.Start)).toHaveTextContent("");
  });
});
