import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  type AgentRun,
  NO_ACTION_OVERRIDES,
  type ScheduledTask,
  type TaskOutput,
  type Workspace,
} from "@zibby/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AutonomyService } from "../autonomy/autonomy.service";
import { GateRulesStorageService } from "../gate-rules/gate-rules.storage.service";
import { GateEvaluatorService } from "../gates/gate-evaluator.service";
import { PolicyStorageService } from "../gates/policy.storage.service";
import { DuplicateNoteError } from "../memory/vault.service";
import { ScheduledTasksStorageService } from "./scheduled-tasks.storage.service";
import {
  PR_REBASE_ARTIFACT,
  PR_REVIEW_ARTIFACT,
  TaskOutputService,
  isAutoPushAddressComments,
  isAutoPushFixCi,
  isAutoPushPrRebase,
  parseCiTriageVerdict,
  parsePrDescription,
  parseThreadOutcomes,
  parseThreadReplies,
  suggestReviewEvent,
  threadsMarkedDone,
} from "./task-output.service";

/**
 * The directed-task output gate: an agent/orchestrator task's `file`/`pr` sink. The
 * workflow route reuses the workflow runner's own gate (covered there); this is the
 * scheduler-layer counterpart for runs that have no durable park of their own.
 */
describe("parsePrDescription", () => {
  it("reads `# title` + body, rejects anything else", () => {
    expect(parsePrDescription("# T\n\n## Why\nx\n")).toEqual({ title: "T", body: "## Why\nx" });
    expect(parsePrDescription(undefined)).toBeUndefined();
    expect(parsePrDescription("no heading")).toBeUndefined();
    expect(parsePrDescription("# only title\n")).toBeUndefined();
  });
});

