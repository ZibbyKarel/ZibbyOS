import userEvent from "@testing-library/user-event";
import { MAX_TORRENT_FILE_BYTES } from "@zibby/contracts";
import { CheckboxTestId, DropZoneTestId } from "@zibby/design-system";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders as render, screen, waitFor } from "../../../test/render";
import { UploadTorrentDialogTestId as Id, UploadTorrentDialog } from "./UploadTorrentDialog";

const api = vi.hoisted(() => ({
  inspect: vi.fn(),
  upload: vi.fn(),
  inspectError: null as unknown,
  uploadError: null as unknown,
}));

vi.mock("../mutations", () => ({
  useInspectTorrentMutation: () => ({ mutate: api.inspect, error: api.inspectError }),
  useUploadTorrentMutation: () => ({ mutate: api.upload, error: api.uploadError }),
}));

const INSPECTION = {
  name: "Pack",
  size: 13,
  files: [
    { index: 0, path: "a.bin", length: 10 },
    { index: 1, path: "b.bin", length: 3 },
  ],
};
const torrent = (size = 3) =>
  new File([size === 3 ? "abc" : new Uint8Array(size)], "x.torrent", {
    type: "application/x-bittorrent",
  });
const checkbox = (index: number) => screen.getByTestId(`${Id.File}-${index}`);

const open = async (file = torrent()) => {
  render(<UploadTorrentDialog open onClose={vi.fn()} />);
  await userEvent.upload(screen.getByTestId(DropZoneTestId.Input), file);
};

beforeEach(() => {
  api.inspectError = null;
  api.uploadError = null;
  api.upload.mockReset();
  api.inspect.mockReset();
  api.inspect.mockImplementation((_vars, opts) =>
    opts.onSuccess({ status: 200, body: INSPECTION }),
  );
});

describe("UploadTorrentDialog", () => {
  it("lists the files of a dropped torrent, all checked", async () => {
    await open();
    await waitFor(() => expect(api.inspect).toHaveBeenCalled());
    expect(api.inspect.mock.calls[0]?.[0]).toEqual({ body: { torrent: btoa("abc") } });
    for (const index of [0, 1]) expect(checkbox(index)).toHaveAttribute("aria-checked", "true");
    expect(screen.getByTestId(Id.Size)).toHaveTextContent("Vybrány 2 soubory, 13 B");
    expect(screen.getAllByTestId(CheckboxTestId.Box)).toHaveLength(2);
  });

  it("sends the selection only when something is unchecked", async () => {
    await open();
    await waitFor(() => expect(api.inspect).toHaveBeenCalled());
    await userEvent.click(screen.getByTestId(Id.Submit));
    expect(api.upload.mock.calls[0]?.[0]).toEqual({ body: { torrent: btoa("abc") } });

    await userEvent.click(checkbox(0));
    await userEvent.click(screen.getByTestId(Id.Submit));
    expect(api.upload.mock.calls[1]?.[0]).toEqual({
      body: { torrent: btoa("abc"), selectedFiles: [1] },
    });
  });

  it("refuses an empty selection", async () => {
    await open();
    await waitFor(() => expect(api.inspect).toHaveBeenCalled());
    await userEvent.click(checkbox(0));
    await userEvent.click(checkbox(1));
    expect(screen.getByTestId(Id.Submit)).toBeDisabled();
    expect(screen.getByTestId(Id.Problem)).toHaveTextContent("Vyber aspoň jeden soubor.");
  });

  it("refuses a file over the limit without a request", async () => {
    await open(torrent(MAX_TORRENT_FILE_BYTES + 1));
    expect(await screen.findByTestId(Id.Problem)).toHaveTextContent("větší než");
    expect(api.inspect).not.toHaveBeenCalled();
  });

  it.each([
    [
      "inspectError",
      { status: 422, body: { message: "private" } },
      "Torrent nejde stáhnout: private",
    ],
    ["uploadError", { status: 409, body: { message: "queued" } }, "Tenhle torrent už se stahuje."],
  ] as const)("shows why the API refused (%s)", (key, error, text) => {
    api[key] = error;
    render(<UploadTorrentDialog open onClose={vi.fn()} />);
    expect(screen.getByTestId(Id.Problem)).toHaveTextContent(text);
  });
});
