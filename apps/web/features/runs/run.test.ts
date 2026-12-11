import { describe, expect, it } from "vitest";
import type { Approval } from "@zibby/contracts";
import {
  type RunView,
  approvalForParkedRun,
  approvalForRun,
  findSelectedRun,
  isHandoverableRun,
  isPausableRun,
  isResumableRun,
  isStoppableRun,
  parkedRunsWithoutApproval,
  runOutputHref,
  runTitle,
} from "./run";

const approval = (runId: string, kind: Approval["kind"]): Approval => ({
  id: `appr-${runId}`,
  runId,
  kind,
  skill: "Writer",
  action: "delete",
  detail: "remove files",
  risk: "medium",
  status: "pending",
  requestedAt: "2026-06-12T10:00:00.000Z",
});

const run = (over: Partial<Parameters<typeof approvalForRun>[1]> = {}) => ({
  runId: "writer_123_42",
  kind: "agent" as const,
  status: "awaiting-approval" as const,
  ...over,
});

describe("parked runs needing the operator", () => {
  const parked = (runId: string) =>
    ({ runId, kind: "workflow", status: "parked" }) as unknown as RunView;

  it("a parked workflow run matches an approval on its stage run", () => {
    const queue = [approval("wf_1.cast_2", "workflow-stage")];
    expect(approvalForParkedRun(queue, parked("wf_1"))?.id).toBe("appr-wf_1.cast_2");
    expect(approvalForParkedRun(queue, parked("wf_2"))).toBeUndefined();
  });

  it("lists only parked runs that have no approval, so none is counted twice", () => {
    const queue = [approval("wf_1.cast_2", "workflow-stage")];
    const runs = [
      parked("wf_1"),
      parked("wf_2"),
      { runId: "wf_3", kind: "workflow", status: "running" } as unknown as RunView,
    ];
    expect(parkedRunsWithoutApproval(runs, queue).map((r) => r.runId)).toEqual(["wf_2"]);
  });
});

describe("approvalForRun", () => {
  it("matches an agent run's approval exactly by runId", () => {
    const queue = [approval("writer_123_42", "agent")];
    expect(approvalForRun(queue, run())?.id).toBe("appr-writer_123_42");
  });

  it("matches a parent's sub-run gate by the approvalId the API stamps", () => {
    const queue = [approval("model-3d_2", "workflow-gate")];
    const found = approvalForRun(
      queue,
      run({ runId: "makerworld_1", kind: "workflow", approvalId: "appr-model-3d_2" }),
    );
    expect(found?.id).toBe("appr-model-3d_2");
  });

  it("matches a workflow run's stage approval by prefix", () => {
    // Stage run ids are `${workflowRunId}.${phaseId}_${ts}_${pid}`.
    const queue = [approval("release_1780000000000.build_1780000000123_77", "workflow-stage")];
    const found = approvalForRun(queue, run({ runId: "release_1780000000000", kind: "workflow" }));
    expect(found?.id).toBe("appr-release_1780000000000.build_1780000000123_77");
  });

  it("does not prefix-match a sibling workflow run id", () => {
    // "release_1" must not match a stage of "release_12" — the dot is required.
    const queue = [approval("release_12.build_3_4", "workflow-stage")];
    expect(approvalForRun(queue, run({ runId: "release_1", kind: "workflow" }))).toBeUndefined();
  });

  it("does not prefix-match for agent runs", () => {
    const queue = [approval("writer_123_42.x", "workflow-stage")];
    expect(approvalForRun(queue, run())).toBeUndefined();
  });

  it("matches a post-run PR-inbox gate keyed by the owning task", () => {
    const queue = [approval("task_1", "pr-address-comments")];
    const found = approvalForRun(
      queue,
      run({ runId: "fix_1", kind: "workflow", taskId: "task_1" }),
    );
    expect(found?.id).toBe("appr-task_1");
  });

  it("returns undefined unless the run is awaiting approval", () => {
    const queue = [approval("writer_123_42", "agent")];
    expect(approvalForRun(queue, run({ status: "running" }))).toBeUndefined();
  });

  it("resolves a budget-held task's spend-past-cap override by approvalId", () => {
    // A held dispatch isn't "awaiting-approval" (it hasn't run) but names its override.
    const queue = [approval("spend_cap_1", "task")];
    const found = approvalForRun(
      queue,
      run({ runId: "task_9", kind: "scheduled", status: "held", approvalId: "appr-spend_cap_1" }),
    );
    expect(found?.id).toBe("appr-spend_cap_1");
  });

  it("returns undefined for a held task with no override approval", () => {
    const queue = [approval("spend_cap_1", "task")];
    expect(
      approvalForRun(queue, run({ runId: "task_9", kind: "scheduled", status: "held" })),
    ).toBeUndefined();
  });
});

