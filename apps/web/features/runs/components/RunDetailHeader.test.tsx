import { renderWithProviders as render, screen, within } from "../../../test/render";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import {
  CopyableTextTestId,
  EngineBadgeTestId,
  IconTestId,
  MetricStripTestId,
  SegmentedRingTestId,
  StatePillTestId,
} from "@zibby/design-system";
import type { RunView } from "../run";
import type { RunMetric } from "../runDetailModel";
import { RunOutcomeBadgeTestId } from "./RunOutcomeBadge";
import { RunDetailHeader, RunDetailHeaderTestId } from "./RunDetailHeader";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
const { projectsRef, assignMutate } = vi.hoisted(() => ({
  projectsRef: { current: [] as { id: string; name: string }[] },
  assignMutate: vi.fn(),
}));
vi.mock("../../projects", () => ({ useProjectsQuery: () => ({ data: projectsRef.current }) }));
vi.mock("../../goals/queries", () => ({
  useGoalsQuery: () => ({
    data: [
      {
        id: "ci-green",
        name: "CI stays green",
        rollup: { status: "acting", counts: { done: 2, total: 5 } },
      },
    ],
  }),
}));
vi.mock("../mutations", () => ({
  useAssignRunProjectMutation: () => ({ mutate: assignMutate, isPending: false }),
}));

const run: RunView = {
  runId: "delivery_42",
  kind: "workflow",
  owner: "delivery",
  status: "running",
  pct: null,
  title: "Fix login",
  prompt: "",
  project: "",
  startedAt: "2026-10-20T10:00:00Z",
  logBase: null,
  taskId: "T-1",
  stageRuns: [],
};

const metrics: RunMetric[] = (["progress", "elapsed", "stage", "retries", "cost"] as const).map(
  (key) => ({ key, value: "—" }),
);

function renderHeader(over: Partial<RunView> = {}, compact = false) {
  render(
    <RunDetailHeader
      actions={<span data-testid="actions-slot" />}
      agent={{ id: "coder", name: "Ada", role: "Coder", state: "working" }}
      compact={compact}
      metrics={metrics}
      mode="running"
      progressPct={33}
      run={{ ...run, ...over }}
    />,
  );
}

