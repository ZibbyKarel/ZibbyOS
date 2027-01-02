import userEvent from "@testing-library/user-event";
import type { DownloadBatch } from "@zibby/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders as render, screen, within } from "../../../test/render";
import { DownloadItemRowTestId as Row } from "../components/DownloadItemRow";
import { AddLinksDialogTestId as Links } from "../components/AddLinksDialog";
import { UploadTorrentDialogTestId as Upload } from "../components/UploadTorrentDialog";
import { ChangeDestinationDialogTestId as Dest } from "../components/ChangeDestinationDialog";
import { RemoveDownloadsDialogTestId as Remove } from "../components/RemoveDownloadsDialog";
import { PROVIDERS, batch, item, proposal } from "../testing/fixtures";
import { DownloadsScreen, DownloadsScreenTestId as Page } from "./DownloadsScreen";

const api = vi.hoisted(() => ({
  batches: [] as unknown[],
  addLinks: vi.fn(),
  addResult: { added: 2, duplicate: 0, unsupported: 0, full: 0 },
  error: null as unknown,
  collected: [] as unknown[],
  stopped: false as boolean | undefined,
  setControl: vi.fn(),
  controlPending: false,
}));
const nav = vi.hoisted(() => ({ query: "", replace: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: nav.replace }),
  usePathname: () => "/work/downloads",
  useSearchParams: () => new URLSearchParams(nav.query),
}));
const { mutation, item$ } = vi.hoisted(() => {
  const item$ = {
    pause: vi.fn(),
    resume: vi.fn(),
    cancel: vi.fn(),
    retry: vi.fn(),
    move: vi.fn(),
    clearDone: vi.fn(),
    remove: vi.fn(),
  };
  return {
    item$,
    mutation: (spy?: (vars: unknown) => unknown) => () => ({
      mutate: () => undefined,
      mutateAsync: async (vars: unknown) => spy?.(vars),
      isPending: false,
      error: null,
    }),
  };
});

vi.mock("../queries", () => ({
  useDownloadBatchesQuery: () => ({
    data: api.batches as DownloadBatch[],
    isPending: false,
    isError: false,
    refetch: vi.fn(),
  }),
  useDownloadAccountsQuery: () => ({ data: [] }),
  useDownloadCollectorQuery: () => ({
    data: { entries: api.collected, packages: [], max: 500 },
    isError: false,
    error: null,
  }),
  useDownloadProvidersQuery: () => ({ data: PROVIDERS }),
  useDownloadControlQuery: () => ({
    data: api.stopped === undefined ? undefined : { stopped: api.stopped },
  }),
}));
vi.mock("../mutations", () => ({
  usePauseDownloadMutation: mutation(item$.pause),
  useResumeDownloadMutation: mutation(item$.resume),
  useCancelDownloadMutation: mutation(item$.cancel),
  useRetryDownloadMutation: mutation(item$.retry),
  useSetItemDestinationMutation: mutation(item$.move),
  useClearDoneDownloadsMutation: mutation(item$.clearDone),
  useRemoveDownloadsMutation: mutation(item$.remove),
  useInspectTorrentMutation: mutation(),
  useUploadTorrentMutation: mutation(),
  useCollectorToBatchMutation: mutation(),
  useRemoveCollectorEntriesMutation: mutation(),
  useClearCollectorMutation: mutation(),
  useReorderCollectorMutation: mutation(),
  useCreateCollectorPackageMutation: mutation(),
  usePatchCollectorPackageMutation: mutation(),
  useMoveCollectorEntriesMutation: mutation(),
  useSetCollectorDestinationMutation: mutation(),
  useSetDownloadControlMutation: () => ({
    mutate: api.setControl,
    isPending: api.controlPending,
    error: null,
  }),
  useAddCollectorLinksMutation: () => ({
    mutate: (vars: unknown, opts?: { onSuccess?: (res: unknown) => void }) => {
      api.addLinks(vars);
      opts?.onSuccess?.({ status: 200, body: api.addResult });
    },
    reset: vi.fn(),
    isPending: false,
    isError: api.error !== null,
    error: api.error,
  }),
}));

