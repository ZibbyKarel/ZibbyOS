import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { Workflow, WorkflowRun } from "@zibby/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ResumableRunner } from "../approvals/approvals.service";
import { DuplicateNoteError } from "../memory/vault.service";
import { WorkflowRunnerService, stageWebUrl, unmetRequirement } from "./workflow-runner.service";

/**
 * Workflow-level output sinks (the delivery config that replaced the `pr-autor`
 * agent): `file` sinks write to the project or the vault immediately, and a `pr` sink
 * opens the PR immediately too (Tier-2 — act-then-report, no gate), recording its url +
 * branch line totals on the run.
 */

const fakeLogger = {
  child: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
};
const fakeTrace = { getTraceId: () => undefined, run: (_c: unknown, fn: () => unknown) => fn() };

const RUN_ID = "delivery_900";

interface Doubles {
  workflow: Workflow;
  approvals: {
    register: ReturnType<typeof vi.fn>;
    requestApproval: ReturnType<typeof vi.fn>;
    cancelPendingForRun: ReturnType<typeof vi.fn>;
  };
  workspace: {
    diffstat: ReturnType<typeof vi.fn>;
    openPr: ReturnType<typeof vi.fn>;
    removeWorktree: ReturnType<typeof vi.fn>;
  };
  vault: { createNote: ReturnType<typeof vi.fn>; updateNote: ReturnType<typeof vi.fn> };
  artifacts: { record: ReturnType<typeof vi.fn> };
  signalBus: { emit: ReturnType<typeof vi.fn> };
  registered: Map<string, ResumableRunner>;
}

async function makeService(
  dir: string,
  workflow: Workflow,
): Promise<{ service: WorkflowRunnerService; d: Doubles }> {
  const registered = new Map<string, ResumableRunner>();
  const approvals = {
    register: vi.fn((kind: string, runner: ResumableRunner) => registered.set(kind, runner)),
    requestApproval: vi.fn(async () => ({})),
    cancelPendingForRun: vi.fn(async () => {}),
  };
  const workspace = {
    isGitRepo: vi.fn(async () => true),
    createWorktree: vi.fn(),
    removeWorktree: vi.fn(async () => {}),
    diffstat: vi.fn(async () => "DIFFSTAT"),
    diffStats: vi.fn(async () => ({ additions: 7, deletions: 2 })),
    openPr: vi.fn(async () => ({ url: "https://example.test/pr/1" })),
  };
  const vault = {
    createNote: vi.fn(async () => ({})),
    updateNote: vi.fn(async () => ({})),
  };
  // N2a: the durable artifact registry — a delivered sink writes one record.
  const artifacts = { record: vi.fn(async () => {}) };
  // Fake SignalBusService — a Research-owned workflow's delivery also emits a
  // research-artifact signal (recordArtifact).
  const signalBus = { emit: vi.fn(async () => ({ runRefs: [] })) };
  const service = new WorkflowRunnerService(
    dir,
    { get: vi.fn(async () => workflow) } as never,
    { get: vi.fn() } as never,
    { buildClaudeCommand: vi.fn() } as never,
    { materialize: vi.fn(async () => {}) } as never,
    { assertAvailable: vi.fn(), probe: vi.fn() } as never,
    approvals as never,
    { evaluateAt: vi.fn(), evaluate: vi.fn() } as never,
    { get: vi.fn(async () => null), list: vi.fn(async () => []) } as never,
    workspace as never,
    { compose: vi.fn(async () => "") } as never,
    vault as never,
    {
      noteLimitHit: vi.fn(),
      resolveResumeAt: vi.fn(async () => Date.now() + 1_000),
      windowExhausted: vi.fn(async () => ({ exhausted: false, resumeAt: null })),
    } as never,
    fakeLogger as never,
    fakeTrace as never,
    { read: vi.fn(async () => null), has: vi.fn(async () => false) } as never,
    // Activity log double (Phase 45).
    { record: vi.fn(async () => {}) } as never,
    artifacts as never,
    // ProjectLocalService double (Phase 77): unused here since `projects.get`
    // always resolves null, so the git-worktree/clone-if-missing branch never runs.
    {} as never,
    signalBus as never,
    // SkillsStorageService double: a phase `/skill` is resolved per stage.
    { get: vi.fn(), externalFolder: vi.fn() } as never,
  );
  (service as unknown as { core: { init: () => void; shutdown: () => void } }).core = {
    init: vi.fn(),
    shutdown: vi.fn(),
  } as never;
  // Registers the workflow-output (and workflow-stage) resumable runners.
  await service.onModuleInit();
  return {
    service,
    d: { workflow, approvals, workspace, vault, artifacts, signalBus, registered },
  };
}

