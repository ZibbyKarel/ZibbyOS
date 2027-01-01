import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders as render, screen, within } from "../../../test/render";
import { PROVIDERS, batch, item, magnetItem } from "../testing/fixtures";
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
const renderMagnet = (patch: Parameters<typeof item>[0]) => renderRow(magnetItem(patch));
const DONE = {
  state: "done",
  path: "/home/op/Downloads/film.mkv",
  finishedAt: "2026-12-01",
} as const;

beforeEach(() => {
  desktop.openPath = null;
  desktop.showInFolder = null;
});

const LOST = { at: "2026-12-01T10:00:00Z", reason: "network", bytesBefore: 5, logRef: "e1" };

describe("DownloadItemRow", () => {
  it("a finished row carries the done background", () => {
    const done = renderRow(DONE);
    expect(screen.getByTestId(`${Row.Root}-i1`).style.background).toContain("state-done");
    done.unmount();
    renderRow({ state: "downloading" });
    expect(screen.getByTestId(`${Row.Root}-i1`).style.background).toBe("");
  });

  it("offers resume on a row held by the stop", () => {
    renderRow({ state: "waiting", wait: { until: null, reason: "downloads-stopped" } });
    expect(screen.getByTestId(Row.Resume)).toBeInTheDocument();
  });

  it.each([
    ["nothing was lost", "boom", false],
    ["the queue gave up", "cut; the site cannot resume a broken download", true],
  ])("the cannot-resume note when %s", (_, message, shown) => {
    const i = item({
      providerId: "sdilej",
      state: "failed",
      error: { reason: "network", message },
    });
    const sdilej = { ...PROVIDERS[0]!, id: "sdilej", name: "Sdilej.cz", resumable: false };
    render(<DownloadItemRow batch={batch({ items: [i] })} item={i} providers={[sdilej]} />);
    const status = screen.getByTestId(Row.Detail);
    if (shown) expect(status).toHaveTextContent("Sdilej.cz neumí navázat");
    else expect(status).not.toHaveTextContent("neumí navázat");
  });

  it("a hoster's rounded size reads as approximate until the real one is known", () => {
    const { unmount } = renderRow({ state: "queued", size: null, approxSize: 120_000_000 });
    expect(screen.getByTestId(Row.Status)).toHaveTextContent(/asi 120\sMB/);
    unmount();
    renderRow({ state: "queued", size: null });
    expect(screen.getByTestId(Row.Status)).toHaveTextContent("velikost zatím neznámá");
    expect(screen.getByTestId(Row.Status)).not.toHaveTextContent("asi");
  });

  it("names the file; percent of size on the link line, speed and ETA on the last line", () => {
    renderRow({
      state: "downloading",
      size: 20_000_000_000,
      receivedBytes: 10_000_000_000,
      bytesPerSec: 1_000_000,
    });
    expect(screen.getByRole("link", { name: "film.mkv" })).toHaveAttribute(
      "href",
      "https://webshare.cz/#/file/abc/film",
    );
    const status = screen.getByTestId(Row.Status);
    expect(status).toHaveTextContent(/50\s%\sz\s20/);
    expect(status).not.toHaveTextContent(/10\sGB/);
    const speed = screen.getByTestId(Row.Speed);
    expect(speed).toHaveTextContent("/s");
    expect(speed).toHaveTextContent("zbývá");
    expect(screen.getByRole("progressbar")).toHaveAccessibleName("Průběh: film.mkv");
  });

  it("done: shows the name the file was saved under; before that the item's name", () => {
    const saved = { name: "Pack", path: "/Users/op/Downloads/Pack (1)" } as const;
    const { unmount } = renderRow({ ...DONE, ...saved });
    expect(screen.getByRole("link", { name: "Pack (1)" })).toBeInTheDocument();
    unmount();
    renderRow({ state: "downloading", ...saved, path: null });
    expect(screen.getByRole("link", { name: "Pack" })).toBeInTheDocument();
  });

  it("done: the path sits under the link; a queued row in a mixed list shows its batch folder", () => {
    const { unmount } = renderRow(DONE);
    expect(screen.getByTestId(Row.Path)).toHaveTextContent("/home/op/Downloads/film.mkv");
    expect(screen.queryByTestId(Row.Speed)).not.toBeInTheDocument();
    unmount();
    const i = item({ state: "queued" });
    const b = batch({ items: [i] });
    render(<DownloadItemRow showBatch batch={b} item={i} providers={PROVIDERS} />);
    expect(screen.getByTestId(Row.Path)).toHaveTextContent(b.destination);
  });

  it("a restarted item carries a badge linking to the log entry", () => {
    renderRow({
      restarts: [
        { at: "2026-12-01T10:00:00Z", reason: "x", bytesBefore: 5, logRef: "e1" },
        { at: "2026-12-01T11:00:00Z", reason: "x", bytesBefore: 9, logRef: "e2" },
      ],
    });
    const tag = screen.getByTestId(Row.Restarts);
    expect(tag).toHaveTextContent("Restartováno 2×");
    expect(within(tag).getByRole("link")).toHaveAttribute("href", "/activity/log?entry=e2");
  });

  it("an unlogged restart is a plain tag; no restarts, no tag", () => {
    const { unmount } = renderRow({
      restarts: [{ at: "2026-12-01T10:00:00Z", reason: "x", bytesBefore: 5, logRef: "unlogged" }],
    });
    expect(screen.getByTestId(Row.Restarts)).toHaveTextContent("Restartováno 1×");
    expect(within(screen.getByTestId(Row.Restarts)).queryByRole("link")).not.toBeInTheDocument();
    unmount();
    renderRow({});
    expect(screen.queryByTestId(Row.Restarts)).not.toBeInTheDocument();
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

  it("a resolving magnet says it looks for peers", () => {
    const { unmount } = renderMagnet({ state: "resolving" });
    expect(screen.getByTestId(Row.Detail)).toHaveTextContent("hledám, kdo soubor sdílí");
    unmount();
    renderRow({ state: "resolving" });
    expect(screen.queryByTestId(Row.Detail)).not.toBeInTheDocument();
  });

  it("shows peers beside the speed, also at zero speed", () => {
    const downloading = { state: "downloading", size: 2_000_000, receivedBytes: 1_000 } as const;
    const { unmount } = renderMagnet({ ...downloading, bytesPerSec: 1_000, peers: 3 });
    expect(screen.getByTestId(Row.Speed)).toHaveTextContent("/s · 3 zdroje · zbývá");
    unmount();
    renderMagnet({ ...downloading, bytesPerSec: 0, peers: 0 });
    const speed = screen.getByTestId(Row.Speed);
    expect(speed).toHaveTextContent("0 B/s · 0 zdrojů");
    expect(speed).not.toHaveTextContent("zbývá");
  });

  it("a finished folder shows its file count and offers only Show in folder", () => {
    desktop.openPath = vi.fn().mockResolvedValue("");
    desktop.showInFolder = vi.fn().mockResolvedValue("");
    renderMagnet({ ...DONE, fileCount: 3 });
    expect(screen.getByTestId(Row.Status)).toHaveTextContent("3 soubory");
    expect(screen.queryByTestId(Row.OpenFile)).not.toBeInTheDocument();
    expect(screen.getByTestId(Row.ShowInFolder)).toBeInTheDocument();
  });

  it("a finished single file can be opened", () => {
    desktop.openPath = vi.fn().mockResolvedValue("");
    renderMagnet({ ...DONE, fileCount: 1 });
    expect(screen.getByTestId(Row.OpenFile)).toBeInTheDocument();
    expect(screen.getByTestId(Row.Status)).not.toHaveTextContent("soubor");
  });

  it.each(["queued", "needs-operator"] as const)(
    "a %s magnet's name is plain text, never a magnet: link",
    (state) => {
      const { container } = renderMagnet({ state });
      expect(screen.getByText("Sintel")).toBeInTheDocument();
      expect(screen.queryByRole("link", { name: /Sintel/ })).not.toBeInTheDocument();
      expect(container.querySelector('[href^="magnet:"]')).toBeNull();
      expect(screen.queryByTestId(Row.OpenPage)).not.toBeInTheDocument();
    },
  );

  it("pausing a torrent asks nothing", async () => {
    renderMagnet({ state: "downloading", receivedBytes: 5_000 });
    await userEvent.click(screen.getByTestId(Row.Pause));
    expect(screen.queryByTestId(Row.PauseWarning)).not.toBeInTheDocument();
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

  it.each(["prehrajto", "hellspy"])("says that %s delivers a re-encoded video", (providerId) => {
    renderRow({ providerId });
    expect(screen.getByTestId(Row.Reencoded)).toHaveTextContent("překódované");
  });

  it("says nothing about re-encoding elsewhere", () => {
    renderRow({});
    expect(screen.queryByTestId(Row.Reencoded)).not.toBeInTheDocument();
  });

  const broken = { reason: "network", message: "reset" } as const;

  it.each([
    ["failed", null],
    ["waiting", { reason: "network", until: null }],
  ] as const)("says that Sdilej.cz cannot resume a broken download (%s)", (state, wait) => {
    const i = item({ providerId: "sdilej", state, wait, error: broken, restarts: [LOST] });
    const sdilej = { ...PROVIDERS[0]!, id: "sdilej", name: "Sdilej.cz", resumable: false };
    render(<DownloadItemRow batch={batch({ items: [i] })} item={i} providers={[sdilej]} />);
    expect(screen.getByTestId(Row.Detail)).toHaveTextContent("neumí navázat");
  });

  it("does not say it for a provider that can resume", () => {
    renderRow({ providerId: "fastshare", state: "failed", error: broken });
    expect(screen.getByTestId(Row.Detail)).not.toHaveTextContent("neumí navázat");
  });
});