vi.mock("../../system", () => ({
  useSystemConfigQuery: () => ({ data: { downloadClipboardWatch: false } }),
}));

beforeEach(() => {
  nav.query = "";
  api.collected = [];
  api.batches = [];
  api.error = null;
  api.addLinks.mockReset();
  api.addResult = { added: 2, duplicate: 0, unsupported: 0, full: 0 };
  nav.replace.mockReset();
  api.stopped = false;
  api.setControl.mockReset();
  api.controlPending = false;
  for (const fn of Object.values(item$)) fn.mockReset();
});

describe("DownloadsScreen", () => {
  it("opens the .torrent upload", async () => {
    render(<DownloadsScreen />);
    expect(screen.queryByTestId(Upload.Submit)).not.toBeInTheDocument();
    await userEvent.click(screen.getByTestId(Page.Upload));
    expect(screen.getByTestId(Upload.Submit)).toBeDisabled();
  });

  it("shows the two empty states", () => {
    render(<DownloadsScreen />);
    expect(screen.getByTestId(Page.Active)).toHaveTextContent("Nic se nestahuje");
    expect(screen.getByTestId(Page.History)).toHaveTextContent("Zatím tu nic není");
  });

  it("has a progress and a collector tab, collector selected by ?tab=collector", () => {
    const { unmount } = render(<DownloadsScreen />);
    expect(screen.getByTestId("tabs-tab-progress")).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("tabs-tab-collector")).toHaveTextContent("Sběrač odkazů");
    expect(screen.queryByTestId("download-collector")).not.toBeInTheDocument();
    unmount();
    nav.query = "tab=collector";
    api.collected = [
      {
        id: "lk1",
        url: "https://webshare.cz/file/abc/x",
        providerId: "webshare",
        capturedAt: "2026-12-01T10:00:00.000Z",
        source: "clipboard",
      },
    ];
    render(<DownloadsScreen />);
    expect(screen.getByTestId("tabs-tab-collector")).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("download-collector-entry-lk1")).toHaveTextContent("webshare.cz");
    expect(screen.queryByTestId(Page.Active)).not.toBeInTheDocument();
  });

  it("start is enabled only when stopped, stop only while running", async () => {
    const { unmount } = render(<DownloadsScreen />);
    expect(screen.getByTestId(Page.Start)).toHaveTextContent("Spustit stahování");
    expect(screen.getByTestId(Page.Start)).toBeDisabled();
    expect(screen.getByTestId(Page.Stop)).toHaveTextContent("Zastavit vše");
    await userEvent.click(screen.getByTestId(Page.Stop));
    expect(api.setControl).toHaveBeenCalledWith({ body: { stopped: true } });
    unmount();
    api.stopped = true;
    render(<DownloadsScreen />);
    expect(screen.getByTestId(Page.Stop)).toBeDisabled();
    await userEvent.click(screen.getByTestId(Page.Start));
    expect(api.setControl).toHaveBeenLastCalledWith({ body: { stopped: false } });
  });

  it("asks before a stop that loses progress", async () => {
    api.batches = [
      batch({ items: [item({ state: "downloading", receivedBytes: 10, providerId: "webshare" })] }),
    ];
    render(<DownloadsScreen />);
    await userEvent.click(screen.getByTestId(Page.Stop));
    expect(api.setControl).not.toHaveBeenCalled();
    await userEvent.click(screen.getByTestId(Page.StopConfirm));
    expect(api.setControl).toHaveBeenCalledWith({ body: { stopped: true } });
  });

  it("offers no stop and no start before the control state is known", () => {
    api.stopped = undefined;
    render(<DownloadsScreen />);
    expect(screen.getByTestId(Page.Stop)).toBeDisabled();
    expect(screen.getByTestId(Page.Start)).toBeDisabled();
  });

  it("back keeps the queue running", async () => {
    api.batches = [
      batch({ items: [item({ state: "downloading", receivedBytes: 10, providerId: "webshare" })] }),
    ];
    render(<DownloadsScreen />);
    await userEvent.click(screen.getByTestId(Page.Stop));
    await userEvent.click(screen.getByTestId(Page.StopBack));
    expect(api.setControl).not.toHaveBeenCalled();
    expect(screen.queryByTestId(Page.StopConfirm)).not.toBeInTheDocument();
    expect(screen.getByTestId(Page.Stop)).toHaveTextContent("Zastavit vše");
  });

  it("disables the confirm while a control change is pending", async () => {
    api.batches = [
      batch({ items: [item({ state: "downloading", receivedBytes: 10, providerId: "webshare" })] }),
    ];
    const { rerender } = render(<DownloadsScreen />);
    await userEvent.click(screen.getByTestId(Page.Stop));
    api.controlPending = true;
    rerender(<DownloadsScreen />);
    expect(screen.getByTestId(Page.StopConfirm)).toBeDisabled();
  });

  it("shows the overall ring and file count", () => {
    api.batches = [
      batch({
        items: [
          item({ id: "a", state: "downloading", size: 100, receivedBytes: 25 }),
          item({ id: "b", state: "done", size: 100, receivedBytes: 100 }),
        ],
      }),
    ];
    render(<DownloadsScreen />);
    expect(screen.getByRole("progressbar", { name: "Celkem staženo" })).toHaveAttribute(
      "aria-valuenow",
      "62.5",
    );
    expect(screen.getByTestId(Page.Overall)).toHaveTextContent("1 z 2 souborů");
  });

  it("names the providers' own limits", () => {
    render(<DownloadsScreen />);
    expect(screen.getByTestId(Page.Active)).toHaveTextContent(
      "Webshare.cz nejvýš 2, FastShare.cz nejvýš 1",
    );
  });

  it("shows no approval section; a proposal stays out of the queue and the history", () => {
    api.batches = [
      proposal({ id: "p1" }),
      batch({
        items: [
          item({ id: "q" }),
          item({ id: "r", state: "downloading" }),
          item({ id: "old", state: "done" }),
        ],
      }),
    ];
    render(<DownloadsScreen />);
    expect(screen.queryByText("Čeká na schválení")).not.toBeInTheDocument();
    expect(screen.queryByTestId("download-proposal")).not.toBeInTheDocument();
    const rows = within(screen.getByTestId(Page.Active)).getAllByTestId(/^download-item-(q|r)$/);
    expect(rows.map((r) => r.dataset.testid)).toEqual([`${Row.Root}-r`, `${Row.Root}-q`]);
    expect(
      within(screen.getByTestId(Page.History)).getByTestId(`${Row.Root}-old`),
    ).toBeInTheDocument();
  });

  it("Přidat odkazy opens a dialog; submitting collects the links and switches to the collector", async () => {
    render(<DownloadsScreen />);
    expect(screen.queryByTestId(Links.Links)).not.toBeInTheDocument();
    await userEvent.click(screen.getByTestId(Page.Add));
    expect(screen.getByTestId(Links.Submit)).toBeDisabled();
    expect(screen.queryByTestId(`${Links.Links}-destination`)).not.toBeInTheDocument();
    await userEvent.type(
      screen.getByTestId(Links.Links),
      "https://webshare.cz/a{enter}https://webshare.cz/b",
    );
    await userEvent.click(screen.getByTestId(Links.Submit));
    expect(api.addLinks).toHaveBeenCalledWith({
      body: { urls: ["https://webshare.cz/a", "https://webshare.cz/b"] },
    });
    expect(nav.replace).toHaveBeenCalledWith("/work/downloads?tab=collector", { scroll: false });
    expect(screen.queryByTestId(Links.Links)).not.toBeInTheDocument();
  });

  it("stays open and explains when nothing was added", async () => {
    api.addResult = { added: 0, duplicate: 1, unsupported: 1, full: 0 };
    render(<DownloadsScreen />);
    await userEvent.click(screen.getByTestId(Page.Add));
    await userEvent.type(screen.getByTestId(Links.Links), "https://example.com/a");
    await userEvent.click(screen.getByTestId(Links.Submit));
    expect(nav.replace).not.toHaveBeenCalled();
    expect(screen.getByTestId(Links.Problem)).toHaveTextContent("Nic nepřibylo");
  });

  it("says the collector is full when that is why nothing was added", async () => {
    api.addResult = { added: 0, duplicate: 0, unsupported: 0, full: 1 };
    render(<DownloadsScreen />);
    await userEvent.click(screen.getByTestId(Page.Add));
    await userEvent.type(screen.getByTestId(Links.Links), "https://webshare.cz/a");
    await userEvent.click(screen.getByTestId(Links.Submit));
    expect(screen.getByTestId(Links.Problem)).toHaveTextContent("Sběrač je plný");
  });

  it("refuses text that is not a link", async () => {
    render(<DownloadsScreen />);
    await userEvent.click(screen.getByTestId(Page.Add));
    await userEvent.type(screen.getByTestId(Links.Links), "nonsense");
    expect(screen.getByTestId(Links.Problem)).toBeInTheDocument();
    expect(screen.getByTestId(Links.Submit)).toBeDisabled();
  });

  const pickRow = (id: string) =>
    userEvent.click(within(screen.getByTestId(`${Row.Root}-${id}`)).getByRole("checkbox"));
  const vars = (itemId: string) => ({ params: { id: "b1", itemId }, body: {} });

  it("queue toolbar pauses only the selected pausable items", async () => {
    api.batches = [
      batch({
        items: [
          item({ id: "q1" }),
          item({ id: "p", state: "paused" }),
          item({ id: "q2", acceptedAt: "2026-12-01T10:01:00.000Z" }),
        ],
      }),
    ];
    render(<DownloadsScreen />);
    expect(screen.getByTestId(Page.QueuePause)).toBeDisabled();
    await pickRow("q1");
    await pickRow("p");
    await userEvent.click(screen.getByTestId(Page.QueuePause));
    expect(item$.pause.mock.calls).toEqual([[vars("q1")]]);
    // The selection is cleared afterwards.
    expect(screen.getByTestId(Page.QueuePause)).toBeDisabled();
  });

  it("queue toolbar resumes the paused and skips every selected one", async () => {
    api.batches = [batch({ items: [item({ id: "q1" }), item({ id: "p", state: "paused" })] })];
    render(<DownloadsScreen />);
    await userEvent.click(within(screen.getByTestId(Page.QueueSelectAll)).getByRole("checkbox"));
    await userEvent.click(screen.getByTestId(Page.QueueResume));
    expect(item$.resume.mock.calls).toEqual([[vars("p")]]);
    await userEvent.click(within(screen.getByTestId(Page.QueueSelectAll)).getByRole("checkbox"));
    await userEvent.click(screen.getByTestId(Page.QueueSkip));
    expect(item$.cancel.mock.calls).toEqual([[vars("q1")], [vars("p")]]);
  });

  it("queue toolbar resumes a row held by the global stop", async () => {
    api.batches = [
      batch({
        items: [
          item({ id: "h", state: "waiting", wait: { until: null, reason: "downloads-stopped" } }),
        ],
      }),
    ];
    render(<DownloadsScreen />);
    await pickRow("h");
    await userEvent.click(screen.getByTestId(Page.QueueResume));
    expect(item$.resume.mock.calls).toEqual([[vars("h")]]);
  });

  it("a bulk pause that loses progress asks once", async () => {
    api.batches = [
      batch({
        items: [item({ id: "d", state: "downloading", receivedBytes: 10 }), item({ id: "q" })],
      }),
    ];
    render(<DownloadsScreen />);
    await userEvent.click(within(screen.getByTestId(Page.QueueSelectAll)).getByRole("checkbox"));
    await userEvent.click(screen.getByTestId(Page.QueuePause));
    expect(item$.pause).not.toHaveBeenCalled();
    expect(screen.getByTestId(Page.BulkWarning)).toHaveTextContent("od začátku");
    await userEvent.click(screen.getByTestId(Page.BulkConfirm));
    expect(item$.pause).toHaveBeenCalledTimes(2);
  });

  it("history toolbar retries the selected failed items", async () => {
    api.batches = [
      batch({
        items: [
          item({ id: "f", state: "failed", finishedAt: "2026-12-01T11:00:00.000Z" }),
          item({ id: "c", state: "cancelled", finishedAt: "2026-12-01T11:01:00.000Z" }),
          item({ id: "d", state: "done", finishedAt: "2026-12-01T11:02:00.000Z" }),
        ],
      }),
    ];
    render(<DownloadsScreen />);
    await userEvent.click(within(screen.getByTestId(Page.HistorySelectAll)).getByRole("checkbox"));
    await userEvent.click(screen.getByTestId(Page.HistoryRetry));
    expect(item$.retry.mock.calls).toEqual([[vars("c")], [vars("f")]]);
  });

  const saveFolder = async (folder: string) => {
    await userEvent.type(screen.getByTestId(Dest.Field), folder);
    await userEvent.click(screen.getByTestId(Dest.Save));
  };
  const moved = (itemId: string) => ({
    params: { id: "b1", itemId },
    body: { destination: "/Users/x/Movies" },
  });

  it("changes the folder of the picked items", async () => {
    api.batches = [
      batch({
        items: [
          item({ id: "q1" }),
          item({ id: "q2", acceptedAt: "2026-12-01T10:01:00.000Z" }),
          item({ id: "d", state: "done", finishedAt: "2026-12-01T11:00:00.000Z" }),
          item({ id: "x", state: "failed", acceptedAt: null }),
        ],
      }),
    ];
    render(<DownloadsScreen />);
    expect(screen.getByTestId(Page.QueueDestination)).toBeDisabled();
    await pickRow("q1");
    await pickRow("q2");
    await userEvent.click(screen.getByTestId(Page.QueueDestination));
    await saveFolder("/Users/x/Movies");
    expect(item$.move.mock.calls).toEqual([[moved("q1")], [moved("q2")]]);
    expect(screen.queryByTestId(Dest.Field)).not.toBeInTheDocument();
    expect(screen.getByTestId(Page.QueueDestination)).toBeDisabled();

    item$.move.mockClear();
    await pickRow("d");
    await pickRow("x");
    await userEvent.click(screen.getByTestId(Page.HistoryDestination));
    await saveFolder("/Users/x/Movies");
    expect(item$.move.mock.calls).toEqual([[moved("d")]]);
  });

  it("reports the items whose folder could not change and still changes the rest", async () => {
    api.batches = [batch({ items: [item({ id: "q1" }), item({ id: "q2" })] })];
    item$.move.mockImplementationOnce(() => {
      throw { status: 409, body: { message: "A started torrent cannot change its folder" } };
    });
    render(<DownloadsScreen />);
    await userEvent.click(within(screen.getByTestId(Page.QueueSelectAll)).getByRole("checkbox"));
    await userEvent.click(screen.getByTestId(Page.QueueDestination));
    await saveFolder("/Users/x/Movies");
    expect(item$.move).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId(Page.BulkProblem)).toHaveTextContent(
      "Složku se nepodařilo změnit u 1 z 2 souborů.",
    );

    item$.move.mockImplementation(() => {
      throw { status: 422, body: { message: "Folder not allowed: ZibbyOS data path" } };
    });
    await userEvent.click(screen.getByTestId(Page.QueueDestination));
    await saveFolder("/Users/x/Movies");
    expect(screen.getByTestId(Page.BulkProblem)).toHaveTextContent("Do této složky nelze ukládat");
  });

  it("history has no pause or skip; the queue has no retry", () => {
    api.batches = [batch({ items: [item({ id: "q" }), item({ id: "f", state: "failed" })] })];
    render(<DownloadsScreen />);
    const queue = within(screen.getByTestId(Page.Active));
    const history = within(screen.getByTestId(Page.History));
    expect(queue.getByTestId(Page.QueuePause)).toBeInTheDocument();
    expect(queue.queryByTestId(Page.HistoryRetry)).not.toBeInTheDocument();
    expect(history.getByTestId(Page.HistoryRetry)).toBeInTheDocument();
    expect(history.queryByTestId(Page.QueuePause)).not.toBeInTheDocument();
    expect(history.queryByTestId(Page.QueueSkip)).not.toBeInTheDocument();
  });

  it("says when another instance manages downloads", async () => {
    api.error = { status: 409, body: { message: "not primary" } };
    render(<DownloadsScreen />);
    await userEvent.click(screen.getByTestId(Page.Add));
    expect(screen.getByTestId(Links.Problem)).toHaveTextContent("hlavní instance");
  });
});

