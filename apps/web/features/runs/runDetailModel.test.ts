import {
  OPERATOR_QUESTION_ACTION,
  type OperatorMessage,
  type TaskRunStatus,
} from "@zibby/contracts";
import { describe, expect, it } from "vitest";
import type { WorkflowRun } from "@zibby/contracts";
import type { RunView } from "./run";
import {
  type RunMode,
  agentBody,
  buildLiveFeed,
  buildRunMetrics,
  buildStageRail,
  buildStageRailWithChildren,
  deriveRunMode,
  pickSelectedRow,
} from "./runDetailModel";

const NOW = Date.parse("2026-10-20T10:10:00Z");

const run = (patch: Partial<RunView>): RunView =>
  ({
    runId: "wf_1",
    kind: "workflow",
    status: "running",
    owner: "delivery",
    pct: null,
    startedAt: "2026-10-20T10:00:00Z",
    ...patch,
  }) as RunView;

describe("deriveRunMode", () => {
  const cases: [TaskRunStatus, RunMode][] = [
    ["scheduled", "waiting"],
    ["queued", "waiting"],
    ["pending", "waiting"],
    ["held", "waiting"],
    ["running", "running"],
    ["awaiting-approval", "approval"],
    ["paused", "paused"],
    ["parked", "parked"],
    ["paused-limit", "limit"],
    ["interrupted", "stopped"],
    ["error", "error"],
    ["done", "done"],
  ];
  it.each(cases)("%s → %s", (status, mode) => {
    expect(deriveRunMode(run({ status }), undefined)).toBe(mode);
  });

  it("held with an approval → approval", () => {
    expect(deriveRunMode(run({ status: "held" }), { action: "budget.override" })).toBe("approval");
  });

  it("awaiting-approval on an operator question → question", () => {
    expect(
      deriveRunMode(run({ status: "awaiting-approval" }), { action: OPERATOR_QUESTION_ACTION }),
    ).toBe("question");
  });

  it("running with a pause request → pausing", () => {
    expect(deriveRunMode(run({ pauseRequested: true }), undefined)).toBe("pausing");
  });
});

const threePhase = run({
  currentStage: "p2",
  currentStageStartedAt: new Date(NOW - 65_000).toISOString(),
  stageRuns: [
    {
      phaseId: "p1",
      runId: "r1",
      attempt: 1,
      status: "done",
      startedAt: "2026-10-20T10:00:00Z",
      finishedAt: "2026-10-20T10:01:42Z",
    },
    { phaseId: "p2", runId: "r2", attempt: 1, status: "error" },
  ],
});
const PHASES = ["p1", "p2", "p3"];

describe("buildStageRail", () => {
  it("times done, live and queued phases", () => {
    const rail = buildStageRail(threePhase, "running", PHASES, NOW);
    expect(rail.map((r) => [r.n, r.name, r.stateKey, r.state, r.meta, r.current])).toEqual([
      ["01", "p1", "done", "done", "01:42", false],
      ["02", "p2", "running", "working", "01:05 · ⇄01", true],
      ["03", "p3", "queued", "idle", "—", false],
    ]);
  });

  it("a skipped phase is a muted skipped row", () => {
    const skipped = run({
      currentStage: "p3",
      stageRuns: [
        { phaseId: "p1", runId: "r1", attempt: 1, status: "done" },
        { phaseId: "p2", runId: "r2", attempt: 1, status: "skipped" },
      ],
    });
    const rail = buildStageRail(skipped, "running", PHASES, NOW);
    expect(rail.map((r) => [r.phaseId, r.stateKey, r.state])).toEqual([
      ["p1", "done", "done"],
      ["p2", "skipped", "idle"],
      ["p3", "running", "working"],
    ]);
  });

  it("an agent run is one row timed from startedAt", () => {
    const rail = buildStageRail(
      run({ kind: "agent", processor: { kind: "agent", id: "a", name: "Kodér" } }),
      "running",
      undefined,
      NOW,
    );
    expect(rail).toMatchObject([{ n: "01", name: "Kodér", stateKey: "running", meta: "10:00" }]);
  });

  it("a loop run has no rail", () => {
    expect(buildStageRail(run({ kind: "loop" }), "running", undefined, NOW)).toEqual([]);
  });
});