/** A minimal feed row (the server merge is unit-tested in apps/api task-runs.service.test). */
const mkRun = (over: Partial<RunView> = {}): RunView => ({
  runId: "delivery_1",
  kind: "workflow",
  owner: "delivery",
  status: "running",
  pct: null,
  title: "",
  prompt: "",
  project: "",
  startedAt: "2026-06-13T10:00:00.000Z",
  logBase: null,
  ...over,
});

describe("runTitle (task name, not the phase)", () => {
  it("titles a task-dispatched workflow run with the task name, not 'fáze: X'", () => {
    // A workflow run's prompt is the "fáze: X" progress string; once enriched with
    // its originating task, the headline must be the task's own name.
    const v = mkRun({ prompt: "fáze: write", taskTitle: "Fix the login bug" });
    expect(runTitle(v)).toBe("Fix the login bug");
  });

  it("falls a task-less workflow run back to its workflow id, never the phase", () => {
    expect(runTitle(mkRun({ prompt: "fáze: write" }))).toBe("delivery");
  });

  it("titles an agent run by its prompt when it has no task name", () => {
    expect(runTitle(mkRun({ kind: "agent", owner: "writer", prompt: "do it" }))).toBe("do it");
  });
});

describe("findSelectedRun (selection survives pending → dispatched)", () => {
  const TASK_ID = "task_7";

  it("selects a pending task by its task id (runId === taskId)", () => {
    // A pending task's feed row is keyed by its own task id; the dialog redirects there.
    const pending = mkRun({
      runId: TASK_ID,
      kind: "scheduled",
      status: "pending",
      taskId: TASK_ID,
    });
    expect(findSelectedRun([pending], TASK_ID)?.runId).toBe(TASK_ID);
  });

  it("keeps the same selection once the task dispatches to a run (taskId match)", () => {
    // The pending row is gone; the dispatched run is keyed by its run ref but still
    // carries the task id, so the `?run=<taskId>` selection follows it.
    const dispatched = mkRun({ runId: "writer_99", kind: "agent", taskId: TASK_ID });
    const other = mkRun({ runId: "delivery_2", taskId: "task_other" });
    expect(findSelectedRun([dispatched, other], TASK_ID)?.runId).toBe("writer_99");
  });

  it("falls back to the first row when nothing matches, and null on an empty list", () => {
    const first = mkRun({ runId: "a" });
    expect(findSelectedRun([first, mkRun({ runId: "b" })], "missing")?.runId).toBe("a");
    expect(findSelectedRun([], "x")).toBeNull();
    expect(findSelectedRun([first], null)?.runId).toBe("a");
  });
});

