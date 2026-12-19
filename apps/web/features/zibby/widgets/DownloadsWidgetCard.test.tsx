import userEvent from "@testing-library/user-event";
import type { DownloadBatch } from "@zibby/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders as render, screen, within } from "../../../test/render";
import { DownloadItemRowTestId as Row } from "../../downloads/components/DownloadItemRow";
import { DownloadProposalFormTestId as Form } from "../../downloads/components/DownloadProposalForm";
import { PROVIDERS, batch, item, proposal } from "../../downloads/testing/fixtures";
import { ChatWidgetFrameTestId } from "./ChatWidgetFrame";
import { DownloadsWidgetCard, DownloadsWidgetCardTestId } from "./DownloadsWidgetCard";

const api = vi.hoisted(() => ({
  batches: [] as unknown[],
  accounts: [] as unknown[],
  collected: [] as unknown[],
  collectorError: false,
  approve: vi.fn(),
  reject: vi.fn(),
  pause: vi.fn(),
  resume: vi.fn(),
  cancel: vi.fn(),
  retry: vi.fn(),
  cancelBatch: vi.fn(),
  invalidate: vi.fn(),
}));
const { mutation } = vi.hoisted(() => ({
  mutation: (mutate: unknown) => () => ({ mutate, isPending: false, error: null }),
}));

vi.mock("../../downloads/queries", () => ({
  useDownloadBatchesQuery: () => ({
    data: api.batches,
    isPending: false,
    isError: false,
    refetch: vi.fn(),
  }),
  useDownloadBatchQuery: (id: string | null) => ({
    data: (api.batches as DownloadBatch[]).find((b) => b.id === id),
    isPending: false,
    isError: false,
    refetch: vi.fn(),
  }),
  useDownloadProvidersQuery: () => ({ data: PROVIDERS }),
  useDownloadAccountsQuery: () => ({ data: api.accounts }),
  useDownloadCollectorQuery: () => ({
    data: api.collectorError ? undefined : { entries: api.collected, packages: [], max: 500 },
    isError: api.collectorError,
  }),
}));
vi.mock("../../downloads/mutations", () => ({
  useApproveDownloadBatchMutation: mutation(api.approve),
  useRejectDownloadBatchMutation: mutation(api.reject),
  usePauseDownloadMutation: mutation(api.pause),
  useResumeDownloadMutation: mutation(api.resume),
  useCancelDownloadMutation: mutation(api.cancel),
  useRetryDownloadMutation: mutation(api.retry),
  useCancelDownloadBatchMutation: mutation(api.cancelBatch),
}));
vi.mock("../../downloads/mutations/invalidateDownloads", () => ({
  invalidateDownloads: api.invalidate,
}));

const show = (...batches: DownloadBatch[]) => {
  api.batches = batches;
  return render(<DownloadsWidgetCard widget={{ kind: "downloads", batchId: batches[0]?.id }} />);
};
const approveBody = () => api.approve.mock.calls[0]?.[0];
const failWith = (status: number, message: string) =>
  api.approve.mockImplementation((_: unknown, options: { onError: (e: unknown) => void }) =>
    options.onError({ status, body: { message } }),
  );

beforeEach(() => {
  vi.resetAllMocks();
  api.batches = [];
  api.accounts = [];
  api.collected = [];
  api.collectorError = false;
});

