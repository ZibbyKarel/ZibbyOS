import userEvent from "@testing-library/user-event";
import type { DownloadBatch } from "@zibby/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders as render, screen, within } from "../../../test/render";
import { DownloadItemRowTestId as Row } from "../components/DownloadItemRow";
import { AddLinksDialogTestId as Links } from "../components/AddLinksDialog";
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
const { mutation } = vi.hoisted(() => ({
  mutation: () => ({ mutate: () => undefined, isPending: false, error: null }),
}));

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
  useApproveDownloadBatchMutation: mutation,
  useRejectDownloadBatchMutation: mutation,
  usePauseDownloadMutation: mutation,
  useResumeDownloadMutation: mutation,
  useCancelDownloadMutation: mutation,
  useRetryDownloadMutation: mutation,
  useCollectorToBatchMutation: mutation,
  useRemoveCollectorEntriesMutation: mutation,
  useClearCollectorMutation: mutation,
  useReorderCollectorMutation: mutation,
  useCreateCollectorPackageMutation: mutation,
  usePatchCollectorPackageMutation: mutation,
  useMoveCollectorEntriesMutation: mutation,
  useSetCollectorDestinationMutation: mutation,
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
});

describe("DownloadsScreen", () => {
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

  it("refuses text that is not a link", async () => {
    render(<DownloadsScreen />);
    await userEvent.click(screen.getByTestId(Page.Add));
    await userEvent.type(screen.getByTestId(Links.Links), "nonsense");
    expect(screen.getByTestId(Links.Problem)).toBeInTheDocument();
    expect(screen.getByTestId(Links.Submit)).toBeDisabled();
  });

  it("says when another instance manages downloads", async () => {
    api.error = { status: 409, body: { message: "not primary" } };
    render(<DownloadsScreen />);
    await userEvent.click(screen.getByTestId(Page.Add));
    expect(screen.getByTestId(Links.Problem)).toHaveTextContent("hlavní instance");
  });
});