describe("DownloadsScreen history cleanup", () => {
  const finished = () => [
    batch({ items: [item({ id: "1", state: "done" }), item({ id: "2", state: "failed" })] }),
  ];

  it("clears the finished downloads from the heading row", async () => {
    api.batches = finished();
    render(<DownloadsScreen />);
    await userEvent.click(screen.getByTestId(Page.ClearDone));
    expect(item$.clearDone).toHaveBeenCalledWith({ body: {} });
  });

  it("offers nothing to clear without a finished download", () => {
    api.batches = [batch({ items: [item({ id: "2", state: "failed" })] })];
    render(<DownloadsScreen />);
    expect(screen.getByTestId(Page.ClearDone)).toBeDisabled();
  });

  it.each([
    [Remove.Links, false],
    [Remove.Files, true],
  ])("removes the picked downloads through %s", async (button, deleteFiles) => {
    api.batches = finished();
    item$.remove.mockReturnValue({ body: { removed: 2, kept: 0, failed: [] } });
    render(<DownloadsScreen />);
    expect(screen.getByTestId(Page.HistoryRemove)).toBeDisabled();
    await userEvent.click(within(screen.getByTestId(Page.HistorySelectAll)).getByRole("checkbox"));
    await userEvent.click(screen.getByTestId(Page.HistoryRemove));
    await userEvent.click(screen.getByTestId(button));
    expect(item$.remove).toHaveBeenCalledWith({
      body: {
        items: expect.arrayContaining([
          { batchId: "b1", itemId: "1" },
          { batchId: "b1", itemId: "2" },
        ]),
        deleteFiles,
      },
    });
    expect(screen.queryByTestId(Remove.Links)).not.toBeInTheDocument();
    expect(screen.queryByTestId(Page.RemoveNotice)).not.toBeInTheDocument();
  });

  it("reports the downloads whose files could not be deleted", async () => {
    api.batches = finished();
    item$.remove.mockReturnValue({
      body: {
        removed: 1,
        kept: 0,
        failed: [{ batchId: "b1", itemId: "1", name: "film.mkv", message: "it is a link" }],
      },
    });
    render(<DownloadsScreen />);
    await userEvent.click(within(screen.getByTestId(Page.HistorySelectAll)).getByRole("checkbox"));
    await userEvent.click(screen.getByTestId(Page.HistoryRemove));
    await userEvent.click(screen.getByTestId(Remove.Files));
    expect(screen.getByTestId(Page.RemoveNotice)).toHaveTextContent("film.mkv: it is a link");
  });
});