describe("DownloadsWidgetCard: link collector badge", () => {
  const waiting = (n: number) => {
    api.collected = Array.from({ length: n }, (_, i) => ({ id: `c${i}` }));
  };
  const overview = () => render(<DownloadsWidgetCard widget={{ kind: "downloads" }} />);

  it("counts the links waiting in the collector, with an accessible name", () => {
    waiting(3);
    overview();
    const badge = within(screen.getByTestId(ChatWidgetFrameTestId.Chip)).getByRole("img");
    expect(badge).toHaveTextContent("3");
    expect(badge).toHaveAccessibleName("3 odkazy ve sběrači");
  });

  it("shows nothing for an empty collector", () => {
    overview();
    expect(screen.queryByTestId(ChatWidgetFrameTestId.Chip)).not.toBeInTheDocument();
  });

  it("hides the badge without an error state when the collector cannot be read", () => {
    waiting(2);
    api.collectorError = true;
    overview();
    expect(screen.queryByTestId(ChatWidgetFrameTestId.Chip)).not.toBeInTheDocument();
    expect(screen.queryByTestId(ChatWidgetFrameTestId.Error)).not.toBeInTheDocument();
  });

  it("stays off a card that shows one batch", () => {
    waiting(2);
    show(batch());
    expect(screen.queryByTestId(ChatWidgetFrameTestId.Chip)).not.toBeInTheDocument();
  });
});

describe("DownloadsWidgetCard: proposal", () => {
  it("starts with everything selected and approves in the proposed folder", async () => {
    show(proposal());
    expect(screen.getByTestId(Form.Total)).toHaveTextContent("Vybráno souborů: 2 · 2 MB");
    expect(screen.getByTestId(Form.Expiry)).toHaveTextContent("Platí do");
    await userEvent.click(screen.getByTestId(Form.Approve));
    expect(approveBody()).toEqual({
      params: { id: "ap1" },
      body: { selectedItemIds: ["i1", "i2"] },
    });
  });

  it("names the batch once, in the card header", () => {
    show(proposal());
    expect(screen.getAllByText("Filmy")).toHaveLength(1);
  });

  it("sends the partial selection and the changed folder", async () => {
    show(proposal());
    await userEvent.click(screen.getByRole("checkbox", { name: "two.mkv" }));
    const folder = screen.getByTestId(Form.Destination);
    expect(folder).toHaveValue("/home/op/Downloads");
    await userEvent.clear(folder);
    await userEvent.type(folder, "~/Movies");
    expect(screen.getByTestId(Form.Total)).toHaveTextContent("Vybráno souborů: 1 · 1 MB");
    await userEvent.click(screen.getByTestId(Form.Approve));
    expect(approveBody().body).toEqual({ selectedItemIds: ["i1"], destination: "~/Movies" });
  });

  it("does not pretend to know the total", async () => {
    const offer = proposal();
    offer.items[1] = { ...offer.items[1], size: null } as (typeof offer.items)[number];
    show(offer);
    expect(screen.getByTestId(Form.Total)).toHaveTextContent("nejméně 1 MB");
    await userEvent.click(screen.getByRole("checkbox", { name: "one.mkv" }));
    expect(screen.getByTestId(Form.Total)).toHaveTextContent("celková velikost zatím neznámá");
  });

  it("keeps approve disabled with nothing selected", async () => {
    show(proposal());
    await userEvent.click(screen.getByRole("checkbox", { name: "one.mkv" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "two.mkv" }));
    expect(screen.getByTestId(Form.Approve)).toBeDisabled();
  });

  it("rejects", async () => {
    show(proposal());
    await userEvent.click(screen.getByTestId(Form.Reject));
    expect(api.reject.mock.calls[0]?.[0]).toEqual({ params: { id: "ap1" }, body: {} });
  });

  it("shows a refused choice and keeps the form (422)", async () => {
    failWith(422, "the folder is not allowed");
    show(proposal());
    await userEvent.click(screen.getByRole("checkbox", { name: "two.mkv" }));
    await userEvent.click(screen.getByTestId(Form.Approve));
    expect(screen.getByTestId(Form.Problem)).toHaveTextContent(
      "Tuhle složku nebo výběr nelze použít",
    );
    expect(screen.getByTestId(Form.Problem)).not.toHaveTextContent("the folder is not allowed");
    expect(screen.getByRole("checkbox", { name: "two.mkv" })).not.toBeChecked();
    expect(api.invalidate).not.toHaveBeenCalled();
  });

  it("refetches when the proposal was already decided (409)", async () => {
    failWith(409, "decided");
    show(proposal());
    await userEvent.click(screen.getByTestId(Form.Approve));
    expect(api.invalidate).toHaveBeenCalled();
    expect(screen.getByTestId(Form.Problem)).toHaveTextContent("už bylo rozhodnuto");
  });
});

