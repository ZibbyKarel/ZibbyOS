import { promises as fs } from "node:fs";
import * as path from "node:path";
import {
  type OperatorTodos,
  type RunFiles,
  type RunLogChunk,
  WORKFLOW_RUN_ARTIFACTS,
  type WorkflowRun,
  type WorkflowRunArtifact,
  WorkflowRunSchema,
} from "@zibby/contracts";
import { extractOperatorTodos } from "./operator-todos";
import { WorkflowRunNotFoundError } from "./workflow-runner.errors";
import { AGGREGATE_FILE } from "./workflow-runner.helpers";
import type { WorkflowRunnerService } from "./workflow-runner.service";

const RETENTION_MS = 30 * 60 * 1000;

const MAX_LISTED = 50;

/** Caps for {@link WorkflowRunnerService.listRunFiles}. */
const RUN_FILES_MAX_ENTRIES = 500;

const RUN_FILES_MAX_DEPTH = 4;

/** What RunReads reads from the runner, looked up at call time. */
export interface RunReadsHost {
  readonly runs: WorkflowRunnerService["runs"];
  readonly dir: WorkflowRunnerService["dir"];
  readonly core: WorkflowRunnerService["core"];
  readonly resolveRunDir: WorkflowRunnerService["resolveRunDir"];
  readonly readAggregate: WorkflowRunnerService["readAggregate"];
  readonly workflows: WorkflowRunnerService["workflows"];
  readonly stageDirName: WorkflowRunnerService["stageDirName"];
  readonly latestStageDir: WorkflowRunnerService["latestStageDir"];
  readonly resolveInside: WorkflowRunnerService["resolveInside"];
}

/**
 * The read side of a run: lists, stage logs, artifacts and files on disk.
 */
export class RunReads {
  constructor(private readonly host: RunReadsHost) {}

  private get runs() {
    return this.host.runs;
  }
  private get dir() {
    return this.host.dir;
  }
  private get core() {
    return this.host.core;
  }
  private get resolveRunDir() {
    return this.host.resolveRunDir;
  }
  private get readAggregate() {
    return this.host.readAggregate;
  }
  private get workflows() {
    return this.host.workflows;
  }
  private get stageDirName() {
    return this.host.stageDirName;
  }
  private get latestStageDir() {
    return this.host.latestStageDir;
  }
  private get resolveInside() {
    return this.host.resolveInside;
  }

  /** Uncapped count of runs with status `running`. */
  countRunning(): number {
    let n = 0;
    for (const run of this.runs.values()) if (run.status === "running") n++;
    return n;
  }

