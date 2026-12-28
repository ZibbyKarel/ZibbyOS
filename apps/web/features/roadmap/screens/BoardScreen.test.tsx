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
