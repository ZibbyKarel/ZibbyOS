import type { BlackboardRecordView } from "@zibby/contracts";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders, screen, within } from "../../../test/render";
import { RoadmapBoardTestId } from "../../roadmap/components/BoardColumns";
import { record } from "../test-records";
import { AgentBoard, AgentBoardTestId } from "./AgentBoard";
import { BlackboardCardTestId } from "./BlackboardCard";

const nav = vi.hoisted(() => ({
  params: new URLSearchParams(),
  push: vi.fn(),
  replace: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: nav.push, replace: nav.replace }),
  usePathname: () => "/dashboard/board",
  useSearchParams: () => nav.params,
}));

const query = vi.hoisted(() => ({
  records: [] as unknown[] | undefined,
  isPending: false,
  isError: false,
  refetch: vi.fn(),
}));
vi.mock("../queries/useBlackboardRecordsQuery", () => ({
  useBlackboardRecordsQuery: () => ({
    data: query.records && { records: query.records },
    isPending: query.isPending,
    isError: query.isError,
    refetch: query.refetch,
  }),
}));

const promote = vi.hoisted(() => ({
  mutate: vi.fn(),
  isPending: false,
  error: null as unknown,
}));
vi.mock("../mutations/usePromoteBlackboardMutation", () => ({
  usePromoteBlackboardMutation: () => promote,
}));

const render = () => renderWithProviders(<AgentBoard projectName={(id) => `Projekt ${id}`} />);

const twoHoursAgo = () => new Date(Date.now() - 2 * 3_600_000).toISOString();

describe("AgentBoard", () => {
  beforeEach(() => {
    nav.params = new URLSearchParams();
    nav.push.mockClear();
    nav.replace.mockClear();
    query.records = [
      record({ id: "w", type: "working" }),
      record({ id: "q", type: "question", replies: 1, projectId: "acme" }),
      record({ id: "f", readers: 3, body: "<b>**raw**</b>" }),
      record({ id: "d", type: "question", status: "expired" }),
    ] satisfies BlackboardRecordView[];
    query.isPending = false;
    query.isError = false;
    promote.mutate.mockClear();
    promote.error = null;
  });

  it("sorts records into the four columns with labels", () => {
    render();
    const columns = screen.getAllByTestId(RoadmapBoardTestId.Column);
    expect(columns.map((c) => within(c).getAllByTestId(BlackboardCardTestId.Root).length)).toEqual([
      1, 1, 1, 1,
    ]);
    expect(columns[0]).toHaveTextContent("Pracuje na");
    expect(columns[1]).toHaveTextContent("Projekt acme");
    expect(columns[1]).toHaveTextContent("1 odpověď");
    expect(columns[2]).toHaveTextContent("přečetly 3 běhy");
    expect(columns[3]).toHaveTextContent("Vypršelo");
  });

  it("shows agent text as plain characters", () => {
    render();
    expect(screen.getByText("<b>**raw**</b>")).toBeInTheDocument();
  });

  it("opens the thread and pins a finding", async () => {
    render();
    await userEvent.click(screen.getByRole("button", { name: "Otevřít vlákno: Record q" }));
    expect(nav.push).toHaveBeenCalledWith("/dashboard/board/thread/q");
    await userEvent.click(screen.getByTestId(BlackboardCardTestId.Promote));
    expect(promote.mutate).toHaveBeenCalledWith({ params: { id: "f" } });
    expect(screen.getByText(/Do mozku se zapíše v noci/)).toBeInTheDocument();
  });

  it("asks for the operator token when a pin is refused", () => {
    promote.error = { status: 401, body: { message: "no" } };
    render();
    expect(screen.getAllByTestId("operator-token-notice")[0]).toBeInTheDocument();
  });

  it("filters by the window in the URL and says how many are older", () => {
    query.records = [record({ id: "old", createdAt: twoHoursAgo() }), record({ id: "new" })];
    nav.params = new URLSearchParams("window=1h");
    render();
    expect(screen.getAllByTestId(BlackboardCardTestId.Root)).toHaveLength(1);
    expect(screen.getByTestId(AgentBoardTestId.Older)).toHaveTextContent("1 starší záznam");
  });

  it("offers to clear a filter that hides everything", async () => {
    query.records = [record({ id: "old", createdAt: twoHoursAgo() })];
    nav.params = new URLSearchParams("tab=agents&window=1h");
    render();
    await userEvent.click(screen.getByRole("button", { name: "Zrušit filtr" }));
    expect(nav.replace).toHaveBeenCalledWith("/dashboard/board?tab=agents", { scroll: false });
  });

  it("says when nothing was ever written", () => {
    query.records = [];
    render();
    expect(screen.getByTestId(AgentBoardTestId.Empty)).toHaveTextContent(
      "Agenti zatím nic nezapsali",
    );
  });

  it("shows loading, then a retry on error, and keeps data after a failed refetch", async () => {
    query.records = undefined;
    query.isPending = true;
    const loading = render();
    expect(screen.queryByTestId(RoadmapBoardTestId.Column)).not.toBeInTheDocument();
    loading.unmount();

    query.isPending = false;
    query.isError = true;
    const failed = render();
    await userEvent.click(screen.getByRole("button", { name: "Zkusit znovu" }));
    expect(query.refetch).toHaveBeenCalled();
    failed.unmount();

    query.records = [record({ id: "f" })];
    render();
    expect(screen.getByTestId(BlackboardCardTestId.Root)).toBeInTheDocument();
  });
});
