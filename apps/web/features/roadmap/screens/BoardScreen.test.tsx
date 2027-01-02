import { BoardColumnSchema, type RoadmapBoardCard } from "@zibby/contracts";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders, screen, within } from "../../../test/render";
import { RoadmapBoardTestId } from "../components/BoardColumns";
import { RoadmapCardTestId } from "../components/RoadmapCard";
import { BoardScreen, BoardScreenTestId } from "./BoardScreen";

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
  data: undefined as unknown,
  isPending: false,
  isError: false,
  refetch: vi.fn(),
}));
vi.mock("../queries/useRoadmapBoardQuery", () => ({ useRoadmapBoardQuery: () => query }));

const board = vi.hoisted(() => ({
  records: [] as { projectId?: string }[],
  openAsks: 0,
}));
vi.mock("../../blackboard/queries/useBlackboardRecordsQuery", () => ({
  useBlackboardRecordsQuery: () => ({
    data: { records: board.records, counts: { openAsks: board.openAsks } },
  }),
}));
vi.mock("../../blackboard/components/AgentBoard", () => ({
  AgentBoard: ({ projectId }: { projectId?: string }) => (
    <div data-testid="agent-board">{projectId ?? "all"}</div>
  ),
}));
vi.mock("../../projects/queries/useProjectsQuery", () => ({
  useProjectsQuery: () => ({ data: [] }),
}));

function card(over: Partial<RoadmapBoardCard> & Pick<RoadmapBoardCard, "id">): RoadmapBoardCard {
  return {
    projectId: "api",
    level: "task",
    name: over.id,
    description: "",
    source: { kind: "manual" },
    attachments: [],
    dependsOn: [],
    dependsOnFromSource: [],
    lifecycle: "todo",
    runs: [],
    syncNotes: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    project: { id: "api", name: "API platform" },
    column: "todo",
    blockedBy: [],
    ...over,
  };
}

const cards = [
  card({ id: "a" }),
  card({
    id: "b",
    projectId: "web",
    project: { id: "web", name: "Web shop" },
    column: "needs-you",
    needsYou: "triage",
  }),
];

describe("BoardScreen", () => {
  beforeEach(() => {
    query.data = { cards };
    query.isPending = false;
    query.isError = false;
    nav.params = new URLSearchParams();
    nav.push.mockClear();
    nav.replace.mockClear();
    board.records = [];
    board.openAsks = 0;
  });

  it("opens on the tickets tab and switches to agents through the URL", async () => {
    renderWithProviders(<BoardScreen />);
    expect(screen.getByRole("tab", { name: "Tickety" })).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByTestId("agent-board")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("tab", { name: /Agenti/ }));
    expect(nav.replace).toHaveBeenCalledWith("/dashboard/board?tab=agents", { scroll: false });
  });

  it("shows the agent board with the shared project filter and the open asks", () => {
    nav.params = new URLSearchParams("tab=agents&project=web");
    board.openAsks = 2;
    renderWithProviders(<BoardScreen />);
    expect(screen.getByTestId("agent-board")).toHaveTextContent("web");
    expect(screen.getByRole("tab", { name: /Agenti/ })).toHaveTextContent("2");
    expect(screen.getByRole("img", { name: "2 otevřené otázky a potřeby" })).toBeInTheDocument();
    expect(screen.queryByTestId(RoadmapBoardTestId.Column)).not.toBeInTheDocument();
  });

  it("shows the seven columns in flow order with their counts", () => {
    renderWithProviders(<BoardScreen />);
    const columns = screen.getAllByTestId(RoadmapBoardTestId.Column);
    expect(columns).toHaveLength(BoardColumnSchema.options.length);
    expect(columns[0]).toHaveTextContent("K udělání1");
    expect(columns[5]).toHaveTextContent("Čeká na tebe1");
    expect(columns[6]).toHaveTextContent("Hotovo0");
  });

  it("names the project on each card and says why a card needs the operator", () => {
    renderWithProviders(<BoardScreen />);
    const [first, second] = screen.getAllByTestId(RoadmapCardTestId.Root);
    expect(first).toHaveTextContent("API platform");
    expect(second).toHaveTextContent("Web shop");
    expect(second).toHaveTextContent("Čeká na roztřídění");
  });

  it("filters by the project in the URL", () => {
    nav.params = new URLSearchParams("project=web");
    renderWithProviders(<BoardScreen />);
    const shown = screen.getAllByTestId(RoadmapCardTestId.Root);
    expect(shown).toHaveLength(1);
    expect(shown[0]).toHaveTextContent("Web shop");
  });

  it("opens the ticket page from a card", async () => {
    renderWithProviders(<BoardScreen />);
    const first = screen.getAllByTestId(RoadmapCardTestId.Root)[0]!;
    await userEvent.click(within(first).getByTestId(RoadmapCardTestId.Open));
    expect(nav.push).toHaveBeenCalledWith("/dashboard/inbox/issues/api/a");
  });

  it("shows loading", () => {
    query.data = undefined;
    query.isPending = true;
    renderWithProviders(<BoardScreen />);
    expect(screen.queryByTestId(RoadmapBoardTestId.Column)).not.toBeInTheDocument();
    expect(screen.queryByTestId(BoardScreenTestId.Empty)).not.toBeInTheDocument();
  });

  it("offers a retry after an error", async () => {
    query.data = undefined;
    query.isError = true;
    renderWithProviders(<BoardScreen />);
    await userEvent.click(screen.getByRole("button", { name: "Zkusit znovu" }));
    expect(query.refetch).toHaveBeenCalled();
  });

  it("keeps the cards when only a refetch failed", () => {
    query.isError = true;
    renderWithProviders(<BoardScreen />);
    expect(screen.getAllByTestId(RoadmapCardTestId.Root)).toHaveLength(2);
  });

  it("shows a run line only while it runs, with the phase by name", () => {
    query.data = {
      cards: [
        card({ id: "a", run: { runId: "r1", status: "running", phaseId: "code-reviewer" } }),
        card({ id: "b", run: { runId: "r2", status: "done", phaseId: "tester" } }),
      ],
    };
    renderWithProviders(<BoardScreen />);
    const [running, finished] = screen.getAllByTestId(RoadmapCardTestId.Root);
    expect(running).toHaveTextContent("Code reviewer");
    expect(running).not.toHaveTextContent("code-reviewer");
    expect(finished).not.toHaveTextContent(/tester/i);
  });

  it("says when there is nothing on the board", () => {
    query.data = { cards: [] };
    renderWithProviders(<BoardScreen />);
    expect(screen.getByTestId(BoardScreenTestId.Empty)).toBeInTheDocument();
  });
});