  list(): WorkflowRun[] {
    const cutoff = Date.now() - RETENTION_MS;
    const out: WorkflowRun[] = [];
    for (const [id, run] of this.runs) {
      // Parked runs stay in memory regardless of age: a retries-parked run may
      // sit for days and must remain resumable without a restart round-trip. A
      // `paused-limit` run (Phase 9) is the same — it must stay resumable by the tick.
      const finished =
        run.status !== "running" && run.status !== "parked" && run.status !== "paused-limit";
      if (finished && Date.parse(run.startedAt) < cutoff) {
        this.runs.delete(id);
        continue;
      }
      out.push(run);
    }
    return out.sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, MAX_LISTED);
  }

  /** The full run history (on disk + in memory), newest first; no age cutoff. */
  async listAll(): Promise<WorkflowRun[]> {
    const byId = new Map<string, WorkflowRun>();
    const entries = await fs.readdir(this.dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const raw = await fs
        .readFile(path.join(this.dir, entry.name, AGGREGATE_FILE), "utf8")
        .catch(() => null);
      if (raw === null) continue;
      let data: unknown;
      try {
        data = JSON.parse(raw);
      } catch {
        continue;
      }
      const parsed = WorkflowRunSchema.safeParse(data);
      if (!parsed.success) continue;
      byId.set(parsed.data.workflowRunId, parsed.data);
    }
    // In-memory wins: it carries the live `currentStage`/`status` of an active run.
    for (const [id, run] of this.runs) byId.set(id, run);
    return [...byId.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }

  get(workflowRunId: string): WorkflowRun {
    const run = this.runs.get(workflowRunId);
    if (!run) throw new WorkflowRunNotFoundError(workflowRunId);
    return run;
  }

  /**
   * TODO 9 seam for the phase advisor: a stage run's sandbox cwd and captured claude
   * session id. Null for an unknown stage run.
   */
  stageInfo(stageRunId: string): { cwd: string; sessionId?: string; engine?: "opencode" } | null {
    try {
      const rec = this.core.get(stageRunId);
      // The advisor forks this session on the same engine (`engine` absent = claude).
      return {
        cwd: rec.cwd,
        ...(rec.sessionId ? { sessionId: rec.sessionId } : {}),
        ...(rec.engine === "opencode" ? { engine: "opencode" as const } : {}),
      };
    } catch {
      return null;
    }
  }

  /**
   * The folder to show the operator for a run: its `book/` deliverable when the
   * workflow produced one, else the run root. `null` for an unknown run.
   */
  async runFolder(workflowRunId: string): Promise<string | null> {
    const root = this.resolveRunDir(workflowRunId);
    if (!root || !(await fs.stat(root).catch(() => null))?.isDirectory()) return null;
    const book = path.join(root, "book");
    return (await fs.stat(book).catch(() => null))?.isDirectory() ? book : root;
  }

  /**
   * A read-only tree of the run root for the detail's output panel: no dotfiles,
   * depth <= 4, <= 500 entries, dirs before files (alphabetical). Symlinks (the
   * `output/` entries) list when their realpath stays inside the root, and are
   * skipped otherwise. No file contents. `null` for an unknown run.
   */
  async listRunFiles(workflowRunId: string): Promise<RunFiles | null> {
    const dir = this.resolveRunDir(workflowRunId);
    const root = dir ? await fs.realpath(dir).catch(() => null) : null;
    if (!root) return null;
    const entries: RunFiles["entries"] = [];
    let truncated = false;
    const walk = async (rel: string, depth: number): Promise<void> => {
      const names = (await fs.readdir(path.join(root, rel)).catch(() => [] as string[]))
        .filter((n) => !n.startsWith("."))
        .sort();
      const found = await Promise.all(
        names.map(async (n) => {
          const relPath = rel ? `${rel}/${n}` : n;
          const real = await fs.realpath(path.join(root, relPath)).catch(() => null);
          if (!real || !real.startsWith(root + path.sep)) return null; // symlink escape
          const st = await fs.stat(real).catch(() => null);
          return st ? { relPath, st } : null;
        }),
      );
      const ok = found
        .filter((f): f is NonNullable<typeof f> => f !== null)
        .sort((a, b) => Number(b.st.isDirectory()) - Number(a.st.isDirectory()));
      for (const { relPath, st } of ok) {
        if (entries.length >= RUN_FILES_MAX_ENTRIES) {
          truncated = true;
          return;
        }
        const isDir = st.isDirectory();
        entries.push({
          path: relPath,
          kind: isDir ? "dir" : "file",
          size: isDir ? 0 : st.size,
          modifiedAt: st.mtime.toISOString(),
        });
        if (isDir && depth < RUN_FILES_MAX_DEPTH) await walk(relPath, depth + 1);
        if (truncated) return;
      }
    };
    await walk("", 1);
    return { entries, truncated };
  }

  /**
   * Real path of one regular file inside a run's own folder (`rel` is POSIX, relative to the run
   * root) — the {@link listRunFiles} counterpart for serving bytes. Null for an unknown run, a
   * dotfile segment, a missing / non-file target, or anything whose realpath leaves the root
   * (`..` segments and symlink escapes alike).
   */
  async runFilePath(workflowRunId: string, rel: string): Promise<string | null> {
    const dir = this.resolveRunDir(workflowRunId);
    const root = dir ? await fs.realpath(dir).catch(() => null) : null;
    if (!root || !rel || rel.includes("\0") || rel.split("/").some((s) => s.startsWith("."))) {
      return null;
    }
    const real = await fs.realpath(path.resolve(root, rel)).catch(() => null);
    if (!real || !real.startsWith(root + path.sep)) return null;
    const st = await fs.stat(real).catch(() => null);
    return st?.isFile() ? real : null;
  }

  /** The log file of one stage attempt (the stuck-run watcher reads its mtime). */
  stageLogPath(stageRunId: string): string {
    return this.core.logPath(stageRunId);
  }

  /**
   * Read a stage's log by phase id (the most recent attempt of that phase), or —
   * with `stageRunId` — one specific recorded execution of it. The id is only ever
   * matched against the run's own `stageRuns`, never used as a path.
   */
  async readStageLog(
    workflowRunId: string,
    phaseId: string,
    offset: number,
    stageRunId?: string,
  ): Promise<RunLogChunk> {
    // Fall back to the on-disk aggregate (like delete/readArtifact/resume): a finished
    // run is evicted from the in-memory registry once it ages past RETENTION_MS, but
    // its aggregate + per-stage logs persist — so the detail view can still tail them.
    const run = this.runs.get(workflowRunId) ?? (await this.readAggregate(workflowRunId));
    if (!run) throw new WorkflowRunNotFoundError(workflowRunId);
    // The in-flight stage isn't in `stageRuns` yet (that append is terminal-only),
    // so while this phase is the one executing, tail it by the live
    // `currentStageRunId` — that is the running attempt, not a stale earlier one.
    if (!stageRunId && run.currentStage === phaseId && run.currentStageRunId) {
      return this.core.readLog(run.currentStageRunId, offset);
    }
    const stage = stageRunId
      ? run.stageRuns.find((s) => s.phaseId === phaseId && s.runId === stageRunId)
      : [...run.stageRuns].reverse().find((s) => s.phaseId === phaseId);
    if (!stage) throw new WorkflowRunNotFoundError(`${workflowRunId}/${phaseId}`);
    return this.core.readLog(stage.runId, offset);
  }

  /**
   * Subscribe to append signals for one stage's log — the push counterpart of
   * {@link readStageLog}. Each core append is filtered against the attempt read
   * would resolve *now* (the live `currentStageRunId` while the phase executes,
   * else a `stageRuns` entry of the phase), so a retry that swaps the attempt
   * keeps signalling without resubscription. Only in-flight runs append, so the
   * in-memory registry is the whole universe here (no aggregate fallback); an
   * unknown run simply never fires. Returns an unsubscribe for stream teardown.
   */
  onStageLogAppend(workflowRunId: string, phaseId: string, listener: () => void): () => void {
    return this.core.onLogAny((runId) => {
      const run = this.runs.get(workflowRunId);
      if (!run) return;
      const live = run.currentStage === phaseId && run.currentStageRunId === runId;
      const past = run.stageRuns.some((s) => s.phaseId === phaseId && s.runId === runId);
      if (live || past) listener();
    });
  }

  /**
   * Read one whitelisted run artifact (Phase 3.3) by name. `name` must be on the
   * global allowlist ({@link WORKFLOW_RUN_ARTIFACTS}, the delivery-loop's fixed
   * names), match the run's own delivered `file` output (a directed task's
   * `outputsOverride`'s `from`, falling back to the workflow definition's own
   * `outputs:`), or name anything any phase of THIS workflow declares via
   * `produces` — every agent phase requires one, so this is what lets a
   * non-delivery workflow shape (research, audit, …) hand its own artifacts back
   * out under their own names instead of only the delivery loop's. Anything else
   * (incl. any traversal attempt) returns null → 404; there is no generic file
   * browser. The diffstat lives in the run root; every other artifact is a
   * phase's `produces`, found in its stage sandbox. Returns null when the run is
   * unknown or the file is absent.
   */
  async readArtifact(
    workflowRunId: string,
    name: string,
  ): Promise<{ name: WorkflowRunArtifact["name"]; content: string } | null> {
    const file = await this.artifactPath(workflowRunId, name);
    const content = file ? await fs.readFile(file, "utf8").catch(() => null) : null;
    return content === null ? null : { name: name as WorkflowRunArtifact["name"], content };
  }

  /** Absolute path of a whitelisted run artifact — the {@link readArtifact} lookup, without reading. */
  async artifactPath(workflowRunId: string, name: string): Promise<string | null> {
    const root = this.resolveRunDir(workflowRunId);
    if (!root) return null;
    const run = this.runs.get(workflowRunId) ?? (await this.readAggregate(workflowRunId));
    const workflow = run ? await this.workflows.get(run.workflowId).catch(() => null) : null;
    const fileOutputName =
      run?.outputsOverride?.find((o) => o.type === "file")?.from ??
      workflow?.outputs?.find((o) => o.type === "file")?.from;
    const producedNames = new Set(
      workflow?.phases.map((p) => p.produces).filter((p): p is string => Boolean(p)) ?? [],
    );
    const isAllowed =
      (WORKFLOW_RUN_ARTIFACTS as readonly string[]).includes(name) ||
      name === fileOutputName ||
      producedNames.has(name);
    if (!isAllowed) return null;
    // Candidate dirs: the run root (diffstat.txt) + the phase sandboxes. The
    // currently-executing phase is included too — a run parked on the PR gate has
    // already written its `produces` (pr-draft.md) but is not yet in `stageRuns`
    // (that append happens only when the stage reaches a terminal state).
    // Traversal-guarded again via resolveInside, though the allowlist already rules
    // out separators.
    const phaseDirs = new Set<string>();
    if (run) {
      if (run.currentStage) {
        // The in-flight phase isn't in `stageRuns` yet (that append is
        // terminal-only), but its folder name is deterministic: the next sequence
        // number. Keep the bare phase id too as the pre-numbering fallback shape.
        phaseDirs.add(this.stageDirName(run.stageRuns.length + 1, run.currentStage));
        phaseDirs.add(run.currentStage);
      }
      // One candidate per phase: the folder of its LATEST run (numbered when
      // recorded, the old flat phase id for pre-numbering records).
      for (const s of run.stageRuns) phaseDirs.add(this.latestStageDir(run, s.phaseId));
    }
    const dirs = [
      root,
      ...[...phaseDirs].map((id) => path.join(root, id)),
      // The engine-written run summary lives in `output/`.
      ...(name === "summary.md" ? [path.join(root, "output")] : []),
    ];
    for (const dir of dirs) {
      const file = this.resolveInside(dir, name);
      if (file && (await fs.stat(file).catch(() => null))?.isFile()) return file;
    }
    return null;
  }

  /**
   * Read the most meaningful artifact a finished run left behind, without a fixed
   * name list — the nightly memory distiller's read-side counterpart to every
   * workflow shape, not only the delivery loop. Tries each phase's `produces` in
   * REVERSE order (latest phase first, since that's usually the workflow's real
   * deliverable) via {@link readArtifact}, falling through to earlier phases when a
   * later one is missing or empty. Returns null when the workflow can't be
   * resolved or no phase left readable content.
   */
  async readLatestArtifact(
    workflowRunId: string,
  ): Promise<{ name: string; content: string } | null> {
    const run = this.runs.get(workflowRunId) ?? (await this.readAggregate(workflowRunId));
    const workflow = run ? await this.workflows.get(run.workflowId).catch(() => null) : null;
    if (!workflow) return null;
    const names = [...workflow.phases]
      .reverse()
      .map((p) => p.produces)
      .filter((p): p is string => Boolean(p));
    for (const name of names) {
      const artifact = await this.readArtifact(workflowRunId, name);
      if (artifact?.content.trim()) return artifact;
    }
    return null;
  }

  /**
   * The manual items left for the operator: the operator section of the NEWEST finished
   * phase whose `produces` has one (a later list — e.g. act's report — supersedes the plan's).
   * Null when the run is unknown or no phase left any.
   */
  async operatorTodos(workflowRunId: string): Promise<OperatorTodos | null> {
    const run = this.runs.get(workflowRunId) ?? (await this.readAggregate(workflowRunId));
    return run ? this.collectOperatorTodos(run) : null;
  }

  async collectOperatorTodos(run: WorkflowRun): Promise<OperatorTodos | null> {
    const workflow = await this.workflows.get(run.workflowId).catch(() => null);
    if (!workflow) return null;
    const seen = new Set<string>();
    for (const stage of [...run.stageRuns].reverse()) {
      if (seen.has(stage.phaseId) || stage.status !== "done") continue;
      seen.add(stage.phaseId);
      const artifact = workflow.phases.find((p) => p.id === stage.phaseId)?.produces;
      if (!artifact) continue;
      const file = this.resolveInside(
        path.join(run.cwd, this.latestStageDir(run, stage.phaseId)),
        artifact,
      );
      const content = file ? await fs.readFile(file, "utf8").catch(() => null) : null;
      const items = content ? extractOperatorTodos(content) : [];
      if (items.length) return { phase: stage.phaseId, artifact, items };
    }
    return null;
  }
}
