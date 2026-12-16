import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders as render, screen } from "../../../test/render";
import { batch, proposal } from "../testing/fixtures";
import { DownloadBatchApproval, DownloadBatchApprovalTestId } from "./DownloadBatchApproval";
import { DownloadProposalFormTestId } from "./DownloadProposalForm";

const api = vi.hoisted(() => ({ data: undefined as unknown }));
const { mutation } = vi.hoisted(() => ({
  mutation: () => ({ mutate: () => undefined, isPending: false }),
}));
vi.mock("../queries", () => ({
  useDownloadBatchQuery: () => ({ data: api.data, isError: false, refetch: vi.fn() }),
  useDownloadAccountsQuery: () => ({ data: [] }),
  useDownloadProvidersQuery: () => ({ data: [] }),
}));
vi.mock("../mutations", () => ({
  useApproveDownloadBatchMutation: mutation,
  useRejectDownloadBatchMutation: mutation,
}));

beforeEach(() => {
  api.data = undefined;
});

describe("DownloadBatchApproval", () => {
  it("shows the files of a waiting proposal", () => {
    api.data = proposal();
    render(<DownloadBatchApproval batchId="b1" />);
    expect(screen.getByTestId(DownloadProposalFormTestId.Root)).toHaveTextContent("one.mkv");
  });

  it("says when the proposal is already decided", () => {
    api.data = batch();
    render(<DownloadBatchApproval batchId="b1" />);
    expect(screen.getByTestId(DownloadBatchApprovalTestId.Settled)).toBeInTheDocument();
  });
});