describe("runOutputHref", () => {
  const done = { runId: "r/1", kind: "agent" as const, status: "done" as const };

  it("opens a PR on its git host, even before the run settles", () => {
    const prOutput = { url: "https://gitlab.com/x/-/merge_requests/3", additions: 1, deletions: 0 };
    expect(runOutputHref({ ...done, status: "running", prOutput })).toBe(prOutput.url);
  });

  it("falls back to the url in a legacy PR summary", () => {
    const run = {
      ...done,
      taskOutputKind: "pr" as const,
      taskOutcomeSummary: "PR: https://gh/x/1 ok",
    };
    expect(runOutputHref(run)).toBe("https://gh/x/1");
    expect(runOutputHref({ ...run, taskOutcomeSummary: "no url" })).toBeNull();
  });

  it("opens a vault-note file output in the vault, a project file in the viewer", () => {
    const run = { ...done, taskOutputKind: "file" as const, taskOutcomeSummary: "body" };
    expect(runOutputHref(run, { type: "file", dest: "vault", to: "a b" })).toBe(
      "/knowledge/brain?note=vault%3Aa%20b",
    );
    expect(runOutputHref(run, { type: "file", dest: "project", to: "x.md" })).toBe(
      "/activity/runs/r%2F1/output",
    );
  });

  it("opens a workflow's file artifact in the viewer", () => {
    const wf = { ...done, kind: "workflow" as const };
    expect(runOutputHref({ ...wf, outputArtifactName: "report.md" })).toBe(
      "/activity/runs/r%2F1/output",
    );
    expect(runOutputHref(wf)).toBeNull();
  });

  it("has nothing to open for an unfinished or void run", () => {
    const file = { ...done, taskOutputKind: "file" as const, taskOutcomeSummary: "body" };
    expect(runOutputHref({ ...file, status: "running" })).toBeNull();
    expect(
      runOutputHref({ ...done, taskOutputKind: "void" as const, taskOutcomeSummary: "x" }),
    ).toBeNull();
  });
});

describe("parked workflow actions", () => {
  it("a parked workflow without a parked surface can be re-run and stopped", () => {
    const run = { kind: "workflow", status: "parked" } as const;
    expect(isResumableRun(run)).toBe(true);
    expect(isStoppableRun(run)).toBe(true);
  });

  it("a workflow awaiting approval can be stopped", () => {
    expect(isStoppableRun({ kind: "workflow", status: "awaiting-approval" })).toBe(true);
    // RunnerCore.cancel denies a held agent intent and lands the run interrupted.
    expect(isStoppableRun({ kind: "agent", status: "awaiting-approval" })).toBe(true);
  });

  it("a paused workflow and a limit-paused agent/workflow can be stopped; a limit-paused loop cannot", () => {
    expect(isStoppableRun({ kind: "workflow", status: "paused" })).toBe(true);
    expect(isStoppableRun({ kind: "agent", status: "paused-limit" })).toBe(true);
    expect(isStoppableRun({ kind: "workflow", status: "paused-limit" })).toBe(true);
    expect(isStoppableRun({ kind: "loop", status: "paused-limit" })).toBe(false);
  });

  it("only a workflow with a stage boundary ahead can be paused", () => {
    expect(isPausableRun({ kind: "workflow", status: "running" })).toBe(true);
    expect(isPausableRun({ kind: "workflow", status: "running", pauseRequested: true })).toBe(
      false,
    );
    expect(isPausableRun({ kind: "workflow", status: "awaiting-approval" })).toBe(true);
    expect(isPausableRun({ kind: "agent", status: "running" })).toBe(false);
    expect(isPausableRun({ kind: "workflow", status: "done" })).toBe(false);
  });

  it("hand over: never live; a self-resuming run only when it can be stopped first", () => {
    expect(isHandoverableRun({ kind: "workflow", status: "error" })).toBe(true);
    expect(isHandoverableRun({ kind: "agent", status: "done" })).toBe(true);
    expect(isHandoverableRun({ kind: "workflow", status: "running" })).toBe(false);
    expect(isHandoverableRun({ kind: "workflow", status: "queued" })).toBe(false);
    expect(isHandoverableRun({ kind: "workflow", status: "paused-limit" })).toBe(true);
    expect(isHandoverableRun({ kind: "workflow", status: "parked" })).toBe(true);
    expect(isHandoverableRun({ kind: "loop", status: "paused-limit" })).toBe(false);
    expect(isHandoverableRun({ kind: "loop", status: "parked" })).toBe(false);
  });
});
