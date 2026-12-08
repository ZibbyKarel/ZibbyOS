import { renderWithProviders as render, screen } from "../../../test/render";
import userEvent from "@testing-library/user-event";
import { DiffstatListTestId, FileTreeListTestId } from "@zibby/design-system";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RunView } from "../run";
import { RunOutcomeBadgeTestId } from "./RunOutcomeBadge";
import { RunOutputView, RunOutputViewTestId, runOutputKind } from "./RunOutputView";

const artifacts = vi.hoisted(() => ({ byName: {} as Record<string, string> }));
vi.mock("../queries/useRunArtifactQuery", () => ({
  useRunArtifactQuery: (_id: string, name: string, enabled = true) => ({
    data: enabled && artifacts.byName[name] ? { content: artifacts.byName[name] } : undefined,
  }),
}));
const changesQuery = vi.hoisted(() => vi.fn());
vi.mock("../queries/useTaskRunChangesQuery", () => ({ useTaskRunChangesQuery: changesQuery }));
vi.mock("../queries/useTaskRunFilesQuery", () => ({
  useTaskRunFilesQuery: (_runId: string, enabled: boolean) => ({
    data: enabled
      ? {
          truncated: false,
          entries: [
            { path: "output", kind: "dir", size: 0, modifiedAt: "2026-10-20T10:00:00Z" },
            {
              path: "output/report.md",
              kind: "file",
              size: 2048,
              modifiedAt: "2026-10-20T10:00:00Z",
            },
          ],
        }
      : undefined,
  }),
}));

const base: RunView = {
  runId: "delivery_42",
  kind: "workflow",
  owner: "delivery",
  status: "done",
  pct: null,
  title: "",
  prompt: "",
  project: "",
  startedAt: "2026-10-20T10:00:00Z",
  logBase: null,
};

const prRun: RunView = {
  ...base,
  prOutput: {
    url: "https://github.com/o/r/pull/42",
    additions: 5,
    deletions: 1,
    files: [
      { path: "src/a.ts", additions: 4, deletions: 1 },
      { path: "src/b.ts", additions: 1, deletions: 0 },
    ],
  },
};

describe("runOutputKind", () => {
  it.each<[string, Partial<RunView>, string]>([
    ["prOutput", { prOutput: prRun.prOutput }, "pr"],
    ["pending diffstat", { diffstat: { files: [], additions: 0, deletions: 0 } }, "pr"],
    ["outputArtifactName", { outputArtifactName: "report.md" }, "markdown"],
    ["nothing", {}, "folder"],
  ])("%s", (_, over, kind) => {
    expect(runOutputKind({ ...base, ...over })).toBe(kind);
  });
});

describe("RunOutputView changes", () => {
  const diff = "diff --git a/x.ts b/x.ts\n--- a/x.ts\n+++ b/x.ts\n@@ -1 +1 @@\n-a\n+b\n";
  it("shows the changes section when the run has a diff", () => {
    changesQuery.mockReturnValue({ data: { diff, truncated: false } });
    render(<RunOutputView mode="done" onContinueTask={vi.fn()} run={prRun} />);
    expect(screen.getByTestId(RunOutputViewTestId.Changes)).toHaveTextContent("Změny v tomto běhu");
    expect(screen.queryByTestId(RunOutputViewTestId.ChangesTruncated)).not.toBeInTheDocument();
  });
  it.each([{ diff: "", truncated: false }, undefined])("hides it for %o", (data) => {
    changesQuery.mockReturnValue({ data });
    render(<RunOutputView mode="done" onContinueTask={vi.fn()} run={prRun} />);
    expect(screen.queryByTestId(RunOutputViewTestId.Changes)).not.toBeInTheDocument();
  });
  it("flags a truncated diff", () => {
    changesQuery.mockReturnValue({ data: { diff, truncated: true } });
    render(<RunOutputView mode="done" onContinueTask={vi.fn()} run={prRun} />);
    expect(screen.getByTestId(RunOutputViewTestId.ChangesTruncated)).toBeInTheDocument();
  });
  it("does not fetch for a queued run", () => {
    changesQuery.mockReturnValue({ data: undefined });
    render(
      <RunOutputView
        mode="running"
        onContinueTask={vi.fn()}
        run={{ ...prRun, status: "queued" }}
      />,
    );
    expect(changesQuery).toHaveBeenCalledWith("delivery_42", false);
  });
});