/** Seed a run aggregate plus the on-disk artifacts its phases "produced". */
async function seedRun(
  service: WorkflowRunnerService,
  dir: string,
  workflow: Workflow,
  artifacts: Record<string, { phaseId: string; file: string; content: string }>,
  workspacePath?: string,
): Promise<WorkflowRun> {
  const cwd = path.join(dir, RUN_ID);
  for (const { phaseId, file, content } of Object.values(artifacts)) {
    const abs = path.join(cwd, phaseId, file);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, content, "utf8");
  }
  const run: WorkflowRun = {
    workflowRunId: RUN_ID,
    workflowId: workflow.id,
    status: "running",
    currentStage: null,
    stageRuns: [],
    startedAt: new Date().toISOString(),
    cwd,
    ...(workspacePath
      ? {
          workspace: { branch: "zibby/x", path: workspacePath, baseRef: "HEAD" },
          projectPath: workspacePath,
        }
      : {}),
  };
  (service as unknown as { runs: Map<string, WorkflowRun> }).runs.set(RUN_ID, run);
  return run;
}

function runOutputs(
  service: WorkflowRunnerService,
  run: WorkflowRun,
  workflow: Workflow,
): Promise<void> {
  return (
    service as unknown as {
      runOutputs(r: WorkflowRun, p: Workflow, from: number, ids: string[]): Promise<void>;
    }
  ).runOutputs(
    run,
    workflow,
    0,
    workflow.phases.map((p) => p.id),
  );
}

/**
 * NS2 F9 note for every `Workflow` literal below: `complexity` is schema-DEFAULTED,
 * so it is non-optional on a parsed entity and each fixture states it explicitly
 * (`"standard"` — the same rung the default would give). Output sinks don't read
 * the rung; it is here purely because these literals are typed `Workflow`.
 */
const docPhase = {
  id: "dok",
  type: "agent" as const,
  agent: "documentation-engineer",
  consumes: "review.md",
  produces: "docs.md",
  model: "sonnet" as const,
  thinking: "low" as const,
};