describe("rounds", () => {
  it("numbers rounds chronologically, live round last", () => {
    const r = run({
      currentStage: "illustrate",
      status: "running",
      stageRuns: [
        { phaseId: "illustrate", runId: "i1", attempt: 1, status: "done" },
        { phaseId: "produce", runId: "p1", attempt: 1, status: "error" },
        { phaseId: "illustrate", runId: "i2", attempt: 1, status: "done" },
        { phaseId: "produce", runId: "p2", attempt: 2, status: "error" },
      ],
    });
    const row = buildStageRail(r, "running", ["illustrate", "produce"], NOW).find(
      (x) => x.phaseId === "illustrate",
    );
    expect(row?.rounds).toEqual([
      { n: 1, stageRunId: "i1", live: false, state: "done" },
      { n: 2, stageRunId: "i2", live: false, state: "done" },
      { n: 3, stageRunId: "", live: true, state: "working" },
    ]);
  });

  it("a recorded attempt plus the live one give a feed item two rounds, live last", () => {
    const r = run({
      currentStage: "p1",
      stageRuns: [{ phaseId: "p1", runId: "r1", attempt: 1, status: "error" }],
    });
    const agent = buildLiveFeed({
      rail: buildStageRail(r, "running", PHASES, NOW),
      selectedPhaseId: null,
      transcript: "Working.\n",
      messages: [],
      terminal: false,
    }).find((i) => i.kind === "agent");
    expect(agent).toMatchObject({
      rounds: [
        { n: 1, stageRunId: "r1", live: false },
        { n: 2, stageRunId: "", live: true },
      ],
    });
  });

  it("a single-execution phase has one round and the feed item carries it", () => {
    const single = run({
      currentStage: "p2",
      stageRuns: [{ phaseId: "p1", runId: "r1", attempt: 1, status: "done" }],
    });
    const rail = buildStageRail(single, "running", PHASES, NOW);
    const agent = buildLiveFeed({
      rail,
      selectedPhaseId: null,
      transcript: "Working.\n",
      messages: [],
      terminal: false,
    }).find((i) => i.kind === "agent");
    expect(agent).toMatchObject({ rounds: [{ n: 1, stageRunId: "", live: true }] });
    expect(rail.find((x) => x.phaseId === "p3")?.rounds).toEqual([]);
  });
});

describe("buildRunMetrics", () => {
  const value = (metrics: ReturnType<typeof buildRunMetrics>, key: string) =>
    metrics.find((m) => m.key === key)?.value;

  it("progress counts done stages", () => {
    const rail = buildStageRail(threePhase, "running", PHASES, NOW);
    const metrics = buildRunMetrics(threePhase, rail, 3, NOW);
    expect(value(metrics, "progress")).toBe("33%");
    expect(value(metrics, "stage")).toBe("02/03");
    expect(value(metrics, "retries")).toBe("01/03");
    expect(value(metrics, "elapsed")).toBe("10m 0s");
    expect(value(metrics, "cost")).toBe("—");
    expect(metrics).toHaveLength(6);
  });

  it("a done run is 100%", () => {
    const done = run({ status: "done", currentStage: null, stageRuns: threePhase.stageRuns });
    const rail = buildStageRail(done, "done", PHASES, NOW);
    expect(value(buildRunMetrics(done, rail, undefined, NOW), "progress")).toBe("100%");
  });
});