describe("RunOutputView", () => {
  beforeEach(() => changesQuery.mockReturnValue({ data: undefined }));
  it("a done PR run shows the PR number title and one diff row per file", async () => {
    const onContinueTask = vi.fn();
    render(<RunOutputView mode="done" onContinueTask={onContinueTask} run={prRun} />);
    expect(screen.getByTestId(RunOutputViewTestId.Title)).toHaveTextContent("Pull request #42");
    expect(screen.getByTestId(DiffstatListTestId.Root)).toBeInTheDocument();
    expect(screen.getByTestId(`${DiffstatListTestId.Row}-src/a.ts`)).toBeInTheDocument();
    expect(screen.getByTestId(`${DiffstatListTestId.Row}-src/b.ts`)).toBeInTheDocument();
    expect(screen.queryByTestId(RunOutputViewTestId.Pending)).not.toBeInTheDocument();
    await userEvent.click(screen.getByTestId(RunOutputViewTestId.ContinueTask));
    expect(onContinueTask).toHaveBeenCalledOnce();
  });

  it("has no open-PR action (the header result card links the PR)", () => {
    render(<RunOutputView mode="done" onContinueTask={vi.fn()} run={prRun} />);
    expect(screen.queryByTestId(RunOutputViewTestId.Open)).not.toBeInTheDocument();
  });

  it("a running run shows the in-progress pending notice and no continue action", () => {
    render(
      <RunOutputView
        mode="running"
        onContinueTask={vi.fn()}
        run={{ ...base, status: "running" }}
      />,
    );
    expect(screen.getByTestId(RunOutputViewTestId.Pending)).toHaveTextContent(
      "Probíhá · částečný výstup z posledního checkpointu",
    );
    expect(screen.queryByTestId(RunOutputViewTestId.ContinueTask)).not.toBeInTheDocument();
  });

  it("a folder run lists the run folder and OPEN FOLDER calls back", async () => {
    const onOpenFolder = vi.fn();
    render(
      <RunOutputView
        mode="done"
        onContinueTask={vi.fn()}
        onOpenFolder={onOpenFolder}
        run={{ ...base, taskId: "task_7" }}
      />,
    );
    expect(screen.getByTestId(RunOutputViewTestId.Title)).toHaveTextContent("task_7/");
    expect(screen.getByTestId(`${FileTreeListTestId.Row}-output`)).toBeInTheDocument();
    expect(screen.getByTestId(`${FileTreeListTestId.Row}-output/report.md`)).toHaveTextContent(
      "2.0 KB",
    );
    await userEvent.click(screen.getByTestId(RunOutputViewTestId.Open));
    expect(onOpenFolder).toHaveBeenCalledOnce();
  });
});

describe("RunOutputView summary", () => {
  beforeEach(() => {
    artifacts.byName = {};
    changesQuery.mockReturnValue({ data: undefined });
  });

  it("renders the summary body without frontmatter and shows the outcome", () => {
    artifacts.byName["summary.md"] =
      "---\noutcome: needs-decision\npr: null\n---\n\nPick **one** option";
    render(<RunOutputView mode="done" onContinueTask={() => {}} run={base} />);
    const summary = screen.getByTestId(RunOutputViewTestId.Summary);
    expect(summary).toHaveTextContent("Pick one option");
    expect(summary).not.toHaveTextContent("outcome:");
    expect(screen.getByTestId(RunOutcomeBadgeTestId.Root)).toHaveTextContent("Čeká na rozhodnutí");
  });

  it("renders an agent run's summary.md, not the one-line outcome", () => {
    artifacts.byName["summary.md"] =
      "---\nstatus: done\n---\n\n## Summary\n\nFixed the **DNS** record";
    const agent: RunView = { ...base, kind: "agent", taskOutcomeSummary: "Fixed the DNS record" };
    render(<RunOutputView mode="done" onContinueTask={() => {}} run={agent} />);
    expect(screen.getByTestId(RunOutputViewTestId.Summary)).toHaveTextContent(
      "Fixed the DNS record",
    );
    expect(screen.queryByTestId(RunOutcomeBadgeTestId.Root)).not.toBeInTheDocument();
  });

  it("falls back to the one-line outcome when summary.md is only the placeholder", () => {
    artifacts.byName["summary.md"] =
      "---\nstatus: done\n---\n\n## Summary\n\n_No run summary was written._\n";
    const agent: RunView = {
      ...base,
      kind: "agent",
      taskOutputKind: "file",
      taskOutcomeSummary: "Planned 3 steps",
    };
    render(<RunOutputView mode="done" onContinueTask={() => {}} run={agent} />);
    expect(screen.queryByTestId(RunOutputViewTestId.Summary)).not.toBeInTheDocument();
    expect(screen.getByTestId(RunOutputViewTestId.Root)).toHaveTextContent("Planned 3 steps");
  });

  it("falls back to the plain output view when there is no summary (old run)", () => {
    render(<RunOutputView mode="done" onContinueTask={() => {}} run={base} />);
    expect(screen.queryByTestId(RunOutputViewTestId.Summary)).not.toBeInTheDocument();
    expect(screen.getByTestId(RunOutputViewTestId.Root)).toBeInTheDocument();
  });
});
