import { describe, expect, it, vi } from "vitest";
import { fireEvent, renderWithProviders, screen } from "../../../test/render";
import { EntityRunListTestId } from "../../runs/components/EntityRunList";
import { GoalRunsPanel, GoalRunsPanelTestId } from "./GoalRunsPanel";

const run = (runId: string, goalId: string | undefined, startedAt: string) => ({
  runId,
  goalId,
  startedAt,
  status: "done",
  title: `T-${runId}`,
  kind: "agent",
  owner: "x",
});
const feed = vi.hoisted(() => ({ runs: [] as unknown[] }));
vi.mock("../../runs/queries", () => ({
  useRunsQuery: () => ({ runs: feed.runs, isPending: false, isError: false, refetch: vi.fn() }),
}));

describe("GoalRunsPanel", () => {
  it("lists only this goal's runs, newest first, and opens one", () => {
    feed.runs = [
      run("a", "g1", "2026-01-01T00:00:00Z"),
      run("other", "g2", "2026-01-05T00:00:00Z"),
      run("none", undefined, "2026-01-06T00:00:00Z"),
      run("b", "g1", "2026-01-02T00:00:00Z"),
    ];
    const onOpen = vi.fn();
    renderWithProviders(<GoalRunsPanel goalId="g1" onOpen={onOpen} />);
    const rows = screen.getAllByTestId(EntityRunListTestId.Row);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("T-b");
    expect(rows[1]).toHaveTextContent("T-a");
    fireEvent.click(rows[1]!);
    expect(onOpen).toHaveBeenCalledWith("a");
  });

  it("shows the empty state without runs", () => {
    feed.runs = [run("other", "g2", "2026-01-05T00:00:00Z")];
    renderWithProviders(<GoalRunsPanel goalId="g1" onOpen={() => {}} />);
    expect(screen.getByTestId(GoalRunsPanelTestId.Empty)).toBeInTheDocument();
  });

  it("shows only runs of the current cycle plus still-live carried ones", () => {
    feed.runs = [
      run("new", "g1", "2026-01-03T00:00:00Z"),
      {
        ...run("carried", "g1", "2026-01-01T00:00:00Z"),
        status: "running",
      },
      run("old", "g1", "2026-01-01T00:00:00Z"),
    ];
    renderWithProviders(
      <GoalRunsPanel goalId="g1" onOpen={() => {}} since="2026-01-02T00:00:00Z" />,
    );
    const rows = screen.getAllByTestId(EntityRunListTestId.Row);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("T-new");
    expect(rows[1]).toHaveTextContent("T-carried");
    expect(screen.queryByText(/T-old/)).toBeNull();
  });
});
