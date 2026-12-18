import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders as render, screen, within } from "../../../test/render";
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
const DONE = {
  state: "done",
  path: "/home/op/Downloads/film.mkv",
  finishedAt: "2026-12-01",
} as const;

beforeEach(() => {
  desktop.openPath = null;
  desktop.showInFolder = null;
});

describe("DownloadItemRow", () => {
  it("names the file, with size, speed and ETA on the second line", () => {
    renderRow({
      state: "downloading",
      size: 10_000_000,
      receivedBytes: 5_000_000,
      bytesPerSec: 1_000_000,
    });
    expect(screen.getByRole("link", { name: "film.mkv" })).toHaveAttribute(
      "href",
      "https://webshare.cz/#/file/abc/film",
    );
    const meta = screen.getByTestId(Row.Status);
    expect(meta).toHaveTextContent("5 MB z 10 MB");
    expect(meta).toHaveTextContent("1 MB/s");
    expect(meta).toHaveTextContent("zbývá 5 s");
    expect(screen.getByRole("progressbar")).toHaveAccessibleName("Průběh: film.mkv");
  });

  it("shows no queue-position label", () => {
    renderRow({ state: "queued" });
    expect(screen.queryByText(/\d+\. ve frontě/)).not.toBeInTheDocument();
    expect(screen.getByTestId(Row.Status)).toHaveTextContent("Ve frontě");
  });

  it.each([
    ["queued", [Row.Pause, Row.Cancel]],
    ["downloading", [Row.Pause, Row.Cancel]],
    ["paused", [Row.Resume, Row.Cancel]],
    ["needs-operator", [Row.Retry, Row.Cancel, Row.OpenPage]],
    ["failed", [Row.Retry]],
    ["cancelled", [Row.Retry]],
  ] as const)("one line of icon controls: %s offers %j", (state, controls) => {
    renderRow({ state });
    const all = [Row.Pause, Row.Resume, Row.Retry, Row.Cancel, Row.OpenPage, Row.ShowInFolder];
    for (const id of all) {
      expect(screen.queryByTestId(id) !== null, id).toBe(
        (controls as readonly string[]).includes(id),
      );
    }
    for (const id of controls) {
      expect(screen.getByTestId(id)).toHaveAccessibleName(/: film\.mkv$/);
    }
  });

  it("skip is labelled as skipping the file", () => {
    renderRow({ state: "queued" });
    expect(screen.getByTestId(Row.Cancel)).toHaveAccessibleName("Přeskočit: film.mkv");
  });

  it("a failed row says 'Chyba' and links to its activity entry", () => {
    renderRow({ state: "failed", error: { reason: "no-space", message: "x" } });
    const label = screen.getByTestId(Row.ErrorLabel);
    expect(label).toHaveTextContent("Chyba");
    expect(within(label).getByRole("link")).toHaveAttribute(
      "href",
      "/activity/log?runRef=b1&itemId=i1",
    );
  });

  it("a file gone from the server says 'Nedostupný'", () => {
    renderRow({ state: "failed", error: { reason: "not-found", message: "x" } });
    expect(screen.getByTestId(Row.ErrorLabel)).toHaveTextContent("Nedostupný");
  });

  it("a cancelled row has no error label", () => {
    renderRow({ state: "cancelled", error: { reason: "not-found", message: "x" } });
    expect(screen.queryByTestId(Row.ErrorLabel)).not.toBeInTheDocument();
  });

  it("done: clicking the name opens the file; the folder icon shows it in its folder", async () => {
    desktop.openPath = vi.fn().mockResolvedValue("");
    desktop.showInFolder = vi.fn().mockResolvedValue("");
    renderRow(DONE);
    await userEvent.click(screen.getByTestId(Row.OpenFile));
    expect(desktop.openPath).toHaveBeenCalledWith("/home/op/Downloads/film.mkv");
    await userEvent.click(screen.getByTestId(Row.ShowInFolder));
    expect(desktop.showInFolder).toHaveBeenCalledWith("/home/op/Downloads/film.mkv");
    expect(screen.queryByTestId(Row.OpenProblem)).not.toBeInTheDocument();
  });

  it("says why the file or its folder could not be opened", async () => {
    desktop.openPath = vi.fn().mockResolvedValue("executable file");
    desktop.showInFolder = vi.fn().mockResolvedValue("file not found");
    renderRow(DONE);
    await userEvent.click(screen.getByTestId(Row.OpenFile));
    expect(await screen.findByTestId(Row.OpenProblem)).toHaveTextContent("executable file");
    await userEvent.click(screen.getByTestId(Row.ShowInFolder));
    expect(await screen.findByTestId(Row.OpenProblem)).toHaveTextContent("file not found");
  });

  it("hides the open actions without the desktop bridge", () => {
    renderRow(DONE);
    expect(screen.queryByTestId(Row.OpenFile)).not.toBeInTheDocument();
    expect(screen.queryByTestId(Row.ShowInFolder)).not.toBeInTheDocument();
  });

  it("offers a checkbox only when the list can select", async () => {
    const onPick = vi.fn();
    const i = item();
    const { rerender } = render(
      <DownloadItemRow batch={batch({ items: [i] })} item={i} providers={PROVIDERS} />,
    );
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    rerender(
      <DownloadItemRow
        batch={batch({ items: [i] })}
        item={i}
        onPick={onPick}
        picked={false}
        providers={PROVIDERS}
      />,
    );
    await userEvent.click(screen.getByRole("checkbox", { name: "film.mkv" }));
    expect(onPick).toHaveBeenCalledWith(true);
  });
});