describe("RunDetailHeader", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  beforeEach(() => {
    push.mockClear();
    projectsRef.current = [];
  });

  it("links a review pass back to its original run", async () => {
    renderHeader({ reworkOf: { taskId: "task_o", runId: "wr_o" } });
    await userEvent.click(screen.getByTestId(RunDetailHeaderTestId.OriginRunLink));
    expect(push).toHaveBeenCalledWith("/activity/runs/wr_o");
  });

  it("offers no link when the original run is gone", () => {
    renderHeader({ reworkOf: { taskId: "task_o" } });
    expect(screen.queryByTestId(RunDetailHeaderTestId.OriginRunLink)).not.toBeInTheDocument();
  });

  it("shows engine and model for an opencode run, nothing for a Claude run", () => {
    renderHeader({ engine: "opencode", engineModel: "opencode/big-pickle" });
    expect(screen.getByTestId(RunDetailHeaderTestId.Engine)).toHaveTextContent(
      "opencode · opencode/big-pickle",
    );
  });

  it("shows the goal a run works for: name link to the goal page plus its progress ring", async () => {
    renderHeader({ goalId: "ci-green" });
    const link = screen.getByTestId(RunDetailHeaderTestId.GoalLink);
    expect(link).toHaveTextContent("CI stays green");
    expect(within(link).getByTestId(SegmentedRingTestId.Graphic)).toHaveAccessibleName(
      "2 z 5 projektů hotovo",
    );
    await userEvent.click(link);
    expect(push).toHaveBeenCalledWith("/work/goals/ci-green");
  });

  it("shows no goal card for a run without a goal", () => {
    renderHeader();
    expect(screen.queryByTestId(RunDetailHeaderTestId.GoalLink)).not.toBeInTheDocument();
  });

  it("renders no engine for a run without the field", () => {
    renderHeader();
    expect(screen.queryByTestId(RunDetailHeaderTestId.Engine)).not.toBeInTheDocument();
  });

  it("renders title, state, actions slot and the 5-cell summary strip", () => {
    renderHeader();
    expect(screen.getByTestId(RunDetailHeaderTestId.Title)).toHaveTextContent("Fix login");
    expect(
      within(screen.getByTestId(RunDetailHeaderTestId.State)).getByTestId(StatePillTestId.Label),
    ).toHaveTextContent("Běží");
    expect(screen.getByTestId("actions-slot")).toBeInTheDocument();
    const strip = screen.getByTestId(RunDetailHeaderTestId.Metrics);
    expect(within(strip).getAllByTestId(new RegExp(`^${MetricStripTestId.Item}-`))).toHaveLength(5);
  });

  it("shows the outcome badge from run.runOutcome, none without it", () => {
    renderHeader({ runOutcome: "no-change-needed" });
    expect(screen.getByTestId(RunOutcomeBadgeTestId.Root)).toHaveTextContent("Beze změn");
  });

  it("renders no outcome badge for a run without runOutcome", () => {
    renderHeader();
    expect(screen.queryByTestId(RunOutcomeBadgeTestId.Root)).toBeNull();
  });

  it("shows the run id with a copy button", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    renderHeader();
    expect(screen.getByTestId(CopyableTextTestId.Text)).toHaveTextContent("delivery_42");
    await userEvent.click(screen.getByTestId(CopyableTextTestId.Copy));
    expect(writeText).toHaveBeenCalledWith("delivery_42");
  });

  it("marks the agent avatar with the run's engine only when the run records one", () => {
    renderHeader();
    expect(screen.queryByTestId(EngineBadgeTestId.Badge)).not.toBeInTheDocument();
  });

  it("shows a neutral opencode mark on the agent avatar", () => {
    renderHeader({ engine: "opencode" });
    expect(screen.getByTestId(EngineBadgeTestId.Badge)).toHaveAttribute("data-engine", "opencode");
  });

  it("back, task and agent links navigate", async () => {
    renderHeader();
    await userEvent.click(screen.getByTestId(RunDetailHeaderTestId.Back));
    expect(push).toHaveBeenLastCalledWith("/activity/runs");
    await userEvent.click(screen.getByTestId(RunDetailHeaderTestId.TaskLink));
    expect(push).toHaveBeenLastCalledWith("/work/tasks/T-1");
    await userEvent.click(screen.getByTestId(RunDetailHeaderTestId.AgentLink));
    expect(push).toHaveBeenLastCalledWith("/workforce/agents/coder");
  });

  it("the workflow name links to the workflow", async () => {
    renderHeader();
    await userEvent.click(screen.getByTestId(RunDetailHeaderTestId.WorkflowLink));
    expect(push).toHaveBeenLastCalledWith("/work/workflows/delivery");
  });

  it("a run with a project links to it", async () => {
    renderHeader({ projectId: "p1", project: "z.i.b.b.y" });
    await userEvent.click(screen.getByTestId(RunDetailHeaderTestId.ProjectLink));
    expect(push).toHaveBeenLastCalledWith("/projects/p1");
    expect(screen.queryByTestId(RunDetailHeaderTestId.AssignProject)).not.toBeInTheDocument();
  });

  it("a project-less run offers assign only when projects exist", () => {
    renderHeader();
    expect(screen.queryByTestId(RunDetailHeaderTestId.AssignProject)).not.toBeInTheDocument();
  });

  it("a project-less run with projects shows the assign control", () => {
    projectsRef.current = [{ id: "p1", name: "Alpha" }];
    renderHeader();
    expect(screen.getByTestId(RunDetailHeaderTestId.AssignProject)).toBeInTheDocument();
  });

  describe("source PR link", () => {
    const sourcePr = {
      kind: "rebase" as const,
      repo: "acme/api",
      number: 7,
      url: "https://github.com/acme/api/pull/7",
    };

    it("links to the in-app PR page", async () => {
      renderHeader({ sourcePr });
      const link = screen.getByTestId(RunDetailHeaderTestId.SourcePrLink);
      expect(link).toHaveTextContent("acme/api#7");
      expect(link).toHaveAccessibleName("Zdrojový PR acme/api#7");
      await userEvent.click(link);
      expect(push).toHaveBeenLastCalledWith(
        "/dashboard/inbox/pull-requests?pr=https%3A%2F%2Fgithub.com%2Facme%2Fapi%2Fpull%2F7",
      );
    });

    it("is a GitHub-marked card in the About block, no arrow", () => {
      renderHeader({ sourcePr });
      const link = screen.getByTestId(RunDetailHeaderTestId.SourcePrLink);
      expect(within(link).getByTestId(IconTestId.Root)).toHaveAttribute("data-icon", "github");
      expect(link).not.toHaveTextContent("→");
      expect(link).toHaveRole("button");
      expect(screen.getByTestId(RunDetailHeaderTestId.About)).toContainElement(link);
    });

    it("carries a GitLab icon for a GitLab merge request", () => {
      renderHeader({
        sourcePr: { ...sourcePr, url: "https://gitlab.example.com/acme/api/-/merge_requests/7" },
        prOutput: {
          url: "https://gitlab.example.com/acme/api/-/merge_requests/9",
          additions: 1,
          deletions: 0,
        },
      });
      const link = screen.getByTestId(RunDetailHeaderTestId.SourcePrLink);
      expect(within(link).getByTestId(IconTestId.Root)).toHaveAttribute("data-icon", "gitlab");
      const out = screen.getByTestId(RunDetailHeaderTestId.OutputPrLink);
      expect(within(out).getByTestId(IconTestId.Root)).toHaveAttribute("data-icon", "gitlab");
      expect(out).toHaveTextContent("#9");
    });

    it("is also rendered in the compact (sheet) header", () => {
      renderHeader({ sourcePr }, true);
      expect(screen.getByTestId(RunDetailHeaderTestId.SourcePrLink)).toBeInTheDocument();
    });

    it("is absent without a source PR", () => {
      renderHeader();
      expect(screen.queryByTestId(RunDetailHeaderTestId.SourcePrLink)).not.toBeInTheDocument();
    });
  });
  describe("source issue link", () => {
    it("links to the in-app issue page of a roadmap release", async () => {
      renderHeader({ projectId: "p1", roadmapItemId: "jira-cz-524", roadmapItemLabel: "CZ-524" });
      const link = screen.getByTestId(RunDetailHeaderTestId.SourceIssueLink);
      expect(link).toHaveTextContent("CZ-524");
      expect(link).toHaveAccessibleName("Zdrojové issue CZ-524");
      await userEvent.click(link);
      expect(push).toHaveBeenLastCalledWith("/dashboard/inbox/issues/p1/jira-cz-524");
    });

    it("shows a Jira icon for a Jira key and a neutral glyph otherwise, never an arrow", () => {
      renderHeader({ projectId: "p1", roadmapItemId: "jira-cz-524", roadmapItemLabel: "CZ-524" });
      const link = screen.getByTestId(RunDetailHeaderTestId.SourceIssueLink);
      expect(within(link).getByTestId(IconTestId.Root)).toHaveAttribute("data-icon", "jira");
      expect(link).not.toHaveTextContent("→");
    });

    it("shows the neutral glyph for a non-Jira issue", () => {
      renderHeader({ projectId: "p1", roadmapItemId: "m1", roadmapItemLabel: "Login form" });
      const link = screen.getByTestId(RunDetailHeaderTestId.SourceIssueLink);
      expect(within(link).getByTestId(IconTestId.Root)).toHaveAttribute("data-icon", "checkpoint");
    });

    it("is absent without a roadmap item", () => {
      renderHeader({ projectId: "p1" });
      expect(screen.queryByTestId(RunDetailHeaderTestId.SourceIssueLink)).not.toBeInTheDocument();
    });
  });

  it("drops the arrow from the task link and underlines it on hover", () => {
    renderHeader();
    const link = screen.getByTestId(RunDetailHeaderTestId.TaskLink);
    expect(link).toHaveTextContent("T-1");
    expect(link).not.toHaveTextContent("→");
    expect(link.className).toContain("hover:underline");
  });

  describe("the PR is shown once, in the result card", () => {
    const summary = "PR otevřen: https://github.com/a/b/pull/9";
    const renderDone = (over: Partial<RunView>) =>
      render(
        <RunDetailHeader
          actions={null}
          metrics={metrics}
          mode="done"
          progressPct={100}
          run={{ ...run, ...over }}
        />,
      );

    it("a PR output renders one result card and no summary text", () => {
      renderDone({
        taskOutcomeSummary: summary,
        prOutput: { url: "https://github.com/a/b/pull/9", additions: 1, deletions: 0 },
      });
      expect(screen.getAllByTestId(RunDetailHeaderTestId.OutputPrLink)).toHaveLength(1);
      expect(screen.getByTestId(RunDetailHeaderTestId.OutputPrLink)).toHaveTextContent("#9");
      expect(screen.queryByText(/PR otevřen/)).not.toBeInTheDocument();
    });

    it("a done run without a PR keeps its summary text", () => {
      renderDone({ taskOutcomeSummary: "Nothing to change" });
      expect(screen.getByTestId(RunDetailHeaderTestId.Summary)).toHaveTextContent(
        "Nothing to change",
      );
      expect(screen.queryByTestId(RunDetailHeaderTestId.OutputPrLink)).not.toBeInTheDocument();
    });

    it("a PR run shows no summary element", () => {
      renderDone({ taskOutcomeSummary: summary });
      expect(screen.queryByTestId(RunDetailHeaderTestId.Summary)).not.toBeInTheDocument();
    });

    it("a run with only the summary URL still gets the result card", () => {
      renderDone({ taskOutcomeSummary: summary });
      expect(screen.getByTestId(RunDetailHeaderTestId.OutputPrLink)).toHaveTextContent("#9");
      expect(screen.queryByText(/PR otevřen/)).not.toBeInTheDocument();
    });

    const url = "https://github.com/a/b/pull/9";

    it("the result PR card opens the PR in the browser", async () => {
      const open = vi.spyOn(window, "open").mockReturnValue(null);
      renderDone({ prOutput: { url, additions: 1, deletions: 0 } });
      await userEvent.click(screen.getByTestId(RunDetailHeaderTestId.OutputPrLink));
      expect(open).toHaveBeenCalledWith(url, "_blank", "noopener,noreferrer");
      expect(push).not.toHaveBeenCalled();
    });

    it("the result PR card opens the browser even with onOpenPr (bridge sheet)", async () => {
      const open = vi.spyOn(window, "open").mockReturnValue(null);
      const onOpenPr = vi.fn();
      render(
        <RunDetailHeader
          actions={null}
          metrics={metrics}
          mode="done"
          onOpenPr={onOpenPr}
          progressPct={100}
          run={{ ...run, prOutput: { url, additions: 1, deletions: 0 } }}
        />,
      );
      await userEvent.click(screen.getByTestId(RunDetailHeaderTestId.OutputPrLink));
      expect(open).toHaveBeenCalledWith(url, "_blank", "noopener,noreferrer");
      expect(onOpenPr).not.toHaveBeenCalled();
    });

    it("a summary-only run opens the URL derived from the summary", async () => {
      const open = vi.spyOn(window, "open").mockReturnValue(null);
      renderDone({ taskOutcomeSummary: summary });
      await userEvent.click(screen.getByTestId(RunDetailHeaderTestId.OutputPrLink));
      expect(open).toHaveBeenCalledWith(url, "_blank", "noopener,noreferrer");
    });
  });

  it("opens the source PR / issue in place via the callbacks; the result PR in the browser", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const onOpenPr = vi.fn();
    const onOpenIssue = vi.fn();
    render(
      <RunDetailHeader
        actions={null}
        metrics={metrics}
        mode="running"
        onOpenIssue={onOpenIssue}
        onOpenPr={onOpenPr}
        progressPct={0}
        run={{
          ...run,
          projectId: "p1",
          roadmapItemId: "i1",
          sourcePr: {
            kind: "review",
            repo: "a/b",
            number: 3,
            url: "https://github.com/a/b/pull/3",
          },
          prOutput: { url: "https://github.com/a/b/pull/9", additions: 1, deletions: 0 },
        }}
      />,
    );
    await userEvent.click(screen.getByTestId(RunDetailHeaderTestId.SourcePrLink));
    expect(onOpenPr).toHaveBeenLastCalledWith("https://github.com/a/b/pull/3");
    await userEvent.click(screen.getByTestId(RunDetailHeaderTestId.OutputPrLink));
    expect(open).toHaveBeenCalledWith(
      "https://github.com/a/b/pull/9",
      "_blank",
      "noopener,noreferrer",
    );
    expect(onOpenPr).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByTestId(RunDetailHeaderTestId.SourceIssueLink));
    expect(onOpenIssue).toHaveBeenCalledWith("p1", "i1");
    expect(push).not.toHaveBeenCalled();
  });
});