describe("WorkflowRunnerService — output sinks", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "pipe-outputs-"));
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("file sink → vault: writes the produced artifact as a knowledge note, run done", async () => {
    const workflow: Workflow = {
      id: "audit",
      phases: [docPhase],
      outputs: [{ type: "file", from: "docs.md", dest: "vault", to: "audit-2026-06-16" }],
      instructions: "x",
      complexity: "standard",
    };
    const { service, d } = await makeService(dir, workflow);
    const run = await seedRun(service, dir, workflow, {
      a: { phaseId: "dok", file: "docs.md", content: "# Audit\n\nFindings." },
    });

    await runOutputs(service, run, workflow);

    expect(d.vault.createNote).toHaveBeenCalledWith({
      id: "audit-2026-06-16",
      tier: "knowledge",
      body: "# Audit\n\nFindings.",
    });
    expect(run.status).toBe("done");
    // N2a: the delivery left a durable provenance record in the registry.
    expect(d.artifacts.record).toHaveBeenCalledWith(
      expect.objectContaining({
        id: `${RUN_ID}_vault-note_docs-md`,
        kind: "vault-note",
        locator: "audit-2026-06-16",
        from: "docs.md",
        producedBy: expect.objectContaining({ runRef: RUN_ID, workflowId: "audit" }),
      }),
    );
    // A3: a non-Research workflow (no department) never emits a signal.
    expect(d.signalBus.emit).not.toHaveBeenCalled();
  });

  it("file sink → vault: keeps the source's frontmatter and strips the --- block from the body", async () => {
    const workflow: Workflow = {
      id: "audit",
      phases: [docPhase],
      outputs: [{ type: "file", from: "docs.md", dest: "vault", to: "audit-fm" }],
      instructions: "x",
      complexity: "standard",
    };
    const { service, d } = await makeService(dir, workflow);
    const run = await seedRun(service, dir, workflow, {
      a: { phaseId: "dok", file: "docs.md", content: "---\ndomain: personal\n---\n# Audit\n" },
    });

    await runOutputs(service, run, workflow);

    expect(d.vault.createNote).toHaveBeenCalledWith(
      expect.objectContaining({ id: "audit-fm", frontmatter: { domain: "personal" } }),
    );
    const call = d.vault.createNote.mock.calls[0]?.[0] as { body: string };
    expect(call.body).toContain("# Audit");
    expect(call.body).not.toContain("---");
  });

  it("file sink → vault: a FAILED delivery records no artifact", async () => {
    const workflow: Workflow = {
      id: "audit",
      phases: [docPhase],
      outputs: [{ type: "file", from: "docs.md", dest: "vault", to: "audit-note" }],
      instructions: "x",
      complexity: "standard",
    };
    const { service, d } = await makeService(dir, workflow);
    d.vault.createNote.mockRejectedValueOnce(new Error("vault down"));
    const run = await seedRun(service, dir, workflow, {
      a: { phaseId: "dok", file: "docs.md", content: "body" },
    });

    await runOutputs(service, run, workflow);

    // The delivery failed soft (run still finishes) — no provenance is forged.
    expect(run.status).toBe("done");
    expect(d.artifacts.record).not.toHaveBeenCalled();
  });

  it("file sink → vault: replaces an existing note instead of failing on duplicate", async () => {
    const workflow: Workflow = {
      id: "audit",
      phases: [docPhase],
      outputs: [{ type: "file", from: "docs.md", dest: "vault", to: "audit-note" }],
      instructions: "x",
      complexity: "standard",
    };
    const { service, d } = await makeService(dir, workflow);
    d.vault.createNote.mockRejectedValueOnce(new DuplicateNoteError("audit-note"));
    const run = await seedRun(service, dir, workflow, {
      a: { phaseId: "dok", file: "docs.md", content: "fresh" },
    });

    await runOutputs(service, run, workflow);

    expect(d.vault.updateNote).toHaveBeenCalledWith("audit-note", { body: "fresh" });
    expect(run.status).toBe("done");
  });

  it("file sink → project: writes into the worktree under the declared path, run done", async () => {
    const workflow: Workflow = {
      id: "report",
      phases: [docPhase],
      outputs: [{ type: "file", from: "docs.md", dest: "project", to: "reports/out.md" }],
      instructions: "x",
      complexity: "standard",
    };
    const wt = path.join(dir, "worktree");
    await fs.mkdir(wt, { recursive: true });
    const { service } = await makeService(dir, workflow);
    const run = await seedRun(
      service,
      dir,
      workflow,
      {
        a: { phaseId: "dok", file: "docs.md", content: "report body" },
      },
      wt,
    );

    await runOutputs(service, run, workflow);

    expect(await fs.readFile(path.join(wt, "reports/out.md"), "utf8")).toBe("report body");
    expect(run.status).toBe("done");
  });

  it("file sink → project: records a project-file artifact with the delivered path", async () => {
    const workflow: Workflow = {
      id: "report",
      phases: [docPhase],
      outputs: [{ type: "file", from: "docs.md", dest: "project", to: "reports/out.md" }],
      instructions: "x",
      complexity: "standard",
    };
    const wt = path.join(dir, "worktree");
    await fs.mkdir(wt, { recursive: true });
    const { service, d } = await makeService(dir, workflow);
    const run = await seedRun(
      service,
      dir,
      workflow,
      { a: { phaseId: "dok", file: "docs.md", content: "report body" } },
      wt,
    );

    await runOutputs(service, run, workflow);

    expect(d.artifacts.record).toHaveBeenCalledWith(
      expect.objectContaining({
        id: `${RUN_ID}_project-file_docs-md`,
        kind: "project-file",
        locator: "reports/out.md",
        from: "docs.md",
        producedBy: expect.objectContaining({ runRef: RUN_ID, workflowId: "report" }),
      }),
    );
  });

  describe("generated root", () => {
    const prevGenerated = process.env.GENERATED_DIR;
    afterEach(() => {
      if (prevGenerated === undefined) delete process.env.GENERATED_DIR;
      else process.env.GENERATED_DIR = prevGenerated;
    });

    it("folder sink with a relative `to` lands under the generated root", async () => {
      const root = path.join(dir, "generated-root");
      process.env.GENERATED_DIR = root;
      const workflow: Workflow = {
        id: "book",
        phases: [docPhase],
        outputs: [{ type: "folder", from: "book", to: "coloring-books" }],
        instructions: "x",
        complexity: "standard",
      };
      const { service } = await makeService(dir, workflow);
      const run = await seedRun(service, dir, workflow, {});
      await fs.mkdir(path.join(run.cwd, "book"), { recursive: true });
      await fs.writeFile(path.join(run.cwd, "book", "interior.pdf"), "pdf", "utf8");

      await runOutputs(service, run, workflow);

      expect(
        await fs.readFile(path.join(root, "coloring-books", RUN_ID, "interior.pdf"), "utf8"),
      ).toBe("pdf");
      expect(run.status).toBe("done");
    });

    it("folder sink names the folder `<date>-<title-slug>`; another run's folder is not reused", async () => {
      const root = path.join(dir, "generated-root");
      process.env.GENERATED_DIR = root;
      const workflow: Workflow = {
        id: "book",
        phases: [docPhase],
        outputs: [{ type: "folder", from: "book", to: "coloring-books" }],
        instructions: "x",
        complexity: "standard",
      };
      const { service } = await makeService(dir, workflow);
      const run = await seedRun(service, dir, workflow, {});
      await fs.mkdir(path.join(run.cwd, "book"), { recursive: true });
      await fs.writeFile(
        path.join(run.cwd, "book", "publish.json"),
        JSON.stringify({ title: "Zuzu's První Den!" }),
        "utf8",
      );
      const name = `${run.startedAt.slice(0, 10)}-zuzu-s-prvni-den`;
      // a folder of some other run already owns the name → suffix with the run id ms
      await fs.mkdir(path.join(root, "coloring-books", name), { recursive: true });

      await runOutputs(service, run, workflow);

      const ms = RUN_ID.split("_").pop();
      await fs.access(path.join(root, "coloring-books", `${name}-${ms}`, "publish.json"));
    });

    it("folder sink with an absolute `to` is an explicit override of the root", async () => {
      process.env.GENERATED_DIR = path.join(dir, "generated-root");
      const explicit = path.join(dir, "elsewhere");
      const workflow: Workflow = {
        id: "book",
        phases: [docPhase],
        outputs: [{ type: "folder", from: "book", to: explicit }],
        instructions: "x",
        complexity: "standard",
      };
      const { service } = await makeService(dir, workflow);
      const run = await seedRun(service, dir, workflow, {});
      await fs.mkdir(path.join(run.cwd, "book"), { recursive: true });
      await fs.writeFile(path.join(run.cwd, "book", "a.txt"), "a", "utf8");

      await runOutputs(service, run, workflow);

      expect(await fs.readFile(path.join(explicit, RUN_ID, "a.txt"), "utf8")).toBe("a");
    });

    it("file sink → generated: writes under the root; an escaping path is skipped", async () => {
      const root = path.join(dir, "generated-root");
      process.env.GENERATED_DIR = root;
      const workflow: Workflow = {
        id: "report",
        phases: [docPhase],
        outputs: [
          { type: "file", from: "docs.md", dest: "generated", to: "reports/out.md" },
          { type: "file", from: "docs.md", dest: "generated", to: "../escaped.md" },
        ],
        instructions: "x",
        complexity: "standard",
      };
      const { service } = await makeService(dir, workflow);
      const run = await seedRun(service, dir, workflow, {
        a: { phaseId: "dok", file: "docs.md", content: "body" },
      });

      await runOutputs(service, run, workflow);

      expect(await fs.readFile(path.join(root, "reports/out.md"), "utf8")).toBe("body");
      await expect(fs.stat(path.join(dir, "escaped.md"))).rejects.toThrow();
      expect(run.status).toBe("done");
    });
  });

  it("pr sink: opens the PR immediately (no gate), records url + line totals, run done", async () => {
    const workflow: Workflow = {
      id: "delivery",
      phases: [docPhase],
      outputs: [{ type: "pr", from: "docs.md" }],
      instructions: "x",
      complexity: "standard",
    };
    const wt = path.join(dir, "worktree");
    await fs.mkdir(wt, { recursive: true });
    const { service, d } = await makeService(dir, workflow);
    const run = await seedRun(
      service,
      dir,
      workflow,
      {
        a: { phaseId: "dok", file: "docs.md", content: "# Add feature X\n\nDetails." },
      },
      wt,
    );

    await runOutputs(service, run, workflow);

    expect(run.status).toBe("done");
    expect(run.parkedReason).toBeUndefined();
    expect(d.approvals.requestApproval).not.toHaveBeenCalled(); // no gate anymore
    expect(d.workspace.openPr).toHaveBeenCalledWith({
      cwd: wt,
      title: "Add feature X",
      bodyFile: path.join(run.cwd, "pr-draft.md"),
      draft: false, // NS2 F0b — unregistered/no prOpenMode project → ready (default)
      origin: { runId: run.workflowRunId },
    });
    // The url + branch line totals are recorded on the run for the detail's PR surface.
    expect(run.prOutput).toEqual({
      url: "https://example.test/pr/1",
      additions: 7,
      deletions: 2,
    });
    // N2a: the opened PR left a durable provenance record (locator = PR URL).
    expect(d.artifacts.record).toHaveBeenCalledWith(
      expect.objectContaining({
        id: `${RUN_ID}_pr_docs-md`,
        kind: "pr",
        locator: "https://example.test/pr/1",
        from: "docs.md",
        producedBy: expect.objectContaining({ runRef: RUN_ID, workflowId: "delivery" }),
      }),
    );
  });

  it("P1-T3 (Fáze 4): output/ is the canonical source — file sink reads through the output/ symlink", async () => {
    const workflow: Workflow = {
      id: "audit",
      phases: [docPhase],
      outputs: [{ type: "file", from: "docs.md", dest: "vault", to: "audit-note" }],
      instructions: "x",
      complexity: "standard",
    };
    const { service, d } = await makeService(dir, workflow);
    const run = await seedRun(service, dir, workflow, {
      a: { phaseId: "dok", file: "docs.md", content: "canonical body" },
    });
    // start() creates this unconditionally; seedRun bypasses start() so it's added here.
    await fs.mkdir(path.join(run.cwd, "output"), { recursive: true });

    await runOutputs(service, run, workflow);

    const linkPath = path.join(run.cwd, "output", "docs.md");
    const lst = await fs.lstat(linkPath);
    expect(lst.isSymbolicLink()).toBe(true);
    expect(path.isAbsolute(await fs.readlink(linkPath))).toBe(false);
    expect(await fs.readFile(linkPath, "utf8")).toBe("canonical body");
    expect(d.vault.createNote).toHaveBeenCalledWith({
      id: "audit-note",
      tier: "knowledge",
      body: "canonical body",
    });
    expect(run.status).toBe("done");
  });

  it("P1-T3 (Fáze 4): output/ is the canonical source — pr sink opens through it, run done", async () => {
    const workflow: Workflow = {
      id: "delivery",
      phases: [docPhase],
      outputs: [{ type: "pr", from: "docs.md" }],
      instructions: "x",
      complexity: "standard",
    };
    const wt = path.join(dir, "worktree");
    await fs.mkdir(wt, { recursive: true });
    const { service, d } = await makeService(dir, workflow);
    const run = await seedRun(
      service,
      dir,
      workflow,
      { a: { phaseId: "dok", file: "docs.md", content: "# Add feature X\n\nDetails." } },
      wt,
    );
    await fs.mkdir(path.join(run.cwd, "output"), { recursive: true });

    await runOutputs(service, run, workflow); // opens the PR immediately

    const linkPath = path.join(run.cwd, "output", "docs.md");
    expect((await fs.lstat(linkPath)).isSymbolicLink()).toBe(true);
    expect(await fs.readFile(path.join(run.cwd, "pr-draft.md"), "utf8")).toBe(
      "# Add feature X\n\nDetails.",
    );
    expect(d.workspace.openPr).toHaveBeenCalledWith({
      cwd: wt,
      title: "Add feature X",
      bodyFile: path.join(run.cwd, "pr-draft.md"),
      draft: false, // NS2 F0b — unregistered/no prOpenMode project → ready (default)
      origin: { runId: run.workflowRunId },
    });
    expect(run.status).toBe("done");
  });

  describe("engine run summary (output/summary.md)", () => {
    const prWorkflow: Workflow = {
      id: "delivery",
      phases: [docPhase],
      outputs: [{ type: "pr", from: "docs.md" }],
      instructions: "x",
      complexity: "standard",
    };
    const setup = async (commits: number | null) => {
      const wt = path.join(dir, "worktree");
      await fs.mkdir(wt, { recursive: true });
      const { service, d } = await makeService(dir, prWorkflow);
      (d.workspace as Record<string, unknown>).commitsAhead = vi.fn(async () => commits);
      const run = await seedRun(
        service,
        dir,
        prWorkflow,
        { a: { phaseId: "dok", file: "docs.md", content: "# Add X" } },
        wt,
      );
      return { service, run, d };
    };

    it("writes output/summary.md with the outcome, persists it, serves it as an artifact", async () => {
      const { service, run } = await setup(2);
      await fs.mkdir(path.join(run.cwd, "dok"), { recursive: true });
      await fs.writeFile(path.join(run.cwd, "dok", "run-summary.md"), "All went fine.");
      run.stageRuns.push({ phaseId: "dok", runId: "r1", attempt: 1, status: "done" });

      await runOutputs(service, run, prWorkflow);

      expect(run.status).toBe("done");
      expect(run.runOutcome).toBe("pr-opened");
      const md = await fs.readFile(path.join(run.cwd, "output", "summary.md"), "utf8");
      expect(md).toContain("outcome: pr-opened");
      expect(md).toContain("commitsAhead: 2");
      expect(md).toContain("All went fine.");
      expect(JSON.parse(await fs.readFile(path.join(run.cwd, "run.json"), "utf8")).runOutcome).toBe(
        "pr-opened",
      );
      expect((await service.readArtifact(RUN_ID, "summary.md"))?.content).toBe(md);
    });

    it("0 commits ahead with a pr sink and no PR url → no-change-needed", async () => {
      const { service, run, d } = await setup(0);
      d.workspace.openPr.mockResolvedValueOnce(null);
      await runOutputs(service, run, prWorkflow);
      expect(run.runOutcome).toBe("no-change-needed");
    });

    it("0 commits + dirty worktree → auto-commit (title from docs.md) before the PR is opened", async () => {
      const { service, run, d } = await setup(0);
      const ws = d.workspace as Record<string, unknown>;
      ws.hasUncommittedChanges = vi.fn(async () => true);
      ws.commitPending = vi.fn(async () => ({ sha: "abc1234" }));
      await runOutputs(service, run, prWorkflow);
      expect(ws.commitPending).toHaveBeenCalledWith({
        worktreePath: run.workspace!.path,
        message: "Add X",
      });
      expect(d.workspace.openPr).toHaveBeenCalled();
      expect(run.runOutcome).toBe("pr-opened");
    });

    it("dirty worktree but the PR is not created → parked needs-decision, never no-change-needed", async () => {
      const { service, run, d } = await setup(0);
      const ws = d.workspace as Record<string, unknown>;
      ws.hasUncommittedChanges = vi.fn(async () => true);
      ws.commitPending = vi.fn(async () => null);
      d.workspace.openPr.mockResolvedValueOnce(null);
      await runOutputs(service, run, prWorkflow);
      expect(run.status).toBe("parked");
      expect(run.parkedReason).toBe("retries");
      expect(run.runOutcome).toBe("needs-decision");
      expect(await fs.readFile(path.join(run.cwd, "output", "summary.md"), "utf8")).toContain(
        "needsDecision: true",
      );
    });

    it("clean worktree and no PR → still no-change-needed", async () => {
      const { service, run, d } = await setup(0);
      (d.workspace as Record<string, unknown>).hasUncommittedChanges = vi.fn(async () => false);
      d.workspace.openPr.mockResolvedValueOnce(null);
      await runOutputs(service, run, prWorkflow);
      expect(run.status).toBe("done");
      expect(run.runOutcome).toBe("no-change-needed");
    });

    it("unknown commit count (git error) stays null → needs-decision, not no-change", async () => {
      const { service, run, d } = await setup(null);
      d.workspace.openPr.mockResolvedValueOnce(null);
      await runOutputs(service, run, prWorkflow);
      expect(run.runOutcome).toBe("needs-decision");
      expect(await fs.readFile(path.join(run.cwd, "output", "summary.md"), "utf8")).toContain(
        "commitsAhead: null",
      );
    });

    it("prose is read from the stage sandbox under run.cwd, not the worktree", async () => {
      const { service, run } = await setup(1);
      run.stageRuns.push({
        phaseId: "dok",
        runId: "r1",
        attempt: 1,
        status: "done",
        dir: "01_dok",
      });
      await fs.mkdir(path.join(run.cwd, "01_dok"), { recursive: true });
      await fs.writeFile(path.join(run.cwd, "01_dok", "run-summary.md"), "sandbox prose");
      // a copy in the worktree must be ignored
      await fs.writeFile(path.join(run.workspace!.path, "run-summary.md"), "worktree prose");
      await runOutputs(service, run, prWorkflow);
      const md = await fs.readFile(path.join(run.cwd, "output", "summary.md"), "utf8");
      expect(md).toContain("sandbox prose");
      expect(md).not.toContain("worktree prose");
    });

    it("a run failed mid-chain: summary carries the failed reason and the last handoff", async () => {
      const two: Workflow = {
        ...prWorkflow,
        phases: [docPhase, { ...docPhase, id: "later", consumes: "docs.md", produces: "later.md" }],
      };
      const { service, run } = await setup(1);
      (service as unknown as { workflows: { get: () => Promise<Workflow> } }).workflows = {
        get: async () => two,
      };
      run.stageRuns.push({
        phaseId: "dok",
        runId: "r1",
        attempt: 1,
        status: "done",
        dir: "01_dok",
      });
      await fs.mkdir(path.join(run.cwd, "01_dok"), { recursive: true });
      await fs.writeFile(path.join(run.cwd, "01_dok", "docs.md"), "handoff of dok");
      run.status = "failed";
      run.failedReason = "phase later could not be built";
      await (
        service as unknown as { writeAggregate(r: WorkflowRun): Promise<void> }
      ).writeAggregate(run);
      expect(run.runOutcome).toBe("failed");
      const md = await fs.readFile(path.join(run.cwd, "output", "summary.md"), "utf8");
      expect(md).toContain("phase later could not be built");
      expect(md).toContain("handoff of dok");
    });

    it("a run parked on exhausted retries lands needs-decision, and a resume clears it", async () => {
      const { service, run } = await setup(1);
      const agg = (
        service as unknown as { writeAggregate(r: WorkflowRun): Promise<void> }
      ).writeAggregate.bind(service);
      run.status = "parked";
      run.parkedReason = "retries";
      await agg(run);
      expect(run.runOutcome).toBe("needs-decision");
      expect(await fs.readFile(path.join(run.cwd, "output", "summary.md"), "utf8")).toContain(
        "needsDecision: true",
      );
      run.status = "running";
      await agg(run);
      expect(run.runOutcome).toBeUndefined();
    });

    it("a throwing summary step never changes the run status", async () => {
      const { service, run, d } = await setup(1);
      (d.workspace as Record<string, unknown>).commitsAhead = vi.fn(async () => {
        throw new Error("boom");
      });
      vi.spyOn(fs, "mkdir").mockRejectedValueOnce(new Error("disk"));
      await runOutputs(service, run, prWorkflow);
      expect(run.status).toBe("done");
    });
  });

  it("pr sink: threads the matched project's prOpenMode: draft into openPr (NS2 F0b)", async () => {
    const workflow: Workflow = {
      id: "delivery",
      phases: [docPhase],
      outputs: [{ type: "pr", from: "docs.md" }],
      instructions: "x",
      complexity: "standard",
    };
    const wt = path.join(dir, "worktree");
    await fs.mkdir(wt, { recursive: true });
    const { service, d } = await makeService(dir, workflow);
    // Override the projects double's list() so `projectForRun` matches `run.projectPath`
    // (= wt below) to a project with prOpenMode: "draft".
    (service as unknown as { projects: { list: ReturnType<typeof vi.fn> } }).projects.list = vi.fn(
      async () => [{ id: "p1", name: "Repo", path: wt, prOpenMode: "draft" }],
    );
    const run = await seedRun(
      service,
      dir,
      workflow,
      { a: { phaseId: "dok", file: "docs.md", content: "# Add feature X\n\nDetails." } },
      wt,
    );

    await runOutputs(service, run, workflow);

    expect(d.workspace.openPr).toHaveBeenCalledWith(
      expect.objectContaining({ cwd: wt, draft: true }),
    );
  });

  describe("A3 — Research-owned workflows hand off a research-artifact signal", () => {
    it("a Research-owned workflow's delivered artifact emits a research-artifact signal", async () => {
      const workflow: Workflow = {
        id: "research-brief",
        department: "rnd",
        phases: [docPhase],
        outputs: [{ type: "file", from: "docs.md", dest: "vault", to: "research-brief-2026" }],
        instructions: "x",
        complexity: "standard",
      };
      const { service, d } = await makeService(dir, workflow);
      const run = await seedRun(service, dir, workflow, {
        a: { phaseId: "dok", file: "docs.md", content: "# Research\n\nFindings." },
      });

      await runOutputs(service, run, workflow);

      expect(d.signalBus.emit).toHaveBeenCalledTimes(1);
      expect(d.signalBus.emit).toHaveBeenCalledWith(
        expect.objectContaining({
          from: "rnd",
          kind: "research-artifact",
          fingerprint: `${RUN_ID}_vault-note_docs-md`,
        }),
      );
    });

    it("TODO 13: a QA-owned workflow's delivered artifact emits a qa-findings signal", async () => {
      const workflow: Workflow = {
        id: "web-qa",
        department: "qa",
        phases: [docPhase],
        outputs: [{ type: "file", from: "docs.md", dest: "vault", to: "web-qa-findings" }],
        instructions: "x",
        complexity: "standard",
      };
      const { service, d } = await makeService(dir, workflow);
      const run = await seedRun(service, dir, workflow, {
        a: { phaseId: "dok", file: "docs.md", content: "# Web QA findings\n\n## F1" },
      });

      await runOutputs(service, run, workflow);

      expect(d.signalBus.emit).toHaveBeenCalledTimes(1);
      expect(d.signalBus.emit).toHaveBeenCalledWith(
        expect.objectContaining({
          from: "qa",
          kind: "qa-findings",
          fingerprint: `${RUN_ID}_vault-note_docs-md`,
        }),
      );
    });

    it("the artifact signal body carries the immutable run-local copy path, not just the shared locator", async () => {
      const workflow: Workflow = {
        id: "web-qa",
        department: "qa",
        phases: [docPhase],
        outputs: [{ type: "file", from: "docs.md", dest: "vault", to: "web-qa-findings" }],
        instructions: "x",
        complexity: "standard",
      };
      const { service, d } = await makeService(dir, workflow);
      const run = await seedRun(service, dir, workflow, {
        a: { phaseId: "dok", file: "docs.md", content: "# F" },
      });

      await runOutputs(service, run, workflow);

      const body = (d.signalBus.emit.mock.calls[0]?.[0] as { body: string }).body;
      expect(body).toContain(`Findings (this run): ${path.join(run.cwd, "output", "docs.md")}`);
    });

    it("TODO 13: a throwing signal emit never fails the already-green QA delivery", async () => {
      const workflow: Workflow = {
        id: "web-qa",
        department: "qa",
        phases: [docPhase],
        outputs: [{ type: "file", from: "docs.md", dest: "vault", to: "web-qa-findings" }],
        instructions: "x",
        complexity: "standard",
      };
      const { service, d } = await makeService(dir, workflow);
      d.signalBus.emit.mockRejectedValueOnce(new Error("bus down"));
      const run = await seedRun(service, dir, workflow, {
        a: { phaseId: "dok", file: "docs.md", content: "body" },
      });

      await runOutputs(service, run, workflow);

      expect(d.vault.createNote).toHaveBeenCalled();
      expect(run.status).toBe("done");
    });

    it("a non-Research workflow (department unset) never emits a signal", async () => {
      const workflow: Workflow = {
        id: "audit",
        phases: [docPhase],
        outputs: [{ type: "file", from: "docs.md", dest: "vault", to: "audit-note" }],
        instructions: "x",
        complexity: "standard",
      };
      const { service, d } = await makeService(dir, workflow);
      const run = await seedRun(service, dir, workflow, {
        a: { phaseId: "dok", file: "docs.md", content: "body" },
      });

      await runOutputs(service, run, workflow);

      expect(d.signalBus.emit).not.toHaveBeenCalled();
    });

    it("a non-Research department (e.g. dev) never emits a signal either", async () => {
      const workflow: Workflow = {
        id: "dev-build",
        department: "dev",
        phases: [docPhase],
        outputs: [{ type: "file", from: "docs.md", dest: "vault", to: "dev-note" }],
        instructions: "x",
        complexity: "standard",
      };
      const { service, d } = await makeService(dir, workflow);
      const run = await seedRun(service, dir, workflow, {
        a: { phaseId: "dok", file: "docs.md", content: "body" },
      });

      await runOutputs(service, run, workflow);

      expect(d.signalBus.emit).not.toHaveBeenCalled();
    });
  });

  it("opens a dev PR without any ZIBBY-side verify evidence (the repo verifies itself, D-024)", async () => {
    const workflow: Workflow = {
      id: "delivery",
      department: "dev",
      phases: [docPhase],
      outputs: [{ type: "pr", from: "docs.md" }],
      instructions: "x",
      complexity: "standard",
    };
    const wt = path.join(dir, "worktree");
    await fs.mkdir(wt, { recursive: true });
    const { service, d } = await makeService(dir, workflow);
    const run = await seedRun(
      service,
      dir,
      workflow,
      { a: { phaseId: "dok", file: "docs.md", content: "# Feature\n" } },
      wt,
    );
    await runOutputs(service, run, workflow);
    expect(d.workspace.openPr).toHaveBeenCalled();
    expect(run.status).toBe("done");
  });
});