describe("buildLiveFeed", () => {
  const rail = buildStageRail(threePhase, "running", PHASES, NOW);
  const delivered: OperatorMessage = {
    id: "m1",
    text: "use the v2 api",
    to: "p2",
    at: "2026-10-20T10:05:00Z",
    deliveredAt: "2026-10-20T10:08:55Z",
    deliveredPhaseId: "p2",
  };
  const pending: OperatorMessage = {
    id: "m2",
    text: "also add tests",
    to: "p3",
    at: "2026-10-20T10:09:00Z",
  };
  const feed = (terminal: boolean) =>
    buildLiveFeed({
      rail,
      selectedPhaseId: null,
      transcript: "Working on it.\n● Read(file.ts)\n",
      messages: [pending, delivered],
      terminal,
    });

  it("orders dividers, the current agent, delivered then queued messages", () => {
    expect(feed(false).map((i) => `${i.kind}:${"id" in i ? i.id : i.phaseId}`)).toEqual([
      "divider:p1",
      "divider:p2",
      "agent:p2",
      "you:m1",
      "you:m2",
    ]);
    expect(feed(false).at(-1)).toMatchObject({ delivery: "queued" });
    expect(feed(false).find((i) => i.kind === "you" && i.id === "m1")).toMatchObject({
      delivery: "delivered",
      deliveredPhaseId: "p2",
    });
  });

  it("an undelivered message reads NOT DELIVERED once the run is terminal", () => {
    expect(feed(true).at(-1)).toMatchObject({ id: "m2", delivery: "undelivered" });
  });

  it("splits the transcript into markdown and tool lines", () => {
    expect(feed(false).find((i) => i.kind === "agent")).toMatchObject({
      blocks: [
        { kind: "text", markdown: "Working on it." },
        { kind: "tools", lines: [{ id: "p2-0", ts: "01", text: "Read(file.ts)" }] },
      ],
      live: true,
    });
  });

  it("renders a tool phase's log as raw rows, errors flagged", () => {
    const agent = buildLiveFeed({
      rail,
      selectedPhaseId: null,
      messages: [],
      terminal: false,
      toolPhaseIds: new Set(["p2"]),
      transcript:
        "produce: round 1/3: generating 2 image(s): p01, p02 [mock/mock]\r 50%|█| 2/4\nproduce: p01 attempt 1 rejected: too-gray\nproduct-factory: fal 500\n",
    }).find((i) => i.kind === "agent");
    expect(agent).toMatchObject({
      blocks: [
        {
          kind: "tools",
          lines: [
            { id: "p2-0", ts: "01", text: " 50%|█| 2/4" },
            {
              id: "p2-1",
              ts: "02",
              text: "produce: p01 attempt 1 rejected: too-gray",
              state: "error",
            },
            { id: "p2-2", ts: "03", text: "product-factory: fal 500", state: "error" },
          ],
        },
      ],
    });
  });

  it("a tqdm-only live tool log still shows rows", () => {
    const agent = buildLiveFeed({
      rail,
      selectedPhaseId: null,
      messages: [],
      terminal: false,
      toolPhaseIds: new Set(["p2"]),
      transcript: "\r 25%|▎| 1/4\r 50%|█| 2/4",
    }).find((i) => i.kind === "agent");
    expect(agent).toMatchObject({ blocks: [{ kind: "tools", lines: [{ text: " 50%|█| 2/4" }] }] });
  });

  it("keeps tool calls in place between the agent's text, batching consecutive calls", () => {
    const { blocks } = agentBody(
      "p",
      "Intro\n● Read(a)\n● Bash(b)\n▶ model\n● Grep(x)\nMiddle\n● Write(c)\n  ⎿ ok\nEnd\n",
      false,
    );
    expect(blocks).toEqual([
      { kind: "text", markdown: "Intro" },
      {
        kind: "tools",
        lines: [
          { id: "p-0", ts: "01", text: "Read(a)" },
          { id: "p-1", ts: "02", text: "Bash(b)" },
          { id: "p-2", ts: "03", text: "Grep(x)" },
        ],
      },
      { kind: "text", markdown: "Middle" },
      { kind: "tools", lines: [{ id: "p-3", ts: "04", text: "Write(c) →   ⎿ ok" }] },
      { kind: "text", markdown: "End" },
    ]);
  });

  it("puts gate lines into the tools block, flagging only denied ones", () => {
    const { blocks } = agentBody("p", "Hi\n● Read a\n  ⎿ ok\n⛨ gate read a → allowed\nBye", false);
    expect(blocks).toEqual([
      { kind: "text", markdown: "Hi" },
      {
        kind: "tools",
        lines: [
          { id: "p-0", ts: "01", text: "Read a →   ⎿ ok" },
          { id: "p-1", ts: "02", text: "⛨ gate read a → allowed" },
        ],
      },
      { kind: "text", markdown: "Bye" },
    ]);
    const denied = agentBody("p", "⛨ gate write x → denied: outside worktree", false).blocks;
    expect(denied).toMatchObject([{ kind: "tools", lines: [{ state: "error" }] }]);
    const fixture =
      '⛨ gate shell gh run view 48274164011 --repo shoptet/cms4 --log-failed 2>&1 | grep -v -E "^\\s*$" | grep -i -E "fail|error|✘|FAIL|Exception|assert" | head -40 → allowed';
    const [b] = agentBody("p", fixture, false).blocks;
    expect(b).toMatchObject({ kind: "tools" });
    expect(b?.kind === "tools" && b.lines[0]).not.toHaveProperty("state");
  });

  it("a blank tool log on a finished phase yields no agent item", () => {
    expect(
      buildLiveFeed({
        rail,
        selectedPhaseId: "p1",
        messages: [],
        terminal: false,
        toolPhaseIds: new Set(["p1"]),
        transcript: "  \n",
      }).some((i) => i.kind === "agent"),
    ).toBe(false);
  });
});

