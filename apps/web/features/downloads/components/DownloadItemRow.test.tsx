import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders as render, screen } from "../../../test/render";
import { PROVIDERS, batch, item } from "../testing/fixtures";
import { DownloadItemRow, DownloadItemRowTestId as Row } from "./DownloadItemRow";

const desktop = vi.hoisted(() => ({
  openPath: null as null | ((p: string) => Promise<string>),
  showInFolder: null as null | ((p: string) => Promise<string>),
}));
vi.mock("../../web/desktopWeb", () => ({
  getDesktopOpenPath: () => desktop.openPath,
  getDesktopShowInFolder: () => desktop.showInFolder,
}));
vi.mock("../queries", () => ({ useDownloadAccountsQuery: () => ({ data: [] }) }));
const mutation = vi.hoisted(() => () => ({ mutate: vi.fn(), isPending: false, error: null }));
vi.mock("../mutations", () => ({
  usePauseDownloadMutation: mutation,
  useResumeDownloadMutation: mutation,
  useCancelDownloadMutation: mutation,
  useRetryDownloadMutation: mutation,
}));

const renderRow = (patch: Parameters<typeof item>[0]) => {
  const i = item(patch);
  return render(<DownloadItemRow batch={batch({ items: [i] })} item={i} providers={PROVIDERS} />);
};

beforeEach(() => {
  desktop.openPath = null;
  desktop.showInFolder = null;
});

describe("DownloadItemRow", () => {
  it("shows no name, but size, speed and ETA", () => {
    renderRow({
      state: "downloading",
      size: 10_000_000,
      receivedBytes: 5_000_000,
      bytesPerSec: 1_000_000,
    });
    expect(screen.queryByText("film.mkv")).not.toBeInTheDocument();
    const meta = screen.getByTestId(Row.Status);
    expect(meta).toHaveTextContent("5 MB z 10 MB");
    expect(meta).toHaveTextContent("1 MB/s");
    expect(meta).toHaveTextContent("zbývá 5 s");
    expect(screen.getByRole("progressbar")).toHaveAccessibleName(/webshare\.cz #1/);
  });

  it("opens a finished file, and shows it in its folder, on the desktop", async () => {
    desktop.openPath = vi.fn().mockResolvedValue("");
    desktop.showInFolder = vi.fn().mockResolvedValue("");
    renderRow({ state: "done", path: "/home/op/Downloads/film.mkv", finishedAt: "2026-12-01" });
    await userEvent.click(screen.getByTestId(Row.OpenFile));
    expect(desktop.openPath).toHaveBeenCalledWith("/home/op/Downloads/film.mkv");
    await userEvent.click(screen.getByRole("button", { name: "Další akce" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Otevřít složku" }));
    expect(desktop.showInFolder).toHaveBeenCalledWith("/home/op/Downloads/film.mkv");
    expect(screen.queryByTestId(Row.OpenProblem)).not.toBeInTheDocument();
  });

  it("says why the file or its folder could not be opened", async () => {
    desktop.openPath = vi.fn().mockResolvedValue("executable file");
    desktop.showInFolder = vi.fn().mockResolvedValue("file not found");
    renderRow({ state: "done", path: "/home/op/Downloads/film.mkv", finishedAt: "2026-12-01" });
    await userEvent.click(screen.getByTestId(Row.OpenFile));
    expect(await screen.findByTestId(Row.OpenProblem)).toHaveTextContent("executable file");
    await userEvent.click(screen.getByRole("button", { name: "Další akce" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Otevřít složku" }));
    expect(await screen.findByTestId(Row.OpenProblem)).toHaveTextContent("file not found");
  });

  it("hides the open actions without the desktop bridge", () => {
    renderRow({ state: "done", path: "/home/op/Downloads/film.mkv", finishedAt: "2026-12-01" });
    expect(screen.queryByTestId(Row.OpenFile)).not.toBeInTheDocument();
  });
});
