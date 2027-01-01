import { promises as fs } from "node:fs";
import * as path from "node:path";
import matter from "gray-matter";
import {
  type ArtifactKind,
  type DepartmentId,
  type Project,
  type Workflow,
  type WorkflowOutput,
  type WorkflowPhase,
  type WorkflowRun,
} from "@zibby/contracts";
import { artifactRecordId } from "../artifacts/artifacts.storage.service";
import { DuplicateNoteError } from "../memory/vault.service";
import { resolveGitlabLink } from "../git-host/gitlab-link";
import { recordGeneratedArtifactNote } from "../memory/generated-artifacts-note";
import { resolveGeneratedDir, resolveUnderGeneratedRoot } from "../shared/data-dir";
import type { WorkflowRunnerService } from "./workflow-runner.service";

/** Dropped into a delivered output folder so a re-delivery recognises its own folder. */
const RUN_MARKER = ".zibby-run-id";

/**
 * Departments whose delivered artifacts are handed on as a signal (TODO 13).
 * Every other owner emits nothing. `title`/`ask` shape the dispatched task text.
 */
const ARTIFACT_SIGNALS: Partial<
  Record<DepartmentId, { kind: string; title: string; ask: string; copyLabel: string }>
> = {
  rnd: {
    kind: "research-artifact",
    title: "Research: research artifact",
    ask: "Build on this research.",
    copyLabel: "Research (this run)",
  },
  qa: {
    kind: "qa-findings",
    title: "QA: findings",
    ask: "Reproduce and fix the confirmed defects.",
    copyLabel: "Findings (this run)",
  },
};

/** What RunDelivery reads from the runner, looked up at call time. */
export interface RunDeliveryHost {
  readonly writeAggregate: WorkflowRunnerService["writeAggregate"];
  readonly writeProgress: WorkflowRunnerService["writeProgress"];
  readonly log: WorkflowRunnerService["log"];
  readonly latestStageDir: WorkflowRunnerService["latestStageDir"];
  readonly vault: WorkflowRunnerService["vault"];
  readonly resolveInside: WorkflowRunnerService["resolveInside"];
  readonly machineConfig: WorkflowRunnerService["machineConfig"];
  readonly projectForRun: WorkflowRunnerService["projectForRun"];
  readonly artifacts: WorkflowRunnerService["artifacts"];
  readonly workflows: WorkflowRunnerService["workflows"];
  readonly signalBus: WorkflowRunnerService["signalBus"];
  readonly resolvedProjects: WorkflowRunnerService["resolvedProjects"];
  readonly workspace: WorkflowRunnerService["workspace"];
}

/**
 * Delivers a run's outputs (file, folder, PR) and records the artifacts they leave behind.
 */
export class RunDelivery {
  constructor(private readonly host: RunDeliveryHost) {}

  private get writeAggregate() {
    return this.host.writeAggregate;
  }
  private get writeProgress() {
    return this.host.writeProgress;
  }
  private get log() {
    return this.host.log;
  }
  private get latestStageDir() {
    return this.host.latestStageDir;
  }
  private get vault() {
    return this.host.vault;
  }
  private get resolveInside() {
    return this.host.resolveInside;
  }
  private get machineConfig() {
    return this.host.machineConfig;
  }
  private get projectForRun() {
    return this.host.projectForRun;
  }
  private get artifacts() {
    return this.host.artifacts;
  }
  private get workflows() {
    return this.host.workflows;
  }
  private get signalBus() {
    return this.host.signalBus;
  }
  private get resolvedProjects() {
    return this.host.resolvedProjects;
  }
  private get workspace() {
    return this.host.workspace;
  }

