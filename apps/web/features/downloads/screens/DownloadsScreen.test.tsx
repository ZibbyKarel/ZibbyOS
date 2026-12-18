import userEvent from "@testing-library/user-event";
import type { DownloadBatch } from "@zibby/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders as render, screen, within } from "../../../test/render";
import { DownloadItemRowTestId as Row } from "../components/DownloadItemRow";
import { DownloadLinksFormTestId as Links } from "../components/DownloadLinksForm";
import { DownloadProposalFormTestId as Form } from "../components/DownloadProposalForm";
import { PROVIDERS, batch, item, proposal } from "../testing/fixtures";
import { DownloadsScreen, DownloadsScreenTestId as Page } from "./DownloadsScreen";

const api = vi.hoisted(() => ({
  batches: [] as unknown[],
  create: vi.fn(),
  error: null as unknown,
  collected: [] as unknown[],
  stopped: false as boolean | undefined,
  setControl: vi.fn(),
  controlPending: false,
}));
const nav = vi.hoisted(() => ({ query: "" }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn() }),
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
  useCreateDownloadBatchMutation: () => ({
    mutate: api.create,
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
  api.create.mockReset();
  api.stopped = false;
  api.setControl.mockReset();
  api.controlPending = false;
});

describe("DownloadsScreen", () => {
  it("shows the three empty states", () => {
    render(<DownloadsScreen />);
    expect(screen.getByTestId(Page.Approval)).toHaveTextContent("Nic nečeká na schválení");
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

  it("stops all, and starts all again when stopped", async () => {
    const { unmount } = render(<DownloadsScreen />);
    expect(screen.getByTestId(Page.Stop)).toHaveTextContent("Zastavit vše");
    await userEvent.click(screen.getByTestId(Page.Stop));
    expect(api.setControl).toHaveBeenCalledWith({ body: { stopped: true } });
    unmount();
    api.stopped = true;
    render(<DownloadsScreen />);
    expect(screen.getByTestId(Page.Stop)).toHaveTextContent("Spustit vše");
    await userEvent.click(screen.getByTestId(Page.Stop));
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

  it("offers no stop before the control state is known", () => {
    api.stopped = undefined;
    render(<DownloadsScreen />);
    expect(screen.getByTestId(Page.Stop)).toBeDisabled();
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

  it("splits proposals, the ordered queue and the history", () => {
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
    expect(within(screen.getByTestId(Page.Approval)).getByTestId(Form.Root)).toBeInTheDocument();
    const rows = within(screen.getByTestId(Page.Active)).getAllByTestId(/^download-item-(q|r)$/);
    expect(rows.map((r) => r.dataset.testid)).toEqual([`${Row.Root}-r`, `${Row.Root}-q`]);
    expect(
      within(screen.getByTestId(Page.History)).getByTestId(`${Row.Root}-old`),
    ).toBeInTheDocument();
  });

  it("proposes the pasted links", async () => {
    render(<DownloadsScreen />);
    expect(screen.getByTestId(Links.Submit)).toBeDisabled();
    await userEvent.type(
      screen.getByTestId(Links.Links),
      "https://webshare.cz/a{enter}https://webshare.cz/b",
    );
    await userEvent.click(screen.getByTestId(Links.Submit));
    expect(api.create.mock.calls[0]?.[0]).toEqual({
      body: { urls: ["https://webshare.cz/a", "https://webshare.cz/b"] },
    });
  });

  it("picks the folder of pasted links with the native dialog on the desktop", async () => {
    const pickDirectory = vi.fn().mockResolvedValue("/Users/op/Movies");
    (window as unknown as { zibbyDesktop?: unknown }).zibbyDesktop = { pickDirectory };
    render(<DownloadsScreen />);
    await userEvent.type(screen.getByTestId(Links.Links), "https://webshare.cz/a");
    await userEvent.click(await screen.findByTestId(`${Links.Destination}-pick`));
    await userEvent.click(screen.getByTestId(Links.Submit));
    expect(api.create.mock.calls[0]?.[0]).toEqual({
      body: { urls: ["https://webshare.cz/a"], destination: "/Users/op/Movies" },
    });
    delete (window as unknown as { zibbyDesktop?: unknown }).zibbyDesktop;
  });

  it("refuses text that is not a link", async () => {
    render(<DownloadsScreen />);
    await userEvent.type(screen.getByTestId(Links.Links), "nonsense");
    expect(screen.getByTestId(Links.Problem)).toBeInTheDocument();
    expect(screen.getByTestId(Links.Submit)).toBeDisabled();
  });

  it("shows why the API refused the links", () => {
    api.error = { status: 422, body: { message: "Unsupported link" } };
    render(<DownloadsScreen />);
    expect(screen.getByTestId(Links.Problem)).toHaveTextContent("Návrh server odmítl");
  });

  it("says the folder is the problem when the API refuses the folder", () => {
    api.error = { status: 422, body: { message: "Folder not allowed: path is outside" } };
    render(<DownloadsScreen />);
    expect(screen.getByTestId(Links.Problem)).toHaveTextContent("Do této složky nelze ukládat");
  });
});