describe("DownloadsWidgetCard: a proposal that is settled while it is open", () => {
  const settle = (reason: "expired" | "rejected" | null) => {
    const offer = proposal();
    const view = show(offer);
    expect(screen.getByTestId(Form.Root)).toBeInTheDocument();
    api.batches = [
      reason
        ? {
            ...offer,
            items: offer.items.map((i) => ({
              ...i,
              state: "cancelled" as const,
              error: { reason, message: "x" },
            })),
          }
        : { ...offer, startedAt: "2026-12-01T10:05:00.000Z", items: [item({ id: "i1" })] },
    ];
    view.rerender(<DownloadsWidgetCard widget={{ kind: "downloads", batchId: "b1" }} />);
  };

  it.each([
    ["expired", "vypršel"],
    ["rejected", "zamítnut"],
    [null, "schválen jinde"],
  ] as const)("keeps the card and says why the form is gone (%s)", (reason, text) => {
    settle(reason);
    expect(screen.queryByTestId(Form.Root)).not.toBeInTheDocument();
    expect(screen.getByTestId(DownloadsWidgetCardTestId.Settled)).toHaveTextContent(text);
  });

  it("shows no notice for a batch that was never a proposal", () => {
    show(batch());
    expect(screen.queryByTestId(DownloadsWidgetCardTestId.Settled)).not.toBeInTheDocument();
  });
});