  /**
   * Deliver the workflow's outputs (terminal sinks) starting at `from`. `file` sinks
   * run immediately (deterministic, Tier-1); a `pr` sink opens the PR immediately too
   * (Tier-2 — act-then-report, no gate) and records its url + line totals on the run.
   * Once every output is delivered the run finishes `done`. Outputs are post-chain
   * delivery: a failed sink is logged, never fails the (already-green) run — the branch
   * work is committed and safe.
   */
  async runOutputs(
    run: WorkflowRun,
    workflow: Workflow,
    from: number,
    phaseIds: string[],
  ): Promise<void> {
    const outputs = run.outputsOverride ?? workflow.outputs ?? [];
    for (let i = from; i < outputs.length; i++) {
      const output = outputs[i];
      if (!output) continue;
      if (output.type === "pr") {
        const opened = await this.openPrOutput(run, workflow, output);
        if (!opened && (await this.parkUndeliveredPr(run, workflow, phaseIds))) return;
        continue;
      }
      if (output.type === "folder") {
        await this.deliverFolderOutput(run, output);
        continue;
      }
      await this.deliverFileOutput(run, workflow, output);
    }
    run.status = "done";
    run.currentStage = null;
    await this.writeAggregate(run);
    await this.writeProgress(run, phaseIds);
    this.log.info("workflow run finished", { status: run.status, stages: run.stageRuns.length });
  }

  /**
   * Absolute path of the artifact a `from` references. P1-T3 (Fáze 4): `output/`
   * is the run's canonical, already-materialized delivery source — every caller
   * (file sink, PR park, PR open) just reads `output/<fromName>`. The first read
   * of a given `from` in a run lazily links it in (relative symlink, same style as
   * `placeHandoff`/P1-T2) from the producing phase's latest folder; every read
   * after that is a plain path join, no phase search. Backcompat: a run on disk
   * from before this change has no `output/` dir at all — falls back whole to the
   * original phase-search lookup.
   */
  async resolveOutputSource(
    run: WorkflowRun,
    workflow: Workflow,
    fromName: string,
  ): Promise<string | null> {
    const outputDir = path.join(run.cwd, "output");
    const hasOutputDir = await fs
      .stat(outputDir)
      .then((s) => s.isDirectory())
      .catch(() => false);
    if (!hasOutputDir) {
      // Pre-P1-T3 run on disk: no output/ dir was ever created for it — the
      // original lookup (search phases by `produces`, then the latest folder).
      const phase = workflow.phases.find((p) => p.produces === fromName);
      if (!phase) return null;
      return path.join(run.cwd, this.latestStageDir(run, phase.id), fromName);
    }
    const dest = path.join(outputDir, fromName);
    const alreadyLinked = await fs
      .lstat(dest)
      .then(() => true)
      .catch(() => false);
    if (!alreadyLinked) {
      const phase = workflow.phases.find((p) => p.produces === fromName);
      if (phase) {
        const source = path.join(run.cwd, this.latestStageDir(run, phase.id), fromName);
        await fs.symlink(path.relative(outputDir, source), dest).catch(() => {
          // Missing source (the phase never actually wrote `produces`) isn't fatal —
          // the caller's `readFile` below fails the same soft way it always has.
        });
      }
    }
    return dest;
  }