describe("sub-run phases in the rail", () => {
  const stage = (phaseId: string, status: "done" | "running", childRunId?: string) => ({
    phaseId,
    runId: `${phaseId}_1`,
    attempt: 1,
    status,
    ...(childRunId && { childRunId }),
  });
  const child = run({
    runId: "child_1",
    owner: "coloring-book",
    status: "running",
    currentStage: "plan",
    stageRuns: [stage("concept", "done")],
  });
  const parent = run({
    status: "running",
    currentStage: "generate",
    stageRuns: [stage("research", "done")],
    pendingChild: { phaseId: "generate", childRunId: "child_1" },
  });
  const childOf = (id: string) => (id === "child_1" ? { run: child } : undefined);

  it("nests the pending child's phases under the parent phase that spawned it", () => {
    const rail = buildStageRailWithChildren(parent, "running", undefined, NOW, childOf);
    expect(rail.map((r) => r.phaseId)).toEqual([
      "research",
      "generate",
      "child_1/concept",
      "child_1/plan",
    ]);
    expect(rail[2]?.sub).toEqual({
      runId: "child_1",
      owner: "coloring-book",
      phaseId: "concept",
      parentPhaseId: "generate",
    });
    expect(rail.filter((r) => r.current).map((r) => r.phaseId)).toEqual(["generate"]);
  });

  it("falls back to the plain rail while the child is not loaded", () => {
    const rail = buildStageRailWithChildren(parent, "running", undefined, NOW, () => undefined);
    expect(rail.map((r) => r.phaseId)).toEqual(["research", "generate"]);
  });

  it("the parent phase's log follows the child's running phase", () => {
    const rail = buildStageRailWithChildren(parent, "running", undefined, NOW, childOf);
    expect(pickSelectedRow(rail, null)?.phaseId).toBe("child_1/plan");
    expect(pickSelectedRow(rail, "research")?.phaseId).toBe("research");
    expect(pickSelectedRow(rail, "child_1/concept")?.sub?.phaseId).toBe("concept");
  });
});

describe("parallel stage branches in the rail", () => {
  const joined = {
    phaseId: "publish",
    runId: "publish_1",
    attempt: 1,
    status: "done" as const,
    branches: [
      {
        id: "kdp",
        workflow: "kdp-publish",
        childRunId: "c1",
        status: "done" as const,
        costUsd: 0.4,
      },
      { id: "mw", workflow: "mw-publish", childRunId: "c2", status: "failed" as const },
    ],
  };

  it("reads live branches from pendingBranches while the parent waits", () => {
    const pendingBranches: WorkflowRun["pendingBranches"] = {
      phaseId: "publish",
      attempt: 1,
      stageDir: "/s",
      handoffSource: null,
      startedAt: new Date(NOW).toISOString(),
      branches: [
        { id: "kdp", workflow: "kdp-publish", childRunId: "c1", produces: "kdp.md" },
        { id: "mw", workflow: "mw-publish", produces: "mw.md" },
      ],
    };
    // The task-run projection carries `pendingBranches` beside `pendingChild`.
    const live = {
      ...run({ status: "running", currentStage: "publish", stageRuns: [] }),
      pendingBranches,
    };
    const r: RunView = live;
    const row = buildStageRail(r, "running", undefined, NOW).find((x) => x.phaseId === "publish");
    expect(row?.branches).toEqual([
      { id: "kdp", workflow: "kdp-publish", childRunId: "c1", status: "running" },
      { id: "mw", workflow: "mw-publish", status: "queued" },
    ]);
  });

  it("reads joined branches from the StageRun once the phase is done", () => {
    const r = run({ status: "done", currentStage: null, stageRuns: [joined] });
    const row = buildStageRail(r, "done", undefined, NOW)[0];
    expect(row?.branches?.map((b) => [b.id, b.status, b.costUsd, b.childRunId])).toEqual([
      ["kdp", "done", 0.4, "c1"],
      ["mw", "failed", undefined, "c2"],
    ]);
  });

  it("leaves a plain stage without branches", () => {
    const r = run({
      status: "done",
      currentStage: null,
      stageRuns: [{ phaseId: "a", runId: "a_1", attempt: 1, status: "done" }],
    });
    expect(buildStageRail(r, "done", undefined, NOW)[0]?.branches).toBeUndefined();
  });
});