describe("TODO 13 — requires: web precondition", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "pipe-requires-"));
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  const webQa: Workflow = {
    id: "web-qa",
    department: "qa",
    requires: ["web"],
    phases: [docPhase],
    outputs: [],
    instructions: "x",
    complexity: "standard",
  };

  it("unmetRequirement: no requires → never blocks, even without a project", () => {
    expect(unmetRequirement({}, null)).toBeNull();
  });

  it("unmetRequirement: requires web → blocks no project and a project without web.url", () => {
    expect(unmetRequirement(webQa, null)).toBe(
      "requires a web project, but the run has no project",
    );
    expect(unmetRequirement(webQa, { id: "api-only" })).toBe(
      'requires a web project, but project "api-only" has no web.url',
    );
  });

  it("unmetRequirement: requires web → passes a project with web.url", () => {
    expect(
      unmetRequirement(webQa, { id: "shop", web: { url: "https://shop.example.com" } }),
    ).toBeNull();
  });

  it("stageWebUrl: only a workflow that requires web gets the project's URL", () => {
    const shop = { id: "shop", web: { url: "https://shop.example.com/" } };
    expect(stageWebUrl(webQa, shop)).toBe("https://shop.example.com/");
    expect(stageWebUrl({}, shop)).toBeUndefined();
    expect(stageWebUrl(webQa, { id: "api-only" })).toBeUndefined();
    expect(stageWebUrl(webQa, null)).toBeUndefined();
  });

  it("start() on a project without web ends failed with the reason recorded", async () => {
    const { service } = await makeService(dir, webQa);
    (service as unknown as { projects: unknown }).projects = {
      get: vi.fn(async () => ({ id: "api-only", name: "A", path: dir })),
      list: vi.fn(async () => []),
    };

    const run = await service.start("web-qa", undefined, "api-only");

    expect(run.status).toBe("failed");
    expect(run.failedReason).toBe('requires a web project, but project "api-only" has no web.url');
  });

  it("start() without a (resolvable) project ends failed with the reason recorded, no stage", async () => {
    const { service } = await makeService(dir, webQa);

    // "typo-project" does not resolve (the projects double returns null) → no project.
    const run = await service.start("web-qa", undefined, "typo-project");

    expect(run.status).toBe("failed");
    expect(run.currentStage).toBeNull();
    expect(run.failedReason).toBe("requires a web project, but the run has no project");
    expect(run.stageRuns).toEqual([]);
    const onDisk = JSON.parse(
      await fs.readFile(path.join(dir, run.workflowRunId, "run.json"), "utf8"),
    ) as WorkflowRun;
    expect(onDisk).toMatchObject({ status: "failed", failedReason: run.failedReason });
  });
});