  /** Split a Markdown artifact into a PR title (first `# ` heading) and the body. */
  private parsePrMarkdown(content: string): { title: string; body: string } {
    const lines = content.split(/\r?\n/);
    const headingIdx = lines.findIndex((l) => /^#\s+/.test(l.trim()));
    if (headingIdx >= 0) {
      const heading = lines[headingIdx] ?? "";
      return {
        title: heading.replace(/^#\s+/, "").trim(),
        body: lines
          .slice(headingIdx + 1)
          .join("\n")
          .trim(),
      };
    }
    const firstLine = lines.find((l) => l.trim().length > 0)?.trim() ?? "";
    return { title: firstLine, body: content.trim() };
  }

  /** Deliver a `file` output: write the source artifact into the project or the vault. */
  private async deliverFileOutput(
    run: WorkflowRun,
    workflow: Workflow,
    output: Extract<WorkflowOutput, { type: "file" }>,
  ): Promise<void> {
    const source = await this.resolveOutputSource(run, workflow, output.from);
    const content = source ? await fs.readFile(source, "utf8").catch(() => null) : null;
    if (content === null) {
      this.log.warn("file output skipped — source artifact missing", {
        workflowRunId: run.workflowRunId,
        from: output.from,
      });
      return;
    }
    if (output.dest === "vault") {
      // A durable second-brain artifact. Replace on re-delivery (idempotent re-run).
      // Spending audit: keep the source's own frontmatter (domain, tags, ...) instead
      // of dumping the whole file — `---` block included — into the body.
      const parsed = matter(content);
      const frontmatter = Object.keys(parsed.data).length ? parsed.data : undefined;
      const delivered = await this.vault
        .createNote({
          id: output.to,
          tier: "knowledge",
          body: parsed.content,
          ...(frontmatter ? { frontmatter } : {}),
        })
        .then(() => true)
        .catch(async (error) => {
          if (error instanceof DuplicateNoteError) {
            return this.vault
              .updateNote(output.to, {
                body: parsed.content,
                ...(frontmatter ? { frontmatter } : {}),
              })
              .then(() => true)
              .catch(() => false);
          }
          this.log.warn("vault file output failed (soft)", {
            workflowRunId: run.workflowRunId,
            to: output.to,
            err: error instanceof Error ? error.message : String(error),
          });
          return false;
        });
      if (delivered) {
        this.log.info("file output delivered to vault", {
          workflowRunId: run.workflowRunId,
          to: output.to,
        });
        await this.recordArtifact(run, "vault-note", output.from, output.to);
      }
      return;
    }
    if (output.dest === "generated") {
      const dest = resolveUnderGeneratedRoot(await this.generatedRoot(), output.to);
      if (!dest) {
        this.log.warn("generated file output skipped — path escapes the generated root", {
          workflowRunId: run.workflowRunId,
          to: output.to,
        });
        return;
      }
      await fs.mkdir(path.dirname(dest), { recursive: true });
      await fs.writeFile(dest, content, "utf8");
      this.log.info("file output delivered to generated root", {
        workflowRunId: run.workflowRunId,
        to: dest,
      });
      await this.recordArtifact(run, "project-file", output.from, dest);
      await this.noteGeneratedArtifact(run, "file", output.from, dest);
      return;
    }
    // dest: project — write into the run's worktree (rides the zibby/* branch) or,
    // failing that, the project checkout. No project resolved → nowhere to write.
    const base = run.workspace?.path ?? run.projectPath;
    if (!base) {
      this.log.warn("project file output skipped — run has no project/worktree", {
        workflowRunId: run.workflowRunId,
        to: output.to,
      });
      return;
    }
    const dest = this.resolveInside(base, output.to);
    if (!dest) {
      this.log.warn("project file output skipped — destination escapes the project", {
        workflowRunId: run.workflowRunId,
        to: output.to,
      });
      return;
    }
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.writeFile(dest, content, "utf8");
    this.log.info("file output delivered to project", {
      workflowRunId: run.workflowRunId,
      to: output.to,
    });
    await this.recordArtifact(run, "project-file", output.from, output.to);
  }

  /**
   * Tell the brain where a generated artifact landed (a note + the `generated-artifacts`
   * MOC), so a file search in the vault finds it. Best-effort: never fails a delivery.
   */
  private async noteGeneratedArtifact(
    run: WorkflowRun,
    kind: "folder" | "file",
    from: string,
    deliveredPath: string,
  ): Promise<void> {
    try {
      await recordGeneratedArtifactNote(this.vault, {
        root: await this.generatedRoot(),
        path: deliveredPath,
        kind,
        workflowId: run.workflowId,
        runId: run.workflowRunId,
        from,
      });
    } catch (error) {
      this.log.warn("generated artifact note failed (soft) — delivery stands", {
        workflowRunId: run.workflowRunId,
        from,
        err: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** The generated-artifacts root: the machine config's `generatedRoot`, else the default. */
  async generatedRoot(): Promise<string> {
    return this.machineConfig
      ? (await this.machineConfig.read()).generatedRoot
      : resolveGeneratedDir();
  }

  /**
   * Folder name for a delivered output: `YYYY-MM-DD-<title-slug>` from the item's own
   * `publish.json` title (else the README `# ` heading), so the folder says what it is.
   * No title → the run id. A name already taken by another run gets `-<runId ms>`.
   */
  private async deliveredFolderName(base: string, src: string, run: WorkflowRun): Promise<string> {
    const read = (f: string) => fs.readFile(path.join(src, f), "utf8").catch(() => "");
    let title: unknown;
    for (const f of ["publish.json", "model/publish.json"]) {
      try {
        title = (JSON.parse(await read(f)) as { title?: unknown }).title;
      } catch {
        // missing / invalid — try the next candidate, then the README heading
      }
      if (typeof title === "string") break;
    }
    if (typeof title !== "string") title = /^# (.+)$/m.exec(await read("README.md"))?.[1];
    const slug = String(title ?? "")
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60)
      .replace(/-+$/, "");
    if (!slug) return run.workflowRunId;
    const name = `${run.startedAt.slice(0, 10)}-${slug}`;
    const owner = await fs.readFile(path.join(base, name, RUN_MARKER), "utf8").catch(() => null);
    const taken =
      owner !== run.workflowRunId &&
      (await fs.stat(path.join(base, name)).then(
        () => true,
        () => false,
      ));
    return taken ? `${name}-${run.workflowRunId.split("_").pop()}` : name;
  }

  /**
   * Deliver a `folder` output: copy `<run.cwd>/<from>` recursively into
   * `<to>/<date>-<title-slug>/` (`~` expands to the home dir). Soft like every sink.
   */
  private async deliverFolderOutput(
    run: WorkflowRun,
    output: Extract<WorkflowOutput, { type: "folder" }>,
  ): Promise<void> {
    const src = this.resolveInside(run.cwd, output.from);
    if (!src) {
      this.log.warn("folder output skipped — source escapes the run dir", {
        workflowRunId: run.workflowRunId,
        from: output.from,
      });
      return;
    }
    const isDir = await fs
      .stat(src)
      .then((s) => s.isDirectory())
      .catch(() => false);
    if (!isDir) {
      this.log.warn("folder output skipped — source folder missing", {
        workflowRunId: run.workflowRunId,
        from: output.from,
      });
      return;
    }
    const base = resolveUnderGeneratedRoot(await this.generatedRoot(), output.to);
    if (!base) {
      this.log.warn("folder output skipped — target escapes the generated root", {
        workflowRunId: run.workflowRunId,
        to: output.to,
      });
      return;
    }
    const dest = path.join(base, await this.deliveredFolderName(base, src, run));
    try {
      await fs.mkdir(dest, { recursive: true });
      await fs.cp(src, dest, { recursive: true });
      await fs.writeFile(path.join(dest, RUN_MARKER), run.workflowRunId, "utf8");
    } catch (error) {
      this.log.warn("folder output failed (soft)", {
        workflowRunId: run.workflowRunId,
        to: dest,
        err: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    this.log.info("folder output delivered", { workflowRunId: run.workflowRunId, to: dest });
    await this.recordArtifact(run, "project-file", output.from, dest);
    await this.noteGeneratedArtifact(run, "folder", output.from, dest);
  }

  /**
   * Write the durable provenance record for a delivered output (N2a). Best-effort
   * by contract — the registry must never fail an (already-green) delivery; a
   * write error is logged and the delivery stands. Stable id ⇒ an idempotent
   * re-delivery replaces its record instead of duplicating it.
   *
   * TODO 13: when the owning department is in {@link ARTIFACT_SIGNALS}
   * (`rnd` → `research-artifact`, `qa` → `qa-findings`), ALSO hands a signal to the
   * signal bus — same best-effort contract, an emission must never fail an
   * already-green delivery. Every other owner is completely unaffected.
   */
  private async recordArtifact(
    run: WorkflowRun,
    kind: ArtifactKind,
    from: string,
    locator: string,
  ): Promise<void> {
    const project = await this.projectForRun(run).catch((): Project | null => null);
    const projectId = project && project.id !== "unregistered" ? project.id : undefined;
    const artifactId = artifactRecordId(run.workflowRunId, kind, from);
    await this.artifacts
      .record({
        id: artifactId,
        kind,
        locator,
        from,
        producedBy: {
          runRef: run.workflowRunId,
          workflowId: run.workflowId,
          ...(run.taskId ? { taskId: run.taskId } : {}),
          ...(projectId ? { projectId } : {}),
        },
        createdAt: new Date().toISOString(),
      })
      .catch((error) => {
        this.log.warn("artifact record failed (soft) — delivery stands", {
          workflowRunId: run.workflowRunId,
          from,
          err: error instanceof Error ? error.message : String(error),
        });
      });

    const owner = (await this.workflows.get(run.workflowId).catch(() => null))?.department;
    const signal = owner ? ARTIFACT_SIGNALS[owner] : undefined;
    if (owner && signal) {
      try {
        await this.signalBus.emit({
          from: owner,
          kind: signal.kind,
          ...(projectId ? { projectId } : {}),
          title: `${signal.title} ${from}`,
          // The locator (e.g. a vault note) may be shared and overwritten by a later run;
          // the run-local copy is immutable, so a parked approval always resolves to THIS run.
          body: `Delivered ${kind} ${locator}. ${signal.copyLabel}: ${path.join(run.cwd, "output", from)}. ${signal.ask}`,
          fingerprint: artifactId,
        });
      } catch (error) {
        // `emit` is itself fail-open, but a signal emission must NEVER fail an
        // already-green delivery — same contract as the artifact record above.
        this.log.warn("artifact signal failed (soft) — delivery stands", {
          workflowRunId: run.workflowRunId,
          from,
          err: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  /** `{ gitlab }` when the project's host is GitLab (so `openPr` runs `glab mr create`), else `{}`. */
  async gitlabOpt(project: Project | null): Promise<{ gitlab?: { host: string; repo: string } }> {
    if (!project || !this.resolvedProjects) return {};
    const link = await resolveGitlabLink(this.resolvedProjects, project).catch(() => null);
    return link ? { gitlab: { host: link.host, repo: link.repo } } : {};
  }

  /** Dirty flag of the run's worktree; null = unknown / no worktree / helper unavailable. */
  async worktreeDirty(run: WorkflowRun): Promise<boolean | null> {
    if (!run.workspace?.path) return null;
    try {
      return (await this.workspace.hasUncommittedChanges(run.workspace.path)) ?? null;
    } catch {
      return null;
    }
  }

  /**
   * A PR sink ended without a PR. If the worktree still holds work (uncommitted changes
   * or commits ahead) the run must NOT close as "no-change-needed": park it on the
   * operator's decision (`parked` + `retries`, which `deriveRunOutcome` reads as
   * needs-decision). Returns true when parked; false = genuinely nothing to deliver.
   */
  async parkUndeliveredPr(
    run: WorkflowRun,
    workflow: Workflow,
    phaseIds: string[],
  ): Promise<boolean> {
    const dirty = await this.worktreeDirty(run);
    let ahead: number | null = null;
    if (run.workspace?.path) {
      try {
        ahead =
          (await this.workspace.commitsAhead({
            worktreePath: run.workspace.path,
            baseRef: run.workspace.baseRef,
          })) ?? null;
      } catch {
        ahead = null;
      }
    }
    if (dirty !== true && !(ahead !== null && ahead > 0)) return false;
    const phaseId = workflow.phases.at(-1)?.id ?? phaseIds.at(-1) ?? "pr";
    const failureFile = path.join(run.cwd, "pr-undelivered.md");
    await fs
      .writeFile(
        failureFile,
        `# PR was not opened\n\nThe worktree holds work (uncommitted changes: ${dirty === true ? "yes" : "no"}, commits ahead: ${ahead ?? "unknown"}), but no pull request was created. Decide: resume the run to retry, or open the PR manually from the worktree.\n`,
        "utf8",
      )
      .catch(() => {});
    run.status = "parked";
    run.parkedReason = "retries";
    run.parked = { phaseId, attempts: 1, failureFile };
    run.currentStage = null;
    await this.writeAggregate(run);
    await this.writeProgress(run, phaseIds);
    this.log.warn("PR output produced no PR but worktree has changes — parked for decision", {
      workflowRunId: run.workflowRunId,
      dirty,
      ahead,
    });
    return true;
  }

  /**
   * Execute an approved `pr` output: write the PR draft and run the gated push.
   */
  async openPrOutput(
    run: WorkflowRun,
    workflow: Workflow,
    output: Extract<WorkflowOutput, { type: "pr" }>,
  ): Promise<boolean> {
    const source = await this.resolveOutputSource(run, workflow, output.from);
    const content = source ? await fs.readFile(source, "utf8").catch(() => "") : "";
    const { title } = this.parsePrMarkdown(content);
    // Keep `pr-draft.md` as the durable run artifact the web detail serves.
    const bodyFile = path.join(run.cwd, "pr-draft.md");
    await fs
      .writeFile(bodyFile, content.trim() ? content : `# ${title || run.workflowId}\n`, "utf8")
      .catch(() => {});
    if (!run.workspace) {
      this.log.warn("PR output approved but run has no worktree; nothing pushed", {
        workflowRunId: run.workflowRunId,
      });
      return false;
    }
    // Staged/uncommitted work with no commits on the branch would make `gh pr create`
    // fail or be skipped: commit it here (title from docs.md) so the gated push + PR
    // chain below has something to deliver.
    try {
      const ahead = await this.workspace.commitsAhead({
        worktreePath: run.workspace.path,
        baseRef: run.workspace.baseRef,
      });
      if (ahead === 0 && (await this.worktreeDirty(run)) === true) {
        const committed = await this.workspace.commitPending({
          worktreePath: run.workspace.path,
          message: title || run.workflowId,
        });
        this.log.info("pending worktree changes committed before PR output", {
          workflowRunId: run.workflowRunId,
          sha: committed?.sha ?? null,
        });
      }
    } catch (error) {
      this.log.warn("auto-commit before PR output failed (soft)", {
        workflowRunId: run.workflowRunId,
        err: error instanceof Error ? error.message : String(error),
      });
    }
    // NS2 F0b — per-project draft PR mode; a project-less run (no match on
    // `projectForRun`) stays `"ready"`, same as an absent `prOpenMode`.
    const project = await this.projectForRun(run).catch((): Project | null => null);
    const result = await this.workspace.openPr({
      cwd: run.workspace.path,
      title: title || run.workflowId,
      bodyFile,
      draft: project?.prOpenMode === "draft",
      origin: { runId: run.workflowRunId },
      ...(project?.baseBranch ? { baseBranch: project.baseBranch } : {}),
      ...(await this.gitlabOpt(project)),
    });
    if (result) {
      const stats = await this.workspace
        .diffStats({ worktreePath: run.workspace.path, baseRef: run.workspace.baseRef })
        .catch(() => ({ additions: 0, deletions: 0, files: [] }));
      run.prOutput = {
        url: result.url,
        additions: stats.additions,
        deletions: stats.deletions,
        files: stats.files,
      };
      await this.writeAggregate(run);
      this.log.info("PR output opened", { workflowRunId: run.workflowRunId, url: result.url });
      await this.recordArtifact(run, "pr", output.from, result.url);
      return true;
    }
    this.log.warn("PR output push failed (soft) — branch work is committed and safe", {
      workflowRunId: run.workflowRunId,
    });
    return false;
  }

  /**
   * Phase 9.3 — checkpoint a green phase on the run branch (worktree only). Skips
   * cleanly when there is no worktree or the tree is clean; on success records the sha
   * on `run.checkpoints`. The commit message summary is the first line of the phase's
   * `produces` file when present, else "attempt N". NEVER pushes.
   */
  async checkpointPhase(
    run: WorkflowRun,
    phase: WorkflowPhase,
    stageCwd: string,
    attempt: number,
  ): Promise<void> {
    if (!run.workspace) return;
    let summary = `attempt ${attempt}`;
    if (phase.produces) {
      const body = await fs.readFile(path.join(stageCwd, phase.produces), "utf8").catch(() => "");
      const firstLine = body
        .split(/\r?\n/)
        .find((l) => l.trim().length > 0)
        ?.trim();
      if (firstLine) summary = firstLine.slice(0, 100);
    }
    const result = await this.workspace
      .checkpoint({ worktreePath: run.workspace.path, phaseId: phase.id, summary })
      .catch(() => null);
    if (!result) return;
    run.checkpoints = [
      ...(run.checkpoints ?? []),
      { phaseId: phase.id, sha: result.sha, at: new Date().toISOString() },
    ];
    await this.writeAggregate(run);
  }
}