describe("TaskOutputService", () => {
  let dir: string;
  let storage: ScheduledTasksStorageService;
  let workspace: {
    checkpoint: ReturnType<typeof vi.fn>;
    commitLog: ReturnType<typeof vi.fn>;
    diffstat: ReturnType<typeof vi.fn>;
    diffStats: ReturnType<typeof vi.fn>;
    openPr: ReturnType<typeof vi.fn>;
    rebaseFacts: ReturnType<typeof vi.fn>;
    pushFastForward: ReturnType<typeof vi.fn>;
  };
  let vault: { createNote: ReturnType<typeof vi.fn>; updateNote: ReturnType<typeof vi.fn> };
  let approvals: {
    register: ReturnType<typeof vi.fn>;
    requestApproval: ReturnType<typeof vi.fn>;
    approve: ReturnType<typeof vi.fn>;
  };
  let projects: { get: ReturnType<typeof vi.fn> };
  let service: TaskOutputService;

  const fakeLogger = {
    child: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
  };

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(tmpdir(), "zibby-task-output-"));
    storage = new ScheduledTasksStorageService(path.join(dir, "tasks"));
    await storage.onModuleInit();
    workspace = {
      checkpoint: vi.fn(async () => ({ sha: "abc1234" })),
      commitLog: vi.fn(async () => "abc1234 do the work"),
      diffstat: vi.fn(async () => "1 file changed, 2 insertions(+)"),
      diffStats: vi.fn(async () => ({ additions: 2, deletions: 0 })),
      openPr: vi.fn(async () => ({ url: "https://example/pr/1" })),
      rebaseFacts: vi.fn(async () => ({
        sha: "f".repeat(40),
        log: "fff0001 feat: thing",
        stat: " a.ts | 2 +-",
      })),
      pushFastForward: vi.fn(async () => "pushed"),
    };
    vault = { createNote: vi.fn(async () => ({})), updateNote: vi.fn(async () => ({})) };
    approvals = {
      register: vi.fn(),
      requestApproval: vi.fn(async () => ({ id: "appr_1" })),
      approve: vi.fn(async () => ({})),
    };
    projects = { get: vi.fn(async () => ({ id: "p1", name: "Repo", path: "/repo" })) };

    service = new TaskOutputService(
      storage,
      workspace as never,
      vault as never,
      approvals as never,
      projects as never,
      { record: vi.fn() } as never,
      fakeLogger as never,
    );
    service.onModuleInit();
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });

  const WS: Workspace = { branch: "zibby/run-1-writer", path: "", baseRef: "HEAD" };

  function run(workspacePath: string | null): AgentRun {
    return {
      runId: "run_1",
      kind: undefined as never,
      agentId: "writer",
      title: "",
      prompt: "",
      project: "",
      files: [],
      status: "done",
      startedAt: new Date().toISOString(),
      ...(workspacePath !== null ? { workspace: { ...WS, path: workspacePath } } : {}),
    } as unknown as AgentRun;
  }

  async function seed(
    output: TaskOutput,
    projectId = "p1",
    extra: { prBaseBranch?: string } = {},
  ): Promise<ScheduledTask> {
    return storage.createDispatched(
      "task_1",
      { text: "do it", output, ...extra },
      "run_1",
      { kind: "agent", id: "writer", name: "Writer" },
      Date.now(),
      projectId,
    );
  }

  it("registers the task-output approval runner on init", () => {
    expect(approvals.register).toHaveBeenCalledWith("task-output", expect.anything());
  });

  it("inherit (no output) and void never run a sink", async () => {
    const inherit = await storage.createDispatched(
      "t_inherit",
      { text: "x" },
      "run_1",
      { kind: "agent", id: "writer", name: "Writer" },
      Date.now(),
    );
    expect(await service.handleTerminal(inherit, run("/wt"), "done")).toBeNull();

    const voided = await seed({ type: "void" });
    expect(await service.handleTerminal(voided, run("/wt"), "done")).toBeNull();
    expect(approvals.requestApproval).not.toHaveBeenCalled();
    expect(vault.createNote).not.toHaveBeenCalled();
  });

  it("file → vault writes a knowledge note (and updates on duplicate)", async () => {
    const task = await seed({ type: "file", dest: "vault", to: "reports/x.md" });
    const delivered = await service.handleTerminal(task, run("/wt"), "the summary");
    expect(delivered).toBeNull(); // Tier-1, delivered inline, no augmented outcome
    expect(vault.createNote).toHaveBeenCalledWith(
      expect.objectContaining({ id: "reports/x.md", tier: "knowledge" }),
    );

    vault.createNote.mockRejectedValueOnce(new DuplicateNoteError("reports/x.md"));
    await service.handleTerminal(task, run("/wt"), "the summary");
    expect(vault.updateNote).toHaveBeenCalledWith(
      "reports/x.md",
      expect.objectContaining({ body: expect.any(String) }),
    );
  });

  it("file → project writes into the run worktree", async () => {
    const wt = path.join(dir, "wt");
    await fs.mkdir(wt, { recursive: true });
    const task = await seed({ type: "file", dest: "project", to: "out/result.md" });
    const delivered = await service.handleTerminal(task, run(wt), "summary body");
    expect(delivered).toBeNull();
    const written = await fs.readFile(path.join(wt, "out/result.md"), "utf8");
    expect(written).toContain("summary body");
  });

  it("pr opens the PR immediately after committing the branch (Tier-2, no gate)", async () => {
    const task = await seed({ type: "pr" });
    const delivery = await service.handleTerminal(task, run("/wt"), "did the work");
    expect(workspace.checkpoint).toHaveBeenCalled(); // system-owned commit (commit ≠ push)
    expect(workspace.openPr).toHaveBeenCalledWith({
      cwd: "/repo", // pushed from the repo dir, not the worktree
      branch: "zibby/run-1-writer",
      title: "did the work",
      body: "did the work",
      draft: false, // NS2 F0b — no prOpenMode on the seeded project → ready (default)
      origin: { taskId: "task_1" },
    });
    expect(approvals.requestApproval).not.toHaveBeenCalled(); // no gate anymore
    expect(delivery).toMatchObject({
      summary: "PR otevřen: https://example/pr/1",
      pr: { url: "https://example/pr/1", additions: 2, deletions: 0 },
    });
    const stored = await storage.get("task_1");
    expect(stored.status).toBe("dispatched"); // never parks at awaiting-output
  });

  it("pr: title and checkpoint get the one-line excerpt, the body and file sink get the full prose", async () => {
    const task = await seed({ type: "pr" });
    await service.handleTerminal(
      task,
      run("/wt"),
      "Fixed the DNS record.",
      "Fixed it.\n\n- detail",
    );
    expect(workspace.checkpoint).toHaveBeenCalledWith(
      expect.objectContaining({ summary: "Fixed the DNS record." }),
    );
    expect(workspace.openPr).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Fixed the DNS record.", body: "Fixed it.\n\n- detail" }),
    );
    const wt = path.join(dir, "wt2");
    await fs.mkdir(wt, { recursive: true });
    const file = await seed({ type: "file", dest: "project", to: "r.md" });
    await service.handleTerminal(file, run(wt), "one line", "FULL PROSE");
    expect(await fs.readFile(path.join(wt, "r.md"), "utf8")).toContain("FULL PROSE");
  });

  it("pr threads the project's prOpenMode: draft into openPr (NS2 F0b)", async () => {
    projects.get.mockResolvedValueOnce({
      id: "p1",
      name: "Repo",
      path: "/repo",
      prOpenMode: "draft",
    });
    const task = await seed({ type: "pr" });
    await service.handleTerminal(task, run("/wt"), "did the work");
    expect(workspace.openPr).toHaveBeenCalledWith(
      expect.objectContaining({ cwd: "/repo", draft: true }),
    );
  });

  describe("stacked PR base (todo-1)", () => {
    beforeEach(() => {
      projects.get.mockResolvedValue({
        id: "p1",
        name: "Repo",
        path: "/repo",
        baseBranch: "develop",
      });
    });

    it("opens the PR against task.prBaseBranch", async () => {
      const task = await seed({ type: "pr" }, "p1", { prBaseBranch: "zibby/run-a" });
      await service.handleTerminal(task, run("/wt"), "did the work");
      expect(workspace.openPr).toHaveBeenCalledTimes(1);
      expect(workspace.openPr).toHaveBeenCalledWith(
        expect.objectContaining({ baseBranch: "zibby/run-a" }),
      );
    });

    it("retries once against the project base when the stacked open fails", async () => {
      workspace.openPr.mockResolvedValueOnce(null);
      workspace.openPr.mockResolvedValueOnce({ url: "https://example/pr/2" });
      const task = await seed({ type: "pr" }, "p1", { prBaseBranch: "zibby/run-a" });
      const delivery = await service.handleTerminal(task, run("/wt"), "did the work");
      expect(workspace.openPr).toHaveBeenCalledTimes(2);
      expect(workspace.openPr.mock.calls[1]?.[0]).toMatchObject({ baseBranch: "develop" });
      expect(delivery?.pr?.url).toBe("https://example/pr/2");
    });

    it("does not retry without prBaseBranch", async () => {
      workspace.openPr.mockResolvedValueOnce(null);
      const task = await seed({ type: "pr" });
      await service.handleTerminal(task, run("/wt"), "did the work");
      expect(workspace.openPr).toHaveBeenCalledTimes(1);
    });

    it("records the head branch on the PR outcome", async () => {
      const task = await seed({ type: "pr" });
      const delivery = await service.handleTerminal(task, run("/wt"), "did the work");
      expect(delivery?.pr?.branch).toBe(WS.branch);
    });
  });

  it("pr push failure is soft — a note-only delivery, no structured pr", async () => {
    workspace.openPr.mockResolvedValueOnce(null);
    const task = await seed({ type: "pr" });
    const delivery = await service.handleTerminal(task, run("/wt"), "did the work");
    expect(delivery?.pr).toBeUndefined();
    expect(delivery?.summary).toContain("selhal");
  });

  it("pr is a soft no-op when the branch has no commits", async () => {
    workspace.commitLog.mockResolvedValueOnce("");
    const task = await seed({ type: "pr" });
    const delivery = await service.handleTerminal(task, run("/wt"), "nothing committed");
    expect(delivery).toBeNull();
    expect(workspace.openPr).not.toHaveBeenCalled();
    expect((await storage.get("task_1")).status).toBe("dispatched");
  });

  it("pr is a soft no-op when the run has no worktree", async () => {
    const task = await seed({ type: "pr" });
    expect(await service.handleTerminal(task, run(null), "no worktree")).toBeNull();
    expect(workspace.openPr).not.toHaveBeenCalled();
  });

  it("resolve(approved) opens the PR from the repo + branch, then finishes done", async () => {
    await seed({ type: "pr" });
    await storage.markAwaitingOutput("task_1", {
      branch: "zibby/run-1-writer",
      repoPath: "/repo",
      approvalId: "appr_1",
      title: "Ship it",
      body: "body text",
    });
    await service.resolve("task_1", "approved");
    expect(workspace.openPr).toHaveBeenCalledWith({
      cwd: "/repo",
      branch: "zibby/run-1-writer",
      title: "Ship it",
      body: "body text",
      origin: { taskId: "task_1" },
    });
    const stored = await storage.get("task_1");
    expect(stored.status).toBe("dispatched");
    expect(stored.pendingOutput).toBeUndefined();
    expect(stored.outcome?.status).toBe("done");
    expect(stored.outcome?.summary).toContain("https://example/pr/1");
  });

  it("resolve(rejected) leaves the branch without a PR but still finishes done", async () => {
    await seed({ type: "pr" });
    await storage.markAwaitingOutput("task_1", {
      branch: "zibby/run-1-writer",
      repoPath: "/repo",
      approvalId: "appr_1",
      title: "Ship it",
      body: "body text",
    });
    await service.resolve("task_1", "rejected");
    expect(workspace.openPr).not.toHaveBeenCalled();
    const stored = await storage.get("task_1");
    expect(stored.status).toBe("dispatched");
    expect(stored.outcome?.status).toBe("done");
  });

  it("resolve is a no-op for a task not awaiting output", async () => {
    await seed({ type: "pr" }); // status dispatched, not awaiting-output
    await service.resolve("task_1", "approved");
    expect(workspace.openPr).not.toHaveBeenCalled();
  });

  describe("suggestReviewEvent (todo-10)", () => {
    it.each([
      ["Critical: null deref at a.ts:3", "REQUEST_CHANGES"],
      ["Looks solid overall.\n\nMinor: rename x at b.ts:9", "REQUEST_CHANGES"],
      ["- **Important:** missing await at c.ts:1", "REQUEST_CHANGES"],
      ["**Critical**: leaks the token", "REQUEST_CHANGES"],
      ["1. **Critical:** null deref at a.ts:3", "REQUEST_CHANGES"],
      ["Summary.\n\n2) Minor: rename x at b.ts:9", "REQUEST_CHANGES"],
      ["3. Important: missing await", "REQUEST_CHANGES"],
      ["Sum.\n\n### a.ts:1 (Minor)\nx", "REQUEST_CHANGES"],
      ["Sum.\n\n### a.ts:1 (important)\nx", "REQUEST_CHANGES"],
      ["Looks good.", "APPROVE"],
      ["No findings — looks good to merge.", "APPROVE"],
      ["No critical issues found.", "APPROVE"],
      ["Uses the Minor: label convention mid-line only.", "APPROVE"],
      ["", "APPROVE"],
    ])("%j → %s", (body, expected) => {
      expect(suggestReviewEvent(body)).toBe(expected);
    });
  });

  describe("pr address comments (PR inbox redesign)", () => {
    const A = "a".repeat(40);
    const B = "b".repeat(40);
    async function seed(): Promise<ScheduledTask> {
      const task = await storage.createDispatched(
        "t_fix",
        { text: "address it" },
        "pr-address-comments_1",
        { kind: "workflow", id: "pr-address-comments", name: "pr-address-comments" },
        Date.now(),
        "p1",
      );
      return storage.setPrAddressComments(task.id, () => ({
        repo: "acme/app",
        number: 7,
        url: "https://github.com/acme/app/pull/7",
        head: "feat",
        base: "main",
        headSha: A,
        state: "running",
      }));
    }
    beforeEach(() => {
      workspace.rebaseFacts.mockResolvedValue({ sha: B, log: "b1 fix", stat: " a.ts | 2 +-" });
    });

    it("only an exact `Addressed: all` first line auto-pushes", () => {
      expect(isAutoPushAddressComments("Addressed: all\n- done")).toBe(true);
      expect(isAutoPushAddressComments("addressed:  ALL ")).toBe(true);
      expect(isAutoPushAddressComments("Addressed: all but one")).toBe(false);
      expect(isAutoPushAddressComments("Done.\nAddressed: all")).toBe(false);
    });

    it("Addressed: all → recorded and approved on the spot (Tier-2)", async () => {
      const task = await seed();
      const delivered = await service.parkPrAddressComments(
        task,
        "Addressed: all\n\n- a.ts:3 done",
        "/wt",
      );
      expect(workspace.rebaseFacts).toHaveBeenCalledWith({ cwd: "/wt", base: "main", headSha: A });
      expect(approvals.requestApproval).toHaveBeenCalledWith(
        expect.objectContaining({
          runId: "t_fix",
          kind: "pr-address-comments",
          action: "git.push",
          risk: "medium",
          sourceUrl: "https://github.com/acme/app/pull/7",
        }),
      );
      const { detail } = approvals.requestApproval.mock.calls[0]?.[0] as { detail: string };
      expect(detail).toContain("## Verified by ZIBBY");
      expect(detail).toContain(`HEAD ${B}`);
      expect(approvals.approve).toHaveBeenCalledWith("appr_1");
      expect((await storage.get("t_fix")).prAddressComments).toMatchObject({
        state: "awaiting-approval",
        worktree: "/wt",
        fixedSha: B,
        approvalId: "appr_1",
      });
      expect(delivered.summary).toMatch(/acme\/app#7: opravy pushnuty/);
    });

    it.each(["Addressed: partial", "Addressed: checks failed", "Done.\nAddressed: all"])(
      "%j → pending Tier-3 approval, nothing pushed",
      async (report) => {
        const task = await seed();
        const delivered = await service.parkPrAddressComments(task, report, "/wt");
        expect(approvals.requestApproval).toHaveBeenCalledWith(
          expect.objectContaining({ risk: "high" }),
        );
        expect(approvals.approve).not.toHaveBeenCalled();
        expect(delivered.summary).toMatch(/čeká na schválení/);
      },
    );

    it("no new commits (HEAD is still the clicked head) → failed, no approval", async () => {
      workspace.rebaseFacts.mockResolvedValue({ sha: A, log: "", stat: "" });
      const task = await seed();
      await service.parkPrAddressComments(task, "Addressed: partial", "/wt");
      expect(approvals.requestApproval).not.toHaveBeenCalled();
      expect((await storage.get("t_fix")).prAddressComments).toMatchObject({
        state: "failed",
        note: "no new commits",
      });
    });

    it("an unreadable worktree → failed, no approval (fail closed)", async () => {
      workspace.rebaseFacts.mockRejectedValue(new Error("not a git repository"));
      const task = await seed();
      await service.parkPrAddressComments(task, "Addressed: all", "/wt");
      expect(approvals.requestApproval).not.toHaveBeenCalled();
      expect((await storage.get("t_fix")).prAddressComments?.state).toBe("failed");
    });

    it.each([
      ["", "/wt", "no zibby-pr-address-comments.md"],
      ["Addressed: all", undefined, "no worktree"],
    ])("report %j / worktree %j → failed (%s)", async (raw, wt, note) => {
      const task = await seed();
      await service.parkPrAddressComments(task, raw, wt);
      expect(approvals.requestApproval).not.toHaveBeenCalled();
      expect((await storage.get("t_fix")).prAddressComments).toMatchObject({
        state: "failed",
        note,
      });
    });

    it("recognises followup outcomes and keeps followUp on replies", () => {
      const report =
        "Addressed: partial\nthread: PRRT_a\nfollowup: ticket for X, PR author takes it\nthread: PRRT_b\ndone in abc1234";
      expect(parseThreadOutcomes(report)).toEqual([
        { threadId: "PRRT_a", kind: "followup", note: "ticket for X, PR author takes it" },
        { threadId: "PRRT_b", kind: "done", note: "abc1234" },
      ]);
      expect(threadsMarkedDone(report)).toEqual(new Set(["PRRT_a", "PRRT_b"]));
      expect(
        parseThreadReplies(
          JSON.stringify([{ threadId: "PRRT_a", body: "ok {{ISSUE}}", followUp: " brief " }]),
        ),
      ).toEqual([{ threadId: "PRRT_a", body: "ok {{ISSUE}}", followUp: "brief" }]);
    });

    it("parses the reply file leniently: drops malformed entries, keeps the rest, caps at 50", () => {
      expect(parseThreadReplies(undefined)).toEqual([]);
      expect(parseThreadReplies("not json")).toEqual([]);
      expect(parseThreadReplies('{"threadId":"PRRT_a","body":"x"}')).toEqual([]);
      expect(
        parseThreadReplies(
          JSON.stringify([
            { threadId: "PRRT_a", body: "Good catch, fixed in abc1234." },
            { threadId: "IC_b", body: "x" },
            { threadId: "PRRT_c", body: "" },
            { threadId: "PRRT_d", body: "x".repeat(501) },
            { threadId: "PRRT_e", body: "ok", extra: true },
            { threadId: "PRRT_a", body: "dup" },
          ]),
        ),
      ).toEqual([
        { threadId: "PRRT_a", body: "Good catch, fixed in abc1234." },
        { threadId: "PRRT_c", body: "" },
      ]);
      expect(
        parseThreadReplies(
          JSON.stringify([
            { threadId: "PRRT_a", body: "Fixed.", resolve: true },
            { threadId: "PRRT_b", body: "Fixed.", resolve: "yes" },
          ]),
        ),
      ).toEqual([{ threadId: "PRRT_a", body: "Fixed.", resolve: true }]);
      const many = Array.from({ length: 60 }, (_, i) => ({ threadId: `PRRT_${i}`, body: "ok" }));
      expect(parseThreadReplies(JSON.stringify(many))).toHaveLength(50);
    });

    it("parseThreadOutcomes reads the real cms4#45851 report shape", () => {
      const report = [
        "Addressed: partial",
        "",
        "## Threads",
        "",
        "thread: PRRT_kwDOKnFCc86u2edZ",
        "cms/.../AddonStatisticsService.php:35",
        "Request: replace ... (non-blocking suggestion).",
        "skipped: the reviewer marked it non-blocking ...",
        "",
        "thread: PRRT_kwDOKnFCc86u2fJY",
        "tests/.../AddonUsabilityControllerTest.php:84",
        "Request: add a case ...",
        "done in f4d0a6d4f17",
        "",
        "thread: PRRT_kwDOKnFCc86u2mzw",
        "frontend/.../StatisticsSubTabs.tsx:5",
        "Request (blocking): wrap the comment",
        "done in 8c18a95f758 and c6f993cd839",
        "",
        "thread: PRRT_q",
        "question: was dropping the language requirement intended?",
        "",
        "thread: PRRT_n",
        "just some text",
      ].join("\n");
      expect(parseThreadOutcomes(report)).toEqual([
        {
          threadId: "PRRT_kwDOKnFCc86u2edZ",
          kind: "skipped",
          note: "the reviewer marked it non-blocking ...",
        },
        { threadId: "PRRT_kwDOKnFCc86u2fJY", kind: "done", note: "f4d0a6d4f17" },
        {
          threadId: "PRRT_kwDOKnFCc86u2mzw",
          kind: "done",
          note: "8c18a95f758 and c6f993cd839",
        },
        {
          threadId: "PRRT_q",
          kind: "question",
          note: "was dropping the language requirement intended?",
        },
        { threadId: "PRRT_n", kind: "skipped", note: "unreadable report line" },
      ]);
      expect(parseThreadOutcomes(undefined)).toEqual([]);
    });

    it("parseThreadOutcomes accepts an `Outcome:` label before the verdict", () => {
      const report = [
        "thread: PRRT_a",
        "a.php:1",
        "Request (x): do it",
        "Outcome: done in d6ae5be8a01 (chose the exemption)",
        "",
        "thread: PRRT_b",
        "**Outcome:** skipped: not needed",
        "",
        "thread: PRRT_c",
        "Outcome: question: intended?",
      ].join("\n");
      expect(parseThreadOutcomes(report).map((o) => [o.threadId, o.kind])).toEqual([
        ["PRRT_a", "done"],
        ["PRRT_b", "skipped"],
        ["PRRT_c", "question"],
      ]);
    });

    it("a question block is not misread when its Request line mentions done in", () => {
      expect(
        parseThreadOutcomes(
          "thread: PRRT_q\nRequest: was this done in abc1234? skipped: maybe\nquestion: why?",
        ),
      ).toEqual([{ threadId: "PRRT_q", kind: "question", note: "why?" }]);
    });

    it("Addressed: all with a question thread never auto-pushes", async () => {
      const task = await seed();
      await service.parkPrAddressComments(
        task,
        "Addressed: all\nthread: PRRT_q\nquestion: intended?",
        "/wt",
      );
      expect(approvals.approve).not.toHaveBeenCalled();
      expect(approvals.requestApproval).toHaveBeenCalledWith(
        expect.objectContaining({ risk: "high" }),
      );
    });

    it("todo-16 — an AUTO-started run's `Addressed: all` parks the push, never approves it", async () => {
      const task = await seed();
      const auto = await storage.setPrAddressComments(task.id, (c) =>
        c ? { ...c, auto: true } : c,
      );
      const delivered = await service.parkPrAddressComments(
        auto,
        "Addressed: all\n\n- a.ts:3 done",
        "/wt",
      );
      expect(approvals.requestApproval).toHaveBeenCalledWith(
        expect.objectContaining({ kind: "pr-address-comments", action: "git.push", risk: "high" }),
      );
      const { detail } = approvals.requestApproval.mock.calls[0]?.[0] as { detail: string };
      expect(detail).not.toContain("authorised by the click");
      expect(approvals.approve).not.toHaveBeenCalled();
      expect(workspace.pushFastForward).not.toHaveBeenCalled();
      expect((await storage.get("t_fix")).prAddressComments).toMatchObject({
        state: "awaiting-approval",
        auto: true,
        fixedSha: B,
        approvalId: "appr_1",
      });
      expect(delivered.summary).toMatch(/čeká na schválení/);
    });

    it("stores the outcomes parsed from the report", async () => {
      const task = await seed();
      await service.parkPrAddressComments(
        task,
        "Addressed: partial\nthread: PRRT_a\ndone in abc1234",
        "/wt",
      );
      expect((await storage.get("t_fix")).prAddressComments?.outcomes).toEqual([
        { threadId: "PRRT_a", kind: "done", note: "abc1234" },
      ]);
    });

    it("parks a replies-only approval when there are no new commits but drafted replies", async () => {
      workspace.rebaseFacts.mockResolvedValue({ sha: A, log: "", stat: "" });
      const task = await seed();
      const delivered = await service.parkPrAddressComments(
        task,
        "Addressed: all",
        "/wt",
        JSON.stringify([
          { threadId: "PRRT_a", body: "Not needed, see the util." },
          { threadId: "PRRT_e", body: "  " },
        ]),
      );
      expect(approvals.requestApproval).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: "pr-address-comments",
          action: "github.pr.comment",
          risk: "high",
        }),
      );
      const { detail } = approvals.requestApproval.mock.calls[0]?.[0] as { detail: string };
      expect(detail.startsWith("Post review replies — acme/app#7")).toBe(true);
      expect(detail).toContain("PRRT_a: Not needed, see the util.");
      expect(detail).not.toContain("PRRT_e");
      expect(approvals.approve).not.toHaveBeenCalled();
      const stored = (await storage.get("t_fix")).prAddressComments;
      expect(stored).toMatchObject({ state: "awaiting-approval", worktree: "/wt" });
      expect(stored?.fixedSha).toBeUndefined();
      expect(delivered.summary).toBe("Review komentáře acme/app#7: odpovědi čekají na schválení");
    });

    it('still fails "no new commits" when every draft is empty', async () => {
      workspace.rebaseFacts.mockResolvedValue({ sha: A, log: "", stat: "" });
      const task = await seed();
      await service.parkPrAddressComments(
        task,
        "Addressed: partial",
        "/wt",
        JSON.stringify([{ threadId: "PRRT_a", body: "" }]),
      );
      expect(approvals.requestApproval).not.toHaveBeenCalled();
      expect((await storage.get("t_fix")).prAddressComments).toMatchObject({
        state: "failed",
        note: "no new commits",
      });
    });

    it("stores the replies and lists them in the approval detail", async () => {
      const task = await seed();
      await service.parkPrAddressComments(
        task,
        "Addressed: partial",
        "/wt",
        JSON.stringify([{ threadId: "PRRT_a", body: "Yep, done in abc1234." }]),
      );
      expect((await storage.get("t_fix")).prAddressComments?.replies).toEqual([
        { threadId: "PRRT_a", body: "Yep, done in abc1234." },
      ]);
      const { detail } = approvals.requestApproval.mock.calls[0]?.[0] as { detail: string };
      expect(detail).toContain("## Replies ZIBBY will post after the push");
      expect(detail).toContain("PRRT_a: Yep, done in abc1234.");
    });

    it("marks threads it will resolve and says review is re-requested", async () => {
      const task = await seed();
      await service.parkPrAddressComments(
        task,
        "Addressed: partial\nthread: PRRT_a — done in abc1234\nthread: PRRT_b — skipped: no",
        "/wt",
        JSON.stringify([
          { threadId: "PRRT_a", body: "Fixed in abc1234.", resolve: true },
          { threadId: "PRRT_b", body: "Out of scope.", resolve: true },
        ]),
      );
      const { detail } = approvals.requestApproval.mock.calls[0]?.[0] as { detail: string };
      expect(detail).toContain("PRRT_a (resolve): Fixed in abc1234.");
      expect(detail).toContain("PRRT_b: Out of scope.");
      expect(detail).toMatch(/resolves the threads marked \(resolve\) and re-requests review/);
      expect(detail).toContain('"Changes requested"');
    });

    it("Addressed: all with replies reports how many replies reached GitHub", async () => {
      const task = await seed();
      approvals.approve.mockImplementationOnce(async () => {
        await storage.setPrAddressComments("t_fix", (c) => (c ? { ...c, replied: 1 } : c));
        return {};
      });
      const delivered = await service.parkPrAddressComments(
        task,
        "Addressed: all",
        "/wt",
        JSON.stringify([{ threadId: "PRRT_a", body: "Fixed in abc1234." }]),
      );
      expect(delivered.summary).toMatch(/odpovědi ve vláknech 1\/1/);
    });

    it("a follow-up failure shows in the summary", async () => {
      const task = await seed();
      approvals.approve.mockImplementationOnce(async () => {
        await storage.setPrAddressComments("t_fix", (c) =>
          c ? { ...c, followUpNote: `re-request review: HTTP 422 ${"x".repeat(200)}` } : c,
        );
        return {};
      });
      const delivered = await service.parkPrAddressComments(task, "Addressed: all", "/wt");
      expect(delivered.summary).toMatch(/opravy pushnuty, follow-up: re-request review: HTTP 422/);
      expect(delivered.summary?.length).toBeLessThan(200);
    });

    it("a refused push after the click reports the failure", async () => {
      approvals.approve.mockRejectedValueOnce(new Error("non-fast-forward"));
      const task = await seed();
      const delivered = await service.parkPrAddressComments(task, "Addressed: all", "/wt");
      expect(delivered.summary).toMatch(/push selhal/);
    });

    it("gate mode records gateRunId on the parked state; an auto-approved gate only releases the run", async () => {
      const task = await seed();
      const delivered = await service.parkPrAddressComments(
        task,
        "Addressed: all",
        "/wt",
        undefined,
        undefined,
        "wr_gate",
      );
      expect((await storage.get("t_fix")).prAddressComments).toMatchObject({
        state: "awaiting-approval",
        gateRunId: "wr_gate",
      });
      expect(delivered.summary).toMatch(/run pokračuje/);
    });

    it("a gate with nothing to approve (no new commits, no replies) fails", async () => {
      workspace.rebaseFacts.mockResolvedValue({ sha: A, log: "", stat: "" });
      const task = await seed();
      await service.parkPrAddressComments(
        task,
        "Addressed: partial",
        "/wt",
        undefined,
        undefined,
        "wr_gate",
      );
      expect((await storage.get("t_fix")).prAddressComments?.state).toBe("failed");
    });
  });

  describe("pr fix ci", () => {
    const A = "a".repeat(40);
    const B = "b".repeat(40);
    async function seed(ownPr?: boolean): Promise<ScheduledTask> {
      const task = await storage.createDispatched(
        "t_ci",
        { text: "fix ci" },
        "pr-fix-ci_1",
        { kind: "workflow", id: "pr-fix-ci", name: "pr-fix-ci" },
        Date.now(),
        "p1",
      );
      return storage.setPrFixCi(task.id, () => ({
        repo: "acme/app",
        number: 7,
        url: "https://github.com/acme/app/pull/7",
        head: "feat",
        base: "main",
        headSha: A,
        ...(ownPr === undefined ? {} : { ownPr }),
        state: "running",
      }));
    }
    beforeEach(() => {
      workspace.rebaseFacts.mockResolvedValue({ sha: B, log: "b1 fix", stat: " a.ts | 2 +-" });
    });

    it("only an exact `Fixed: all` first line auto-pushes a CI fix", () => {
      expect(isAutoPushFixCi("Fixed: all\n- done")).toBe(true);
      expect(isAutoPushFixCi("fixed:  ALL")).toBe(true);
      expect(isAutoPushFixCi("Fixed: all but lint")).toBe(false);
      expect(isAutoPushFixCi("Fixed: not code")).toBe(false);
      expect(isAutoPushFixCi("Fixed: partial")).toBe(false);
      expect(isAutoPushFixCi("x\nFixed: all")).toBe(false);
    });

    it("Fixed: all → approved on the spot, fixedSha = worktree HEAD", async () => {
      const task = await seed(true);
      const delivered = await service.parkPrFixCi(task, "Fixed: all\n\ncheck: lint", "/wt");
      expect(workspace.rebaseFacts).toHaveBeenCalledWith({ cwd: "/wt", base: "main", headSha: A });
      expect(approvals.requestApproval).toHaveBeenCalledWith(
        expect.objectContaining({
          runId: "t_ci",
          kind: "pr-fix-ci",
          action: "git.push",
          risk: "medium",
          sourceUrl: "https://github.com/acme/app/pull/7",
        }),
      );
      const { detail } = approvals.requestApproval.mock.calls[0]?.[0] as { detail: string };
      expect(detail).toContain("## Verified by ZIBBY");
      expect(detail).toContain(`HEAD ${B}`);
      expect(approvals.approve).toHaveBeenCalledWith("appr_1");
      expect((await storage.get("t_ci")).prFixCi).toMatchObject({
        state: "awaiting-approval",
        worktree: "/wt",
        fixedSha: B,
        approvalId: "appr_1",
      });
      expect(delivered.summary).toBe("Oprava CI acme/app#7: oprava pushnuta");
    });

    it.each([false, undefined])(
      "Fixed: all on a colleague's PR (ownPr %j) parks Tier-3 high and never auto-approves",
      async (ownPr) => {
        const task = await seed(ownPr);
        const delivered = await service.parkPrFixCi(task, "Fixed: all", "/wt");
        expect(approvals.requestApproval).toHaveBeenCalledWith(
          expect.objectContaining({ risk: "high" }),
        );
        expect(approvals.approve).not.toHaveBeenCalled();
        expect(delivered.summary).toMatch(/čeká na schválení/);
      },
    );

    it("Fixed: all on a heartbeat-started (auto) run is not click-authorised: parks Tier-3 high", async () => {
      const task = await storage.setPrFixCi((await seed(true)).id, (c) =>
        c ? { ...c, auto: true } : c,
      );
      const delivered = await service.parkPrFixCi(task, "Fixed: all", "/wt");
      expect(approvals.requestApproval).toHaveBeenCalledWith(
        expect.objectContaining({ risk: "high" }),
      );
      expect(approvals.approve).not.toHaveBeenCalled();
      expect(delivered.summary).toMatch(/čeká na schválení/);
    });

    it("`Fixed: not code` with commits parks Tier-3 high and never auto-approves", async () => {
      const task = await seed(true);
      await service.parkPrFixCi(task, "Fixed: not code\nflaky infra", "/wt");
      expect(approvals.requestApproval).toHaveBeenCalledWith(
        expect.objectContaining({ risk: "high" }),
      );
      expect(approvals.approve).not.toHaveBeenCalled();
    });

    it("no new commits fails with the report's first line in the note", async () => {
      workspace.rebaseFacts.mockResolvedValue({ sha: A, log: "", stat: "" });
      const task = await seed(true);
      await service.parkPrFixCi(task, "Fixed: aborted — no failing checks on abc1234\nrest", "/wt");
      expect(approvals.requestApproval).not.toHaveBeenCalled();
      expect((await storage.get("t_ci")).prFixCi).toMatchObject({
        state: "failed",
        note: "no new commits — Fixed: aborted — no failing checks on abc1234",
      });
    });

    it("`Fixed: not code` without commits is `not-code`, not failed", async () => {
      workspace.rebaseFacts.mockResolvedValue({ sha: A, log: "", stat: "" });
      const task = await seed(true);
      const delivered = await service.parkPrFixCi(task, "Fixed: not code — flaky\nrest", "/wt");
      expect(approvals.requestApproval).not.toHaveBeenCalled();
      expect((await storage.get("t_ci")).prFixCi).toMatchObject({
        state: "not-code",
        note: "Fixed: not code — flaky",
        finishedAt: expect.any(String),
      });
      expect(delivered.summary).toMatch(/není co opravit/);
    });

    it("an unreadable worktree fails with the reason, nothing parked", async () => {
      workspace.rebaseFacts.mockRejectedValueOnce(new Error("not a git repository"));
      const task = await seed(true);
      await service.parkPrFixCi(task, "Fixed: all", "/wt");
      expect(approvals.requestApproval).not.toHaveBeenCalled();
      const note = (await storage.get("t_ci")).prFixCi?.note;
      expect(note).toMatch(/^could not read the worktree:/);
    });

    it("a refused push after the click reports the failure", async () => {
      approvals.approve.mockRejectedValueOnce(new Error("non-fast-forward"));
      const task = await seed(true);
      const delivered = await service.parkPrFixCi(task, "Fixed: all", "/wt");
      expect(delivered.summary).toBe("Oprava CI acme/app#7: push selhal");
    });

    it.each([
      ["", "/wt", "no zibby-pr-fix-ci.md"],
      ["Fixed: all", undefined, "no worktree"],
    ])("report %j / worktree %j → failed (%s), nothing parked", async (raw, wt, note) => {
      const task = await seed(true);
      await service.parkPrFixCi(task, raw, wt);
      expect(approvals.requestApproval).not.toHaveBeenCalled();
      expect((await storage.get("t_ci")).prFixCi).toMatchObject({ state: "failed", note });
    });
  });

  describe("agent-run reports (single-agent PR runs)", () => {
    const pr = {
      repo: "acme/app",
      number: 7,
      url: "https://github.com/acme/app/pull/7",
      head: "feat",
      headSha: "a".repeat(40),
    };

    async function finished(
      id: string,
      artifact: string,
      report: string | null,
    ): Promise<AgentRun> {
      const cwd = path.join(dir, id);
      await fs.mkdir(cwd, { recursive: true });
      if (report) await fs.writeFile(path.join(cwd, artifact), report);
      return { ...run("/wt"), cwd };
    }

    const dispatched = (id: string) =>
      storage.createDispatched(
        id,
        { text: "x" },
        "builder_1",
        { kind: "agent", id: "builder", name: "builder" },
        Date.now(),
        "p1",
      );

    it("parks the triage verdict read from the sandbox", async () => {
      await dispatched("t_agent");
      const task = await storage.setPrCiTriage("t_agent", () => ({
        ...pr,
        failingChecks: ["build"],
        state: "running",
      }));
      await service.handleTerminal(
        task,
        await finished("s1", "zibby-pr-ci-triage.md", "Triage: flaky\n"),
        "done",
      );
      expect((await storage.get("t_agent")).prCiTriage).toMatchObject({
        state: "triaged",
        verdict: "flaky",
      });
    });

    it("parks a fix from the run's worktree; no report → failed", async () => {
      await dispatched("t_agent");
      const task = await storage.setPrFixCi("t_agent", () => ({
        ...pr,
        base: "main",
        ownPr: false,
        state: "running",
      }));
      await service.handleTerminal(task, await finished("s2", "zibby-pr-fix-ci.md", null), "done");
      expect((await storage.get("t_agent")).prFixCi).toMatchObject({
        state: "failed",
        note: "no zibby-pr-fix-ci.md",
      });
    });

    it("records the rebase approval with the run's worktree", async () => {
      await dispatched("t_agent");
      const task = await storage.setPrRebase("t_agent", () => ({
        ...pr,
        base: "main",
        conflictAtStart: true,
        state: "running",
      }));
      await service.handleTerminal(
        task,
        await finished("s3", "zibby-pr-rebase.md", "Conflicts: aborted — moved\n"),
        "done",
      );
      expect(approvals.requestApproval).toHaveBeenCalledWith(
        expect.objectContaining({ kind: "pr-rebase", risk: "high" }),
      );
      expect(approvals.approve).not.toHaveBeenCalled();
      expect((await storage.get("t_agent")).prRebase).toMatchObject({
        state: "awaiting-approval",
        worktree: "/wt",
      });
    });
  });

  describe("pr ci triage", () => {
    async function seed(): Promise<ScheduledTask> {
      const task = await storage.createDispatched(
        "t_tri",
        { text: "triage" },
        "pr-ci-triage_1",
        { kind: "workflow", id: "pr-ci-triage", name: "pr-ci-triage" },
        Date.now(),
        "p1",
      );
      return storage.setPrCiTriage(task.id, () => ({
        repo: "acme/app",
        number: 7,
        url: "https://github.com/acme/app/pull/7",
        head: "feat",
        headSha: "a".repeat(40),
        failingChecks: ["build"],
        state: "running",
      }));
    }

    it("parses the first non-empty line, case-insensitively", () => {
      expect(parseCiTriageVerdict("Triage: flaky\ncheck: x")).toBe("flaky");
      expect(parseCiTriageVerdict("\n\n triage:  INFRA — runner")).toBe("infra");
      expect(parseCiTriageVerdict("Triage: code")).toBe("code");
      expect(parseCiTriageVerdict("Triage: unclear")).toBe("unclear");
      expect(parseCiTriageVerdict("Triage: flakyish")).toBeNull();
      expect(parseCiTriageVerdict("intro\nTriage: code")).toBeNull();
      expect(parseCiTriageVerdict("")).toBeNull();
    });

    it("a verdict → triaged with the trimmed report and a Czech summary", async () => {
      const delivered = await service.parkPrCiTriage(
        await seed(),
        "  Triage: infra\n\ncheck: build\n",
      );
      expect(delivered.summary).toBe("Triáž CI acme/app#7: infra");
      expect((await storage.get("t_tri")).prCiTriage).toMatchObject({
        state: "triaged",
        verdict: "infra",
        report: "Triage: infra\n\ncheck: build",
      });
    });

    it.each(["", "I looked at it, seems flaky"])("report %j → failed, no verdict", async (raw) => {
      await service.parkPrCiTriage(await seed(), raw);
      expect((await storage.get("t_tri")).prCiTriage).toMatchObject({
        state: "failed",
        note: "no verdict",
      });
    });
  });

  describe("pr rebase (todo-11)", () => {
    async function seedRebase(
      over: { conflictAtStart?: boolean; trigger?: "roadmap-stack" } = {},
    ): Promise<ScheduledTask> {
      const task = await storage.createDispatched(
        "t_rebase",
        { text: "rebase it" },
        "pr-rebase_1",
        { kind: "workflow", id: "pr-rebase", name: "pr-rebase" },
        Date.now(),
        "p1",
      );
      return storage.setPrRebase(task.id, () => ({
        repo: "acme/app",
        number: 7,
        url: "https://github.com/acme/app/pull/7",
        head: "feat",
        base: "main",
        headSha: "abc",
        conflictAtStart: over.conflictAtStart ?? false,
        ...(over.trigger ? { trigger: over.trigger } : {}),
        state: "running",
      }));
    }

    it("roadmap-stack trigger never auto-pushes, even on Conflicts: none", async () => {
      const task = await seedRebase({ trigger: "roadmap-stack" });
      const delivered = await service.parkPrRebase(task, "Conflicts: none", "/wt");
      expect(approvals.approve).not.toHaveBeenCalled();
      expect(delivered.summary).toContain("čeká na schválení");
      const { detail, risk } = approvals.requestApproval.mock.calls[0]?.[0] as {
        detail: string;
        risk: string;
      };
      expect(detail).not.toContain("authorised by the Rebase click");
      expect(detail).toContain(
        " (stacked roadmap PR — its parent merged; waiting for your approval)",
      );
      expect(risk).toBe("medium");
    });

    it("a conflict-free rebase is recorded and approved on the spot (the click decided)", async () => {
      const task = await seedRebase();
      const delivered = await service.parkPrRebase(
        task,
        "Conflicts: none\n\nrebased 2 commits",
        "/wt",
      );
      expect(approvals.requestApproval).toHaveBeenCalledWith(
        expect.objectContaining({
          runId: "t_rebase",
          kind: "pr-rebase",
          action: "git.force_push",
          risk: "medium",
          sourceUrl: "https://github.com/acme/app/pull/7",
        }),
      );
      expect(approvals.approve).toHaveBeenCalledWith("appr_1");
      expect((await storage.get("t_rebase")).prRebase).toMatchObject({
        state: "awaiting-approval",
        worktree: "/wt",
        approvalId: "appr_1",
        report: "Conflicts: none\n\nrebased 2 commits",
      });
      expect(delivered.summary).toMatch(/acme\/app#7/);
    });

    it("appends what ZIBBY read from the worktree and records the verified sha", async () => {
      const task = await seedRebase();
      await service.parkPrRebase(task, "Conflicts: 1 files", "/wt");
      expect(workspace.rebaseFacts).toHaveBeenCalledWith({
        cwd: "/wt",
        base: "main",
        headSha: "abc",
      });
      const { detail } = approvals.requestApproval.mock.calls[0]?.[0] as { detail: string };
      expect(detail).toContain("## Verified by ZIBBY");
      expect(detail).toContain(`HEAD ${"f".repeat(40)}`);
      expect(detail).toContain("fff0001 feat: thing");
      expect(detail).toContain("a.ts | 2 +-");
      expect((await storage.get("t_rebase")).prRebase?.rebasedSha).toBe("f".repeat(40));
    });

    it("an unreadable worktree is noted in the detail and records no sha", async () => {
      workspace.rebaseFacts.mockRejectedValueOnce(new Error("not a git repository"));
      const task = await seedRebase();
      await service.parkPrRebase(task, "Conflicts: 1 files", "/wt");
      const { detail } = approvals.requestApproval.mock.calls[0]?.[0] as { detail: string };
      expect(detail).toContain("could not read the worktree: not a git repository");
      expect((await storage.get("t_rebase")).prRebase?.rebasedSha).toBeUndefined();
    });

    it("resolved conflicts with green quick checks are force-pushed on the spot (todo-17)", async () => {
      const task = await seedRebase();
      const delivered = await service.parkPrRebase(task, "Conflicts: 2 files\n\n- a.ts", "/wt");
      expect(approvals.requestApproval).toHaveBeenCalledWith(
        expect.objectContaining({ kind: "pr-rebase", risk: "high" }),
      );
      expect(approvals.approve).toHaveBeenCalledWith("appr_1");
      expect(delivered.summary).toMatch(/konflikty vyřešeny a force-pushnuto/);
    });

    it.each([
      "Conflicts: 2 files, checks failed\n\n- a.ts",
      "Conflicts: aborted\n\nthe branch moved",
      "Conflicts: none, checks failed",
    ])("%j parks a pending approval and pushes nothing", async (report) => {
      const task = await seedRebase();
      const delivered = await service.parkPrRebase(task, report, "/wt");
      expect(approvals.requestApproval).toHaveBeenCalledWith(
        expect.objectContaining({ kind: "pr-rebase", risk: "high" }),
      );
      expect(approvals.approve).not.toHaveBeenCalled();
      expect(delivered.summary).toMatch(/čeká na schválení/);
    });

    it("a PR GitHub saw conflicting is pushed on `Conflicts: none`, but never labelled clean", async () => {
      const task = await seedRebase({ conflictAtStart: true });
      await service.parkPrRebase(task, "Conflicts: none", "/wt");
      expect(approvals.approve).toHaveBeenCalledWith("appr_1");
      const { detail, risk } = approvals.requestApproval.mock.calls[0]?.[0] as {
        detail: string;
        risk: string;
      };
      expect(risk).toBe("high");
      expect(detail).not.toContain("no conflicts, authorised");
    });

    it.each([
      ["Conflicts: none", true],
      ["conflicts: NONE  ", true],
      ["Conflicts: 1 file", true],
      ["Conflicts: 12 files\n\n- a.ts", true],
      ["Conflicts: 0 files", true],
      ["Conflicts: 2 files, checks failed", false],
      ["Conflicts: none, checks failed", false],
      ["Conflicts: aborted", false],
      ["Rebased.\nConflicts: none", false],
      ["", false],
    ])("isAutoPushPrRebase(%j) → %s", (report, expected) => {
      expect(isAutoPushPrRebase(report)).toBe(expected);
    });

    it("only the FIRST line counts as the conflict-free claim", async () => {
      const task = await seedRebase();
      await service.parkPrRebase(task, "Rebased.\nConflicts: none", "/wt");
      expect(approvals.approve).not.toHaveBeenCalled();
    });

    it.each([
      ["", "/wt", `no ${PR_REBASE_ARTIFACT}`],
      ["Conflicts: none", undefined, "no worktree"],
    ])("report %j / worktree %j → failed, nothing parked", async (raw, wt, note) => {
      const task = await seedRebase();
      await service.parkPrRebase(task, raw, wt);
      expect(approvals.requestApproval).not.toHaveBeenCalled();
      expect((await storage.get("t_rebase")).prRebase).toMatchObject({ state: "failed", note });
    });
  });

  describe("pr review (Phase 129 P2)", () => {
    async function seedReview(): Promise<ScheduledTask> {
      const task = await storage.createDispatched(
        "t_review",
        { text: "review it" },
        "run_1",
        { kind: "agent", id: "code-reviewer", name: "code-reviewer" },
        Date.now(),
        "p1",
      );
      return storage.setPrReview(task.id, () => ({
        repo: "acme/app",
        number: 7,
        url: "https://github.com/acme/app/pull/7",
        state: "running",
      }));
    }
    const runIn = (cwd: string) => ({ ...run(null), cwd }) as AgentRun;

    it("parkPrReview parks raw text handed in by a caller (the workflow path)", async () => {
      const task = await seedReview();
      const delivered = await service.parkPrReview(task, "\n## Review\n\nnull deref at b.ts:9\n");
      expect(delivered.summary).toMatch(/acme\/app#7/);
      expect(approvals.requestApproval).toHaveBeenCalledWith(
        expect.objectContaining({ runId: "t_review", kind: "pr-review" }),
      );
      expect((await storage.get("t_review")).prReview).toMatchObject({
        state: "awaiting-approval",
        body: "## Review\n\nnull deref at b.ts:9",
      });
    });

    it("parkPrReview signed off at the workflow gate approves (posts) it right away", async () => {
      const task = await seedReview();
      const delivered = await service.parkPrReview(task, "bug at a.ts:3", "comment");
      expect(approvals.requestApproval).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: "pr-review",
          detail: expect.stringContaining('approved at workflow gate "comment"'),
        }),
      );
      expect(approvals.approve).toHaveBeenCalledWith("appr_1", {});
      expect(delivered.summary).toMatch(/odesláno/);
    });

    it("parkPrReview stamps the suggested review event on the approval (todo-10)", async () => {
      const task = await seedReview();
      await service.parkPrReview(task, "Critical: bug at a.ts:3");
      expect(approvals.requestApproval).toHaveBeenCalledWith(
        expect.objectContaining({ kind: "pr-review", suggestedReviewEvent: "REQUEST_CHANGES" }),
      );
    });

    it("parkPrReview signed off at the gate posts with the operator's gate pick (todo-10)", async () => {
      const task = await seedReview();
      await service.parkPrReview(task, "bug at a.ts:3", "comment", "APPROVE");
      expect(approvals.requestApproval).toHaveBeenCalledWith(
        expect.objectContaining({ detail: expect.stringContaining("(APPROVE)") }),
      );
      expect(approvals.approve).toHaveBeenCalledWith("appr_1", { reviewEvent: "APPROVE" });
    });

    it("todo-36: an own blank review signed off at the gate still parks and posts", async () => {
      const task = await seedReview();
      await service.parkPrReview(task, "", "comment", "APPROVE", true);
      expect(approvals.requestApproval).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: "pr-review",
          detail: expect.stringContaining("own review"),
        }),
      );
      expect(approvals.approve).toHaveBeenCalledWith("appr_1", { reviewEvent: "APPROVE" });
      expect((await storage.get("t_review")).prReview).toMatchObject({
        state: "awaiting-approval",
        body: "",
      });
    });

    it("parkPrReview without a gate sign-off leaves the approval pending", async () => {
      const task = await seedReview();
      await service.parkPrReview(task, "bug at a.ts:3");
      expect(approvals.approve).not.toHaveBeenCalled();
    });

    it("parkPrReview with blank text parks nothing and fails the review", async () => {
      const task = await seedReview();
      const delivered = await service.parkPrReview(task, "  \n");
      expect(delivered.summary).toMatch(PR_REVIEW_ARTIFACT);
      expect(approvals.requestApproval).not.toHaveBeenCalled();
      expect((await storage.get("t_review")).prReview?.state).toBe("failed");
    });

    it("parks the review artifact as a pr-review approval", async () => {
      const task = await seedReview();
      const cwd = path.join(dir, "wt");
      await fs.mkdir(cwd, { recursive: true });
      await fs.writeFile(path.join(cwd, PR_REVIEW_ARTIFACT), "## Review\n\nLooks off at a.ts:3\n");
      const delivered = await service.handleTerminal(task, runIn(cwd), "done");
      expect(delivered?.summary).toMatch(/acme\/app#7/);
      expect(approvals.requestApproval).toHaveBeenCalledWith(
        expect.objectContaining({
          runId: "t_review",
          kind: "pr-review",
          sourceUrl: "https://github.com/acme/app/pull/7",
          detail: expect.stringContaining("Looks off at a.ts:3"),
        }),
      );
      expect((await storage.get("t_review")).prReview).toMatchObject({
        state: "awaiting-approval",
        approvalId: "appr_1",
        body: "## Review\n\nLooks off at a.ts:3",
      });
    });

    it("no artifact → no approval, review failed", async () => {
      const task = await seedReview();
      const delivered = await service.handleTerminal(task, runIn(path.join(dir, "empty")), "x");
      expect(delivered?.summary).toMatch(PR_REVIEW_ARTIFACT);
      expect(approvals.requestApproval).not.toHaveBeenCalled();
      expect((await storage.get("t_review")).prReview?.state).toBe("failed");
    });
  });

  describe("autonomy (Phase 4)", () => {
    const A = "a".repeat(40);
    const B = "b".repeat(40);
    let on: TaskOutputService;
    let catalog: GateRulesStorageService;
    let autonomy: AutonomyService;
    beforeEach(async () => {
      approvals.requestApproval.mockImplementation(async (input: object) => ({
        id: "appr_1",
        ...input,
      }));
      workspace.rebaseFacts.mockResolvedValue({ sha: B, log: "b1 fix", stat: " a.ts | 2 +-" });
      const gatesDir = path.join(dir, "gates");
      await fs.mkdir(gatesDir, { recursive: true });
      autonomy = new AutonomyService(gatesDir);
      await autonomy.onModuleInit();
      await autonomy.set(
        {
          paused: false,
          // The operator's table: pushes and GitHub writes `auto` (the built-in default is semi).
          actions: {
            ...structuredClone(NO_ACTION_OVERRIDES),
            defaults: { push: "auto", githubWrite: "auto" },
          },
          automation: {
            companies: {
              co: {
                autoReview: "auto",
                autoAddressComments: "auto",
                autoImplement: "manual",
                autoCommunicate: "auto",
                autoFixCi: "auto",
                autoDecideGoals: "manual",
              },
            },
            teams: {},
            projects: {},
          },
        },
        "operator",
      );
      catalog = new GateRulesStorageService(autonomy);
      const gates = new GateEvaluatorService(
        new PolicyStorageService(catalog),
        undefined,
        undefined,
        autonomy,
      );
      const agents = {
        get: async (id: string) => {
          if (id !== "a") throw new Error(`agent ${id} not found`);
          return { id: "a" };
        },
      };
      on = new TaskOutputService(
        storage,
        workspace as never,
        vault as never,
        approvals as never,
        projects as never,
        { record: vi.fn() } as never,
        fakeLogger as never,
        autonomy,
        gates,
        agents as never,
      );
    });
    const pr = { repo: "acme/app", number: 7, url: "https://github.com/acme/app/pull/7" };
    /** Where the table cell sits: a place without a cell is manual. */
    const AT = [{ companyId: "co" }];
    const create = (id: string) =>
      storage.createDispatched(
        id,
        { text: "x" },
        "run_1",
        { kind: "agent", id: "a", name: "a" },
        Date.now(),
        "p1",
      );

    it("posts a fresh PR review without the click, marked decidedBy autonomy", async () => {
      const task = await create("t_r");
      await storage.setPrReview(task.id, () => ({ ...pr, state: "running", autonomyAt: AT }));
      const delivered = await on.parkPrReview(await storage.get("t_r"), "looks fine");
      expect(approvals.approve).toHaveBeenCalledWith("appr_1", { decidedBy: "autopilot" });
      expect(delivered.summary).toMatch(/odesláno na GitHub \(zibby\)/);
    });

    it("pushes address-comments fixes only onto the operator's own PR, and never past a question", async () => {
      const seed = async (id: string, head: string, ownPr = true) => {
        await create(id);
        return storage.setPrAddressComments(id, () => ({
          ...pr,
          head,
          base: "main",
          headSha: A,
          ownPr,
          state: "running",
          auto: true,
          autonomyAt: AT,
        }));
      };
      await on.parkPrAddressComments(
        await seed("t_z", "zibby/run-1-x"),
        "Addressed: partial",
        "/wt",
      );
      expect(approvals.approve).toHaveBeenCalledWith("appr_1", { decidedBy: "autopilot" });
      approvals.approve.mockClear();
      const other = await on.parkPrAddressComments(
        await seed("t_f", "feat", false),
        "Addressed: partial",
        "/wt",
      );
      expect(approvals.approve).not.toHaveBeenCalled();
      expect(other.summary).toMatch(/čeká na schválení/);
      const q = await on.parkPrAddressComments(
        await seed("t_q", "zibby/run-1-x"),
        "Addressed: partial\nthread: T1\nquestion: which API?",
        "/wt",
      );
      expect(approvals.approve).not.toHaveBeenCalled();
      expect(q.summary).toMatch(/čeká na schválení/);
    });

    it("pushes a CI fix onto any head of the operator's own PR, never a colleague's", async () => {
      const seed = async (id: string, head: string, ownPr: boolean) => {
        await create(id);
        return storage.setPrFixCi(id, () => ({
          ...pr,
          head,
          base: "main",
          headSha: A,
          ownPr,
          state: "running",
          autonomyAt: AT,
        }));
      };
      await on.parkPrFixCi(await seed("c1", "zibby/run-1-x", true), "Fixed: partial", "/wt");
      expect(approvals.approve).toHaveBeenCalledWith("appr_1", { decidedBy: "autopilot" });
      approvals.approve.mockClear();
      await on.parkPrFixCi(await seed("c3", "feat", true), "Fixed: partial", "/wt");
      expect(approvals.approve).toHaveBeenCalledTimes(1);
      approvals.approve.mockClear();
      // heartbeat-started (auto) run: the Autonomy path still pushes on the operator's own PR
      approvals.approve.mockClear();
      const auto = await storage.setPrFixCi((await seed("c5", "feat", true)).id, (c) =>
        c ? { ...c, auto: true } : c,
      );
      await on.parkPrFixCi(auto, "Fixed: all", "/wt");
      expect(approvals.approve).toHaveBeenCalledWith("appr_1", { decidedBy: "autopilot" });
      approvals.approve.mockClear();
      await on.parkPrFixCi(await seed("c2", "zibby/run-1-x", false), "Fixed: partial", "/wt");
      await on.parkPrFixCi(await seed("c4", "feat", false), "Fixed: partial", "/wt");
      expect(approvals.approve).not.toHaveBeenCalled();
    });

    describe("the one auto-approve rule", () => {
      const reviewTask = async (at: object[] | undefined = AT) => {
        const task = await create("t_g");
        await storage.setPrReview(task.id, () => ({
          ...pr,
          state: "running",
          ...(at ? { autonomyAt: at } : {}),
        }));
        return storage.get("t_g");
      };

      it("(b) cell auto but the push row is semi → the push stays pending", async () => {
        await autonomy.set({ actions: structuredClone(NO_ACTION_OVERRIDES) }, "operator");
        await create("t_s");
        const task = await storage.setPrFixCi("t_s", () => ({
          ...pr,
          head: "feat",
          base: "main",
          headSha: A,
          ownPr: true,
          state: "running",
          autonomyAt: AT,
        }));
        await on.parkPrFixCi(task, "Fixed: partial", "/wt");
        expect(approvals.approve).not.toHaveBeenCalled();
      });

      it("(c) cell semi → pending", async () => {
        await autonomy.set(
          {
            automation: {
              companies: { co: { autoReview: "semi" } },
              teams: {},
              projects: {},
            },
          },
          "operator",
        );
        const delivered = await on.parkPrReview(await reviewTask(), "looks fine");
        expect(approvals.approve).not.toHaveBeenCalled();
        expect(delivered.summary).toMatch(/čeká na schválení/);
      });

      it("(d) paused → pending", async () => {
        await autonomy.set({ paused: true }, "chat");
        await on.parkPrReview(await reviewTask(), "looks fine");
        expect(approvals.approve).not.toHaveBeenCalled();
      });
    });

    describe("consults the gate first", () => {
      const reviewTask = async () => {
        const task = await create("t_g");
        // Placed under an `auto` cell, so only the gate check can keep it pending.
        await storage.setPrReview(task.id, () => ({ ...pr, state: "running", autonomyAt: AT }));
        return storage.get("t_g");
      };

      it("a GitHub write action set to manual (deny) keeps the review pending", async () => {
        await autonomy.set(
          {
            actions: {
              ...structuredClone(NO_ACTION_OVERRIDES),
              defaults: { githubWrite: "manual" },
            },
          },
          "operator",
        );
        const delivered = await on.parkPrReview(await reviewTask(), "looks fine");
        expect(approvals.approve).not.toHaveBeenCalled();
        expect(delivered.summary).toMatch(/čeká na schválení/);
      });

      it("a push branch entry on the exact branch keeps the push pending", async () => {
        await autonomy.set(
          {
            actions: {
              ...structuredClone(NO_ACTION_OVERRIDES),
              pushBranches: { "zibby/run-1-x": "semi" },
            },
          },
          "operator",
        );
        await create("t_p");
        const task = await storage.setPrFixCi("t_p", () => ({
          ...pr,
          head: "zibby/run-1-x",
          base: "main",
          headSha: A,
          ownPr: true,
          state: "running",
        }));
        await on.parkPrFixCi(task, "Fixed: partial", "/wt");
        expect(approvals.approve).not.toHaveBeenCalled();
      });

      it("fails closed when the run's agent can't be resolved", async () => {
        const task = await storage.createDispatched(
          "t_x",
          { text: "x" },
          "run_1",
          { kind: "agent", id: "gone", name: "gone" },
          Date.now(),
          "p1",
        );
        await storage.setPrReview(task.id, () => ({ ...pr, state: "running" }));
        await on.parkPrReview(await storage.get("t_x"), "looks fine");
        expect(approvals.approve).not.toHaveBeenCalled();
      });
    });
  });
});
