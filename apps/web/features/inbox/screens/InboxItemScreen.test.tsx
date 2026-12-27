import type { InboxItemsResponse, InboxRoadmapItem } from "@zibby/contracts";
import { CopyableTextTestId } from "@zibby/design-system";
import { LoadErrorTestId } from "../../../components/LoadError/LoadError";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, renderWithProviders, screen } from "../../../test/render";
import { TicketActionsTestId } from "../../roadmap/components/TicketActions";
import { TicketNoticesTestId } from "../../roadmap/components/TicketNotices";
import { InboxItemScreen, InboxItemScreenTestId } from "./InboxItemScreen";

const { hooks, process, push, openNewTask, play, refetchList } = vi.hoisted(() => ({
  refetchList: vi.fn(),
  hooks: {
    data: undefined as unknown,
    listError: false,
    stored: undefined as unknown,
    storedError: undefined as unknown,
  },
  play: vi.fn(),
  process: vi.fn(),
  push: vi.fn(),
  openNewTask: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("../../tasks", () => ({ useNewTask: () => ({ open: openNewTask }) }));
vi.mock("../queries", () => ({
  useInboxItemsQuery: () => ({
    data: hooks.listError ? undefined : hooks.data,
    isPending: false,
    isError: hooks.listError,
    refetch: refetchList,
  }),
  useInboxPrsQuery: () => ({
    data: { prs: [], errors: [] },
    isPending: false,
    isError: false,
    refetch: vi.fn(),
  }),
}));
vi.mock("../../roadmap/queries/useRoadmapItemQuery", () => ({
  useRoadmapItemQuery: (_projectId: string, itemId: string) => ({
    data: itemId === "i9" ? { name: "The original ticket" } : hooks.stored,
    error: hooks.storedError,
    isPending: false,
    isError: !!hooks.storedError,
    refetch: vi.fn(),
  }),
}));
vi.mock("../../roadmap/mutations/usePlayRoadmapItemMutation", () => ({
  usePlayRoadmapItemMutation: () => ({ mutate: play, isPending: false }),
}));
vi.mock("../../roadmap/mutations/useReopenRoadmapItemMutation", () => ({
  useReopenRoadmapItemMutation: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("../../roadmap/mutations/useCloseRoadmapItemMutation", () => ({
  useCloseRoadmapItemMutation: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("../../roadmap/mutations/useAcceptRoadmapItemMutation", () => ({
  useAcceptRoadmapItemMutation: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("../../roadmap/mutations/useUpdateRoadmapItemMutation", () => ({
  useUpdateRoadmapItemMutation: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("../../agents/queries", () => ({ useAgentsQuery: () => ({ data: [] }) }));
vi.mock("../../workflows/queries", () => ({ useWorkflowsQuery: () => ({ data: [] }) }));
vi.mock("../../projects/queries", () => ({
  useProjectsQuery: () => ({
    data: [{ id: "api", name: "API platform", companyId: "acme" }],
    isPending: false,
  }),
}));
vi.mock("../useInboxItemActions", () => ({
  useInboxItemActions: () => ({
    process,
    isProcessing: () => false,
    toggleHidden: vi.fn(),
  }),
}));
vi.mock("../../companies", () => ({
  useCompaniesQuery: () => ({ data: [{ id: "acme", name: "Acme" }] }),
}));
vi.mock("../../teams", () => ({
  useTeamsQuery: () => ({ data: [{ id: "core", name: "Core team" }] }),
}));

function item(over: Partial<InboxRoadmapItem>): InboxRoadmapItem {
  return {
    id: "i1",
    projectId: "api",
    level: "task",
    name: "Retry webhook deliveries",
    description: "",
    source: { kind: "jira", integrationId: "jira-1", externalId: "1", externalKey: "API-1" },
    attachments: [],
    dependsOn: [],
    dependsOnFromSource: [],
    lifecycle: "todo",
    runs: [],
    syncNotes: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    project: { id: "api", name: "API platform" },
    hidden: false,
    hasRecord: true,
    ...over,
  };
}

function setData(items: InboxRoadmapItem[], epics: InboxItemsResponse["epics"] = []) {
  hooks.data = { items, epics, syncProjectIds: ["api"], errors: [] } satisfies InboxItemsResponse;
}

describe("InboxItemScreen meta panel", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("shows the issue key with a copy button that copies it", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    setData([item({})]);
    renderWithProviders(<InboxItemScreen itemId="i1" projectId="api" />);
    expect(screen.getByTestId(CopyableTextTestId.Text)).toHaveTextContent("API-1");
    fireEvent.click(screen.getByTestId(CopyableTextTestId.Copy));
    expect(writeText).toHaveBeenCalledWith("API-1");
  });

  it("links project, company and team names to their detail pages", () => {
    setData([item({ companyId: "acme", teamId: "core" })]);
    renderWithProviders(<InboxItemScreen itemId="i1" projectId="api" />);

    const project = screen.getByTestId(InboxItemScreenTestId.MetaProject);
    expect(project).toHaveAttribute("href", "/projects/api");
    expect(project).toHaveTextContent("API platform");

    const company = screen.getByTestId(InboxItemScreenTestId.MetaCompany);
    expect(company).toHaveAttribute("href", "/companies/acme");
    expect(company).toHaveTextContent("Acme");
    expect(company).not.toHaveAttribute("target");

    const team = screen.getByTestId(InboxItemScreenTestId.MetaTeam);
    expect(team).toHaveAttribute("href", "/teams/core");
    expect(team).toHaveTextContent("Core team");
  });

  it("renders plain text when company/team id does not resolve", () => {
    setData([item({ companyId: "gone" })]);
    renderWithProviders(<InboxItemScreen itemId="i1" projectId="api" />);

    expect(screen.queryByTestId(InboxItemScreenTestId.MetaCompany)).not.toBeInTheDocument();
    expect(screen.queryByTestId(InboxItemScreenTestId.MetaTeam)).not.toBeInTheDocument();
    const meta = screen.getByTestId(InboxItemScreenTestId.Meta);
    expect(meta).toHaveTextContent("Bez firmy");
    expect(meta).toHaveTextContent("Bez týmu");
  });

  it("does not show Source or Epic rows, even for an item under an epic", () => {
    setData(
      [item({ parentId: "e1" })],
      [
        {
          id: "e1",
          projectId: "api",
          key: "API-0",
          title: "Big epic",
          source: "jira",
          done: 0,
          total: 1,
        },
      ],
    );
    renderWithProviders(<InboxItemScreen itemId="i1" projectId="api" />);

    const meta = screen.getByTestId(InboxItemScreenTestId.Meta);
    expect(meta).not.toHaveTextContent("Epik");
    expect(meta).not.toHaveTextContent("Big epic");
    expect(meta).not.toHaveTextContent("Zdroj");
  });
});

describe("InboxItemScreen source status", () => {
  it("shows no ZIBBY status tag for a new item", () => {
    setData([item({ sourceStatus: { name: "To Do", done: false } })]);
    renderWithProviders(<InboxItemScreen itemId="i1" projectId="api" />);
    expect(screen.getByTestId(InboxItemScreenTestId.Status)).toHaveTextContent("To Do");
    expect(screen.queryByTestId("inbox-zibby-status-new")).toBeNull();
  });

  it("shows no ZIBBY status tag for a running item", () => {
    setData([
      item({
        lifecycle: "running",
        sourceStatus: { name: "In Progress", done: false },
      }),
    ]);
    renderWithProviders(<InboxItemScreen itemId="i1" projectId="api" />);
    expect(screen.queryByTestId("inbox-zibby-status-running")).toBeNull();
  });

  it("keeps the ZIBBY tag for a done item", () => {
    setData([item({ lifecycle: "done" })]);
    renderWithProviders(<InboxItemScreen itemId="i1" projectId="api" />);
    expect(screen.getByTestId("inbox-zibby-status-done")).toBeInTheDocument();
  });
});

describe("InboxItemScreen title", () => {
  it("links to the source in a new tab when it has a url", () => {
    setData([item({ source: { ...item({}).source, url: "https://jira.test/API-1" } })]);
    renderWithProviders(<InboxItemScreen itemId="i1" projectId="api" />);
    const title = screen.getByTestId(InboxItemScreenTestId.Title);
    expect(title).toHaveAttribute("href", "https://jira.test/API-1");
    expect(title).toHaveAttribute("target", "_blank");
  });

  it("is plain text without a source url", () => {
    setData([item({})]);
    renderWithProviders(<InboxItemScreen itemId="i1" projectId="api" />);
    expect(screen.getByTestId(InboxItemScreenTestId.Title)).not.toHaveAttribute("href");
  });
});

describe("InboxItemScreen process", () => {
  it("opens the new-task sheet linked to the issue instead of processing immediately (TODO 7)", () => {
    setData([item({})]);
    renderWithProviders(<InboxItemScreen itemId="i1" projectId="api" />);
    fireEvent.click(screen.getByTestId(InboxItemScreenTestId.Process));
    expect(openNewTask).toHaveBeenCalledWith({
      issue: expect.objectContaining({ projectId: "api", id: "i1" }),
    });
    expect(process).not.toHaveBeenCalled();
  });

  it("offers process for any status while there is no run or PR (todo-14)", () => {
    setData([item({ lifecycle: "running" })]);
    renderWithProviders(<InboxItemScreen itemId="i1" projectId="api" />);
    fireEvent.click(screen.getByTestId(InboxItemScreenTestId.Process));
    expect(openNewTask).toHaveBeenCalled();
  });

  it("hides process once the issue has a run, even when it is back to todo (todo-20)", () => {
    setData([
      item({ runs: [{ taskId: "t1", startedAt: "2026-01-01T00:00:00.000Z", outcome: "failed" }] }),
    ]);
    renderWithProviders(<InboxItemScreen itemId="i1" projectId="api" />);
    expect(screen.queryByTestId(InboxItemScreenTestId.Process)).toBeNull();
  });
});

describe("InboxItemScreen ticket fallback", () => {
  afterEach(() => {
    hooks.listError = false;
    hooks.stored = undefined;
    hooks.storedError = undefined;
    play.mockClear();
  });

  // The screen overwrites `project` and `hidden`, so a list item doubles as a stored one.
  const stored = item;
  const show = () => renderWithProviders(<InboxItemScreen itemId="i1" projectId="api" />);

  it("shows a stored item the list does not carry, with Play, without Hide and Process", () => {
    setData([]);
    hooks.stored = stored({});
    show();

    expect(screen.getByTestId(InboxItemScreenTestId.Title)).toHaveTextContent(
      "Retry webhook deliveries",
    );
    expect(screen.getByTestId(InboxItemScreenTestId.MetaProject)).toHaveTextContent("API platform");
    expect(screen.getByTestId(InboxItemScreenTestId.MetaCompany)).toHaveTextContent("Acme");
    expect(screen.queryByTestId(InboxItemScreenTestId.Hide)).not.toBeInTheDocument();
    expect(screen.queryByTestId(InboxItemScreenTestId.Process)).not.toBeInTheDocument();
    expect(screen.getByTestId(TicketActionsTestId.Close)).toBeInTheDocument();
    fireEvent.click(screen.getByTestId(InboxItemScreenTestId.Play));
    expect(play).toHaveBeenCalledWith({
      params: { projectId: "api", itemId: "i1" },
      body: {},
    });
  });

  it("shows the resolution with a link to the duplicate and offers Reopen", () => {
    setData([]);
    hooks.stored = stored({ lifecycle: "archived", resolution: "duplicate", duplicateOf: "i9" });
    show();

    expect(screen.getByTestId(InboxItemScreenTestId.Resolution)).toHaveTextContent("Duplicit");
    expect(screen.getByTestId(InboxItemScreenTestId.DuplicateOf)).toHaveAttribute(
      "href",
      "/dashboard/inbox/issues/api/i9",
    );
    expect(screen.getByTestId(InboxItemScreenTestId.DuplicateOf)).toHaveTextContent(
      "The original ticket",
    );
    expect(screen.getByTestId(InboxItemScreenTestId.Resolution)).toHaveTextContent("i9");
    expect(screen.getByTestId(TicketActionsTestId.Reopen)).toBeInTheDocument();
    expect(screen.queryByTestId(InboxItemScreenTestId.Play)).not.toBeInTheDocument();
  });

  it("drops tracker wording, the source status and the empty log for a manual ticket", () => {
    setData([]);
    hooks.stored = stored({ source: { kind: "manual" } });
    show();

    expect(screen.getByTestId(InboxItemScreenTestId.Status)).not.toHaveTextContent(
      "Stav ve zdroji",
    );
    expect(screen.getByTestId(InboxItemScreenTestId.Description)).not.toHaveTextContent("Ručně");
    expect(screen.queryByTestId(InboxItemScreenTestId.Log)).not.toBeInTheDocument();
  });

  it("offers no assignee and no Play for an epic", () => {
    setData([]);
    hooks.stored = stored({ level: "epic" });
    show();

    expect(screen.queryByTestId(InboxItemScreenTestId.Assignee)).not.toBeInTheDocument();
    expect(screen.queryByTestId(InboxItemScreenTestId.Play)).not.toBeInTheDocument();
  });

  it("is not found when the item is in neither", () => {
    setData([]);
    hooks.storedError = { status: 404 };
    show();
    expect(screen.getByTestId(InboxItemScreenTestId.NotFound)).toBeInTheDocument();
  });

  it("shows the stored item when the list failed", () => {
    hooks.listError = true;
    hooks.stored = stored({});
    show();
    expect(screen.getByTestId(InboxItemScreenTestId.Title)).toBeInTheDocument();
  });

  it("shows a load error, not 'not found', when the store cannot answer", () => {
    setData([]);
    hooks.storedError = { status: 500 };
    show();
    expect(screen.queryByTestId(InboxItemScreenTestId.NotFound)).not.toBeInTheDocument();
    expect(screen.getByTestId(LoadErrorTestId.Root)).toBeInTheDocument();
  });

  it("retries the failed list too when the store does not know the item", () => {
    hooks.listError = true;
    hooks.storedError = { status: 404 };
    show();
    fireEvent.click(screen.getByTestId(LoadErrorTestId.Retry));
    expect(refetchList).toHaveBeenCalled();
  });
});

describe("InboxItemScreen without a stored record", () => {
  it("offers only Process: close, play and assign would answer 404", () => {
    setData([item({ hasRecord: false })]);
    renderWithProviders(<InboxItemScreen itemId="i1" projectId="api" />);

    expect(screen.getByTestId(InboxItemScreenTestId.Process)).toBeInTheDocument();
    expect(screen.queryByTestId(TicketActionsTestId.Close)).not.toBeInTheDocument();
    expect(screen.queryByTestId(InboxItemScreenTestId.Play)).not.toBeInTheDocument();
    expect(screen.queryByTestId(InboxItemScreenTestId.Assignee)).not.toBeInTheDocument();
  });
});

describe("InboxItemScreen for a ticket an agent filed", () => {
  it("says so and shows the description as text, not Markdown", () => {
    setData([
      item({
        lifecycle: "triage",
        description: "<img src=x onerror=alert(1)> **bold**",
        discoveredFrom: { runId: "r1", taskId: "k1" },
      }),
    ]);
    renderWithProviders(<InboxItemScreen itemId="i1" projectId="api" />);

    expect(screen.getByTestId(TicketNoticesTestId.Run)).toBeInTheDocument();
    const description = screen.getByTestId(InboxItemScreenTestId.Description);
    expect(description).toHaveTextContent("<img src=x onerror=alert(1)> **bold**");
    expect(description.querySelector("img, strong")).toBeNull();
    expect(screen.getByTestId(TicketActionsTestId.Accept)).toBeInTheDocument();
    expect(screen.queryByTestId(InboxItemScreenTestId.Play)).not.toBeInTheDocument();
  });
});
