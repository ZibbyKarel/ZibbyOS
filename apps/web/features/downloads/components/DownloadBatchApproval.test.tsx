import { beforeEach, describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { renderWithProviders as render, screen, within } from "../../../test/render";
import { batch, item, magnetItem, proposal } from "../testing/fixtures";
import { DownloadBatchApproval, DownloadBatchApprovalTestId } from "./DownloadBatchApproval";
import { DownloadProposalFormTestId } from "./DownloadProposalForm";

const api = vi.hoisted(() => ({
  data: undefined as unknown,
  byId: {} as Record<string, unknown>,
}));
const { mutation } = vi.hoisted(() => ({
  mutation: () => ({ mutate: () => undefined, isPending: false }),
}));
vi.mock("../queries", () => ({
  useDownloadBatchQuery: (id: string) => ({
    data: api.byId[id] ?? api.data,
    isError: false,
    refetch: vi.fn(),
  }),
  useDownloadAccountsQuery: () => ({ data: [] }),
  useDownloadProvidersQuery: () => ({ data: [] }),
}));
vi.mock("../mutations", () => ({
  useApproveDownloadBatchMutation: mutation,
  useRejectDownloadBatchMutation: mutation,
}));

beforeEach(() => {
  api.data = undefined;
  api.byId = {};
});

describe("DownloadBatchApproval", () => {
  it("shows the files of a waiting proposal", () => {
    api.data = proposal();
    render(<DownloadBatchApproval batchId="b1" />);
    expect(screen.getByTestId(DownloadProposalFormTestId.Root)).toHaveTextContent("one.mkv");
  });

  it("the proposal warns about a magnet's name and shows the short hash", () => {
    api.data = proposal({
      items: [magnetItem({ id: "m", state: "proposed" }), item({ id: "w", state: "proposed" })],
    });
    render(<DownloadBatchApproval batchId="b1" />);
    const row = (id: string) =>
      within(screen.getByTestId(`${DownloadProposalFormTestId.Item}-${id}`));
    expect(row("m").getByTestId(DownloadProposalFormTestId.Unverified)).toHaveTextContent(
      "08ada5a7",
    );
    expect(row("w").queryByTestId(DownloadProposalFormTestId.Unverified)).not.toBeInTheDocument();
  });

  it("says when the proposal is already decided", () => {
    api.data = batch();
    render(<DownloadBatchApproval batchId="b1" />);
    expect(screen.getByTestId(DownloadBatchApprovalTestId.Settled)).toBeInTheDocument();
  });

  it("does not carry unchecked files or a chosen folder over to another approval", async () => {
    api.byId = {
      a: proposal({ id: "a", approvalId: "apA" }),
      b: proposal({ id: "b", approvalId: "apB", destination: "/home/op/Movies" }),
    };
    const { rerender } = render(<DownloadBatchApproval batchId="a" />);
    await userEvent.click(screen.getByRole("checkbox", { name: "one.mkv" }));
    await userEvent.clear(screen.getByTestId(DownloadProposalFormTestId.Destination));
    await userEvent.type(screen.getByTestId(DownloadProposalFormTestId.Destination), "/tmp/a");
    expect(screen.getByRole("checkbox", { name: "one.mkv" })).not.toBeChecked();

    rerender(<DownloadBatchApproval batchId="b" />);
    expect(screen.getByRole("checkbox", { name: "one.mkv" })).toBeChecked();
    expect(screen.getByTestId(DownloadProposalFormTestId.Destination)).toHaveValue(
      "/home/op/Movies",
    );
  });

  it("changes the approval folder with the native dialog on the desktop", async () => {
    const pickDirectory = vi.fn().mockResolvedValue("/Users/op/Movies");
    (window as unknown as { zibbyDesktop?: unknown }).zibbyDesktop = { pickDirectory };
    api.data = proposal();
    render(<DownloadBatchApproval batchId="b1" />);
    await userEvent.click(
      await screen.findByTestId(`${DownloadProposalFormTestId.Destination}-pick`),
    );
    expect(pickDirectory).toHaveBeenCalledWith("/home/op/Downloads");
    expect(screen.getByTestId(DownloadProposalFormTestId.Destination)).toHaveValue(
      "/Users/op/Movies",
    );
    delete (window as unknown as { zibbyDesktop?: unknown }).zibbyDesktop;
  });
});