describe("DownloadsWidgetCard: running and finished", () => {
  const row = (id: string) => within(screen.getByTestId(`${Row.Root}-${id}`));

  it("shows progress, speed and remaining time, and the queue in its order", () => {
    show(
      batch({
        items: [
          item({
            id: "d",
            state: "downloading",
            receivedBytes: 50_000_000,
            bytesPerSec: 1_000_000,
          }),
          item({ id: "q1" }),
          item({ id: "q2", providerId: "fastshare" }),
        ],
      }),
    );
    expect(row("d").getByTestId(Row.Status)).toHaveTextContent(/50\s%\sz\s100\sMB/);
    expect(row("d").getByTestId(Row.Speed)).toHaveTextContent(/1\sMB\/s.*zbývá\s50\ss/);
    expect(row("d").getByRole("progressbar")).toHaveAttribute("aria-valuenow", "50");
    expect(row("q1").getByTestId(Row.Status)).toHaveTextContent("Ve frontě · 100 MB");
    const rows = screen.getAllByTestId(/^download-item-(d|q1|q2)$/);
    expect(rows.map((r) => r.dataset.testid)).toEqual([
      `${Row.Root}-d`,
      `${Row.Root}-q1`,
      `${Row.Root}-q2`,
    ]);
  });

  it("shows why an item waits, with a countdown", () => {
    const until = new Date(Date.now() + 25_000).toISOString();
    show(batch({ items: [item({ state: "waiting", wait: { until, reason: "slots" } })] }));
    expect(screen.getByTestId(Row.Detail)).toHaveTextContent(/obsazená · další pokus za (24|25) s/);
  });

  it("warns before pausing when the provider cannot resume", async () => {
    show(batch({ items: [item({ state: "downloading", receivedBytes: 10 })] }));
    await userEvent.click(screen.getByTestId(Row.Pause));
    expect(screen.getByTestId(Row.PauseWarning)).toHaveTextContent("od začátku");
    expect(api.pause).not.toHaveBeenCalled();
    await userEvent.click(screen.getByTestId(Row.PauseConfirm));
    expect(api.pause).toHaveBeenCalledWith({ params: { id: "b1", itemId: "i1" }, body: {} });
  });

  it("pauses at once when the provider can resume", async () => {
    show(
      batch({
        items: [item({ providerId: "fastshare", state: "downloading", receivedBytes: 10 })],
      }),
    );
    await userEvent.click(screen.getByTestId(Row.Pause));
    expect(api.pause).toHaveBeenCalled();
  });

  it.each([
    ["verified", "account", false],
    ["unverified", "account", true],
    ["rejected", "account", true],
    ["verified", "anonymous", true],
  ])("with resume %s in %s mode, pause warns: %s", async (resume, mode, warns) => {
    api.accounts = [{ providerId: "webshare", mode, resume }];
    show(batch({ items: [item({ state: "downloading", receivedBytes: 10 })] }));
    await userEvent.click(screen.getByTestId(Row.Pause));
    expect(screen.queryByTestId(Row.PauseWarning) !== null).toBe(warns);
    expect(api.pause).toHaveBeenCalledTimes(warns ? 0 : 1);
  });

  it("says when a size is not known yet", () => {
    show(batch({ items: [item({ providerId: "fastshare", size: null })] }));
    expect(screen.getByTestId(Row.Status)).toHaveTextContent("velikost zatím neznámá");
  });

  it.each([
    ["needs-operator", "captcha", "captcha"],
    ["failed", "provider-changed", "Web poskytovatele se změnil"],
  ] as const)("explains %s / %s in plain words", (state, reason, text) => {
    show(batch({ items: [item({ state, error: { reason, message: "English" } })] }));
    expect(screen.getByTestId(Row.Detail)).toHaveTextContent(text);
    expect(screen.getByTestId(Row.Detail)).not.toHaveTextContent("English");
  });

  it("offers only what the state allows", () => {
    show(
      batch({
        items: [
          item({ id: "p", state: "paused" }),
          item({ id: "f", state: "failed", error: { reason: "no-space", message: "x" } }),
          item({ id: "ok", state: "done", path: "/home/op/Downloads/film.mkv" }),
        ],
      }),
    );
    expect(row("p").getByTestId(Row.Resume)).toBeInTheDocument();
    expect(row("p").getByTestId(Row.Cancel)).toBeInTheDocument();
    expect(row("p").queryByTestId(Row.Pause)).not.toBeInTheDocument();
    expect(row("f").getByTestId(Row.Retry)).toBeInTheDocument();
    expect(row("f").queryByTestId(Row.Cancel)).not.toBeInTheDocument();
    expect(row("f").getByTestId(Row.Detail)).toHaveTextContent("Na disku není dost místa");
    expect(row("ok").queryByRole("button")).not.toBeInTheDocument();
  });

  it("cancels the whole batch", async () => {
    show(batch());
    await userEvent.click(screen.getByTestId(DownloadsWidgetCardTestId.CancelAll));
    expect(api.cancelBatch).toHaveBeenCalledWith({ params: { id: "b1" }, body: {} });
  });

  it("without a batch shows active downloads and waiting proposals", () => {
    api.batches = [
      proposal({ id: "b2" }),
      batch({ items: [item({ id: "a" }), item({ id: "z", state: "done" })] }),
    ];
    render(<DownloadsWidgetCard widget={{ kind: "downloads" }} />);
    expect(screen.getByTestId(Form.Root)).toBeInTheDocument();
    expect(screen.getByTestId(`${Row.Root}-a`)).toBeInTheDocument();
    expect(screen.queryByTestId(`${Row.Root}-z`)).not.toBeInTheDocument();
  });

  it("says so when there is nothing", () => {
    render(<DownloadsWidgetCard widget={{ kind: "downloads" }} />);
    expect(screen.getByTestId(ChatWidgetFrameTestId.Empty)).toHaveTextContent("Nic se nestahuje");
  });
});
