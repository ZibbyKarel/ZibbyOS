import { dataEnvelope } from "../shared/text/compose-prompt";
import { buildRetryBrief } from "./retry-brief";
import { existsSync, promises as fs, readFileSync } from "node:fs";
import * as path from "node:path";
import {
  type StageRun,
  type Workflow,
  type WorkflowPhase,
  type WorkflowRun,
} from "@zibby/contracts";
import { readsStageContext } from "./workflow-runner.helpers";
import type { WorkflowRunnerService } from "./workflow-runner.service";

/** What FailureBrief reads from the runner, looked up at call time. */
export interface FailureBriefHost {
  readonly systemErrors: WorkflowRunnerService["systemErrors"];
  readonly core: WorkflowRunnerService["core"];
  readonly log: WorkflowRunnerService["log"];
  readonly recomputeHandoff: WorkflowRunnerService["recomputeHandoff"];
  readonly resolveInside: WorkflowRunnerService["resolveInside"];
}

/**
 * Builds what a retried stage is told about the failure: the failure context, brief and handoff artifacts.
 */
export class FailureBrief {
  constructor(private readonly host: FailureBriefHost) {}

  private get systemErrors() {
    return this.host.systemErrors;
  }
  private get core() {
    return this.host.core;
  }
  private get log() {
    return this.host.log;
  }
  private get recomputeHandoff() {
    return this.host.recomputeHandoff;
  }
  private get resolveInside() {
    return this.host.resolveInside;
  }

  /** The retry brief `cursor` was (about to be) re-dispatched with, when a pause or crash cut the retry short. */
  pendingRetryBrief(run: WorkflowRun, workflow: Workflow, cursor: string): string | null {
    for (const s of [...run.stageRuns].reverse()) {
      if (s.status === "paused-limit") continue;
      const loop = workflow.phases.find((p) => p.id === s.phaseId)?.loop;
      const brief = path.join(run.cwd, `${s.dir ?? s.phaseId}.failure.txt`);
      if (loop && (loop.to === cursor || loop.driftTo === cursor) && existsSync(brief))
        return brief;
      if (s.phaseId === cursor && s.status !== "done") continue; // the retry itself crashed
      return null;
    }
    return null;
  }

  /**
   * Write the failed stage's handoff and return its path. An agent `target` (the phase
   * being retried) can follow paths, so it gets a brief (`.failure.txt`) with the log
   * beside it (`.failure.log`); any other target, and a `then: <phase>` jump (no
   * target), gets the log text itself. So does a phase with no `consumes` in a run with
   * no request: it may not be granted the brief's paths.
   */
  async writeFailureContext(
    run: WorkflowRun,
    workflow: Workflow,
    phase: WorkflowPhase,
    stageRun: StageRun,
    target?: WorkflowPhase,
  ): Promise<string> {
    // Named by stage folder: the attempt counter restarts on a resume.
    const base = path.join(run.cwd, `${stageRun.dir ?? phase.id}.failure`);
    const file = `${base}.txt`;
    const sysErr = this.systemErrors.get(stageRun.runId);
    const log =
      sysErr !== undefined
        ? { content: sysErr }
        : await this.core.readLog(stageRun.runId, 0).catch(() => null);
    const logText = log?.content ?? "";
    // Law 4: the stage log is data (it can echo remote content), so it is enveloped.
    const body = `Phase "${phase.id}" failed (attempt ${stageRun.attempt}).\n\n${dataEnvelope({
      label: "Failure log",
      text: logText,
      maxChars: Math.max(1, logText.length),
    })}`;
    const write = (to: string, text: string) =>
      fs.writeFile(to, text, "utf8").catch((error: unknown) => {
        this.log.warn("failure context not written", {
          file: to,
          err: error instanceof Error ? error.message : String(error),
        });
      });
    if (
      target &&
      (!target.type || readsStageContext(target)) &&
      !target.openaiModel &&
      (target.consumes || this.requestFile(run))
    ) {
      try {
        const brief = this.retryBrief(run, workflow, phase, stageRun, target, `${base}.log`);
        await write(`${base}.log`, body);
        await write(file, brief);
        return file;
      } catch (error) {
        this.log.warn("retry brief not built; handing over the log", {
          phase: phase.id,
          err: error instanceof Error ? error.message : String(error),
        });
      }
    }
    await write(file, body);
    return file;
  }

  private retryBrief(
    run: WorkflowRun,
    workflow: Workflow,
    phase: WorkflowPhase,
    stageRun: StageRun,
    target: WorkflowPhase,
    log: string,
  ): string {
    const usual = this.recomputeHandoff(run, workflow, target.id);
    // The failed stage is the last record. Not looked up by run id: a system stage's repeats
    // after a parked resume.
    const earlier = run.stageRuns
      .slice(0, -1)
      .filter((s) => s.verdict === "gap" || s.verdict === "drift" || s.status === "error")
      .flatMap((s) => {
        const produces = workflow.phases.find((p) => p.id === s.phaseId)?.produces;
        const output = produces && this.insideRun(run, s.dir ?? s.phaseId, produces);
        return output && existsSync(output) ? [output] : [];
      });
    return buildRetryBrief({
      phaseId: phase.id,
      attempt: stageRun.attempt,
      verdict: stageRun.verdict,
      artifact: this.stageArtifact(run, phase, stageRun),
      log,
      usualInput: usual && this.resolveInside(run.cwd, usual) && existsSync(usual) ? usual : null,
      originalRequest: this.requestFile(run),
      earlier,
    });
  }

  /** The stage's own `produces` file, when it wrote one. */
  private stageArtifact(run: WorkflowRun, phase: WorkflowPhase, stageRun: StageRun): string | null {
    if (!phase.produces) return null;
    const file = this.insideRun(run, stageRun.dir ?? phase.id, phase.produces);
    return file && existsSync(file) ? file : null;
  }

  /** A stage's file, or null when its `produces` points outside the run folder. */
  private insideRun(run: WorkflowRun, stageDir: string, rel: string): string | null {
    return this.resolveInside(run.cwd, path.join(stageDir, rel));
  }

  /** The run's `context/input.md`, unless missing or blank. */
  private requestFile(run: WorkflowRun): string | null {
    const file = path.join(run.cwd, "context", "input.md");
    return existsSync(file) && readFileSync(file, "utf8").trim() ? file : null;
  }

  /**
   * The text of `handoff` when it is a brief naming the failed stage's own output;
   * null when the retry's resume context should carry the log tail instead.
   */
  async briefText(
    run: WorkflowRun,
    phase: WorkflowPhase,
    stageRun: StageRun,
    handoff: string,
  ): Promise<string | null> {
    const artifact = this.stageArtifact(run, phase, stageRun);
    if (!artifact || !existsSync(handoff.replace(/txt$/, "log"))) return null;
    return fs.readFile(handoff, "utf8").catch(() => null);
  }

  /** A pending handoff for the resume context: a brief whole, a plain log only its tail. */
  async pendingFailureText(handoff: string): Promise<string | undefined> {
    const text = await fs.readFile(handoff, "utf8").catch(() => undefined);
    return existsSync(handoff.replace(/txt$/, "log")) ? text : text?.slice(-2000);
  }
}
