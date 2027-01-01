import { dataEnvelope } from "../shared/text/compose-prompt";
import { existsSync, promises as fs } from "node:fs";
import * as path from "node:path";
import {
  type DepartmentId,
  OPENAI_TEXT_MODELS,
  type PhaseEscalation,
  type Project,
  type WorkflowPhase,
} from "@zibby/contracts";
import { resolveSkills, skillsPromptSection } from "../skills/resolve-skills";
import { SkillNotFoundError } from "../skills/skills.errors";
import { runDomainOf } from "../memory/department-shelf";
import {
  type ResolvedAiEngine,
  applyThinkingVariant,
  assertOpencodeReady,
  stageEngineTarget,
} from "../runner/ai-engine";
import { type ClaudeRunOptions } from "../runner/claude-run-command.service";
import { ACTIVE_WORK_FILE, OVERLAP_HEADING } from "./active-work";
import { QUALIFY_VERDICT_RIDER, buildStageTask } from "./build-stage-task";
import { stageReviewPacks } from "./review-packs";
import { runSummaryInstruction } from "./run-summary";
import { withProducesWrite } from "./workflow-runner.helpers";
import type { WorkflowRunnerService } from "./workflow-runner.service";

const OPENAI_STAGE_SCRIPT = path.resolve(__dirname, "openai-stage.mjs");

/** Per-file cap for `consumes`/`include` text inlined into an OpenAI request. */
const OPENAI_FILE_CAP = 200 * 1024;

/** What StageCommandBuilder reads from the runner, looked up at call time. */
export interface StageCommandBuilderHost {
  readonly agents: WorkflowRunnerService["agents"];
  readonly skills: WorkflowRunnerService["skills"];
  readonly vault: WorkflowRunnerService["vault"];
  readonly grounding: WorkflowRunnerService["grounding"];
  readonly claude: WorkflowRunnerService["claude"];
}

/**
 * Builds the command, prompt and env of one stage.
 */
export class StageCommandBuilder {
  constructor(private readonly host: StageCommandBuilderHost) {}

  private get agents() {
    return this.host.agents;
  }
  private get skills() {
    return this.host.skills;
  }
  private get vault() {
    return this.host.vault;
  }
  private get grounding() {
    return this.host.grounding;
  }
  private get claude() {
    return this.host.claude;
  }

  /**
   * The escalation rung for `attempt` (1 = the original run, no override; retry
   * n applies rung n, later retries clamp to the last rung).
   */
  escalationFor(phase: WorkflowPhase, attempt: number): PhaseEscalation | null {
    const ladder = phase.loop?.escalation;
    if (!ladder || ladder.length === 0 || attempt <= 1) return null;
    return ladder[Math.min(attempt - 2, ladder.length - 1)] ?? null;
  }

  async buildStageCommand(
    phase: WorkflowPhase,
    cwd: string,
    project: Project | null,
    escalation: PhaseEscalation | null = null,
    /**
     * The run's worktree path (Phase 3.1) when the git project got one — every
     * stage spawns there so review sees koder's *committed* changes. Falls back to the project checkout (non-git / projectless: Phase 2).
     */
    worktreePath?: string,
    /** Persisted classifier terms (Phase 4) — drive memory-grounding MOC selection. */
    matchedTerms?: string[],
    /** Phase 9.3: resume-context prefix for a continuation phase (limit/parked/loop). */
    resumeContext?: string,
    /** Curated `--agents` delegation roster (this workflow's stage agents) — keeps the
     *  whole agent library off argv (spawn E2BIG). */
    delegates?: readonly string[],
    /** F4a: the workflow's owning department — forwarded into grounding so the
     *  stage sees the owner's knowledge shelf. */
    department?: DepartmentId,
    /**
     * Task 5: the workflow run's own stable identity (`WorkflowRun.workflowRunId`,
     * known up-front — unlike the stage's own core-internal run id, which isn't
     * assigned until spawn). Threaded to
     * {@link ClaudeRunCommandService.buildClaudeCommand} as `runId` so it can ride
     * the `X-Zibby-Run-Id` header to ZIBBY's own in-process MCP servers.
     */
    workflowRunId?: string,
    /** ZIBBY's per-run commands plugin dir (from the materializer), if any. */
    commandsPluginDir?: string | null,
    /** The web base URL — set only for a workflow that `requires` web ({@link stageWebUrl}). */
    webUrl?: string,
    /** Final phase only: absolute path the agent writes `run-summary.md` to. */
    summaryAbs?: string,
    /** The run names a project, resolved or not: its grounding is never personal. */
    namesProject = !!project,
  ): Promise<{
    command: string;
    args: string[];
    spawnCwd?: string;
    env?: Record<string, string>;
    /** Set only for an opencode stage (absent = claude / tool / demo). */
    engine?: ResolvedAiEngine;
    /** opencode stage only: the model tier its model was resolved from. */
    tier?: string;
    /** opencode stage only: the effective thinking level (escalation > phase > agent). */
    thinking?: string;
    opencodeConfig?: string;
  }> {
    const spawnCwd = worktreePath ?? project?.path;
    // P1-01: a tool phase is a deterministic transform of the handoff — it runs IN
    // THE STAGE SANDBOX (its `consumes` symlink and `produces` file live there), never
    // in the project checkout. Its `commands` run joined with `&&` under one shell.
    if (phase.type === "tool") {
      return {
        command: "/bin/sh",
        args: ["-c", (phase.commands ?? []).join(" && ")],
        spawnCwd: cwd,
      };
    }
    if (process.env.AGENT_RUNNER_MODE === "claude") {
      // The phase's agent drives the stage: its instructions become the session
      // system prompt; the task tells it to consume the handoff and produce the
      // next one. The demo path covers the workflow machinery without tokens.
      if (!phase.agent) throw new Error(`Agent phase "${phase.id}" carries no agent`);
      const agent = await this.agents.get(phase.agent);
      // Handoff paths are passed ABSOLUTE: with a project resolved the session
      // spawns inside the checkout (only its CLAUDE.md loads, via `contextDir`),
      // so anything sandbox-relative would silently resolve against the repo.
      const consumesAbs = phase.consumes ? path.join(cwd, phase.consumes) : null;
      const producesAbs = phase.produces ? path.join(cwd, phase.produces) : null;
      // The phase's `skills`, injected in order: an unknown id fails the stage rather
      // than running without it. An external skill's body points at its installed
      // folder, which the session is then granted to read.
      const skills = await resolveSkills(this.skills, phase.skills).catch((error: unknown) => {
        if (error instanceof SkillNotFoundError) throw new Error(`Skill "${error.id}" not found`);
        throw error;
      });
      const skillDirs = skills.flatMap((s) => (s.dir ? [s.dir] : []));
      if (phase.openaiModel) {
        // No memory grounding on this path: it POSTs to a third party, and vault
        // content must never leave the machine.
        return this.buildOpenAiStage(
          phase,
          cwd,
          agent,
          skills,
          escalation,
          consumesAbs,
          producesAbs,
        );
      }
      // Review packs: the vault's rule packs matching this run's project/company,
      // copied into the stage sandbox (always readable — it is the spawn cwd or granted
      // below). After the openaiModel return: vault content never goes to a third party.
      const vaultDir = this.vault.root;
      const packs =
        phase.reviewPacks && project && vaultDir
          ? await stageReviewPacks({
              vaultDir,
              stageDir: cwd,
              projectId: project.id,
              ...(project.companyId ? { companyId: project.companyId } : {}),
            })
          : null;
      // This run's input (written by `start()`; a sub-run's is its parent's handoff),
      // named to every phase unless blank.
      const inputFile = path.join(path.dirname(cwd), "context", "input.md");
      const inputText = await fs.readFile(inputFile, "utf8").catch(() => "");
      const inputAbs = inputText.trim() ? inputFile : undefined;
      const taskOpts = {
        phaseId: phase.id,
        consumesAbs,
        producesAbs,
        ...(inputAbs ? { inputAbs } : {}),
        qualify: phase.qualify,
        runDirAbs: path.dirname(cwd),
        ...(webUrl ? { webUrl } : {}),
        ...(summaryAbs
          ? { summaryAbs, summaryInstruction: await runSummaryInstruction(this.skills, summaryAbs) }
          : {}),
        ...(phase.prompt ? { prompt: phase.prompt } : {}),
        ...(skills.length ? { skills } : {}),
      };
      // #19: written by `runStageUnlocked` when other work runs on the project.
      const activeFile = path.join(cwd, ACTIVE_WORK_FILE);
      const activeText = existsSync(activeFile)
        ? await fs.readFile(activeFile, "utf8").catch(() => null)
        : null;
      const activeWork =
        activeText === null
          ? null
          : { abs: activeFile, overlap: activeText.split("\n").includes(OVERLAP_HEADING) };
      const task = buildStageTask({
        ...taskOpts,
        ...(packs ? { reviewPacksDirAbs: packs.dirAbs } : {}),
        ...(activeWork ? { activeWork } : {}),
      });
      // Memory grounding (Phase 4): per-stage so each phase's agent gets the North
      // Star + relevant MOCs + the project note. Fail-open ("" on any error). Fed the
      // task WITHOUT the packs rider and the active-work line, whose words ("INDEX", "rules",
      // "projekt", "větve") would term-match MOCs.
      const grounding = await this.grounding.compose({
        task: packs || activeWork ? buildStageTask(taskOpts) : task,
        projectId: project?.id,
        matchedTerms,
        department,
        domain: runDomainOf(department, namesProject),
      });
      // P1-T2: `cwd` is THIS stage's own sandbox folder, a subdirectory of the run
      // root (`path.dirname(cwd)`). The handoff into `consumes` is now a relative
      // SYMLINK whose target can live in a PREVIOUS phase's sibling sandbox — reading
      // through it needs the whole run root granted, not just this stage's own
      // folder. The same holds for the run's `context/input.md` the task names. With
      // neither there's nothing cross-folder to read; the
      // narrower existing grant (just this stage's own sandbox, so the session can
      // still write `produces` back into it) applies when the session spawns
      // elsewhere (worktree/project).
      const baseGrant = phase.consumes || inputAbs ? [path.dirname(cwd)] : spawnCwd ? [cwd] : [];
      const allGrants = [...baseGrant, ...skillDirs];
      const grantDirs = allGrants.length > 0 ? allGrants : undefined;
      const opts: ClaudeRunOptions = {
        instructions: agent.instructions,
        task,
        // A phase that `produces` a file must be able to write it: a read-only agent
        // (architect: Read/Grep/Glob) gets Write. On claude the list only pre-approves;
        // on opencode it is a hard deny. The gate still judges every write's path.
        tools: withProducesWrite(agent.tools, phase.produces),
        // Escalation rung (a retry's harder model/thinking) > phase > agent.
        model: escalation?.model ?? phase.model ?? agent.model,
        thinking: escalation?.thinking ?? phase.thinking ?? agent.thinking,
        grounding,
        // Phase 9.3: a continuation phase gets the resume-context in its system prompt.
        ...(resumeContext ? { resumeContext } : {}),
        // The sandbox holds the handoff files; with cwd in the worktree/project the
        // session still needs access to it (reverse grant) — widened to the run root
        // when a symlinked `consumes` may point at a sibling stage folder, or the
        // task names the run's `context/input.md`.
        ...(grantDirs ? { grantDirs } : {}),
        // Curated delegation roster + system prompt spilled to the sandbox: both keep
        // the run's argv under the OS limit (spawn E2BIG) as the agent library grows.
        ...(delegates ? { delegates } : {}),
        ...(workflowRunId ? { runId: workflowRunId } : {}),
        systemPromptDir: cwd,
        pluginDirs: [
          ...(agent.plugins ?? []),
          ...(project?.plugins ?? []),
          ...(commandsPluginDir ? [commandsPluginDir] : []),
        ],
        ...(spawnCwd ? { contextDir: spawnCwd } : {}),
        // Spawn in stream-json mode so the stage log captures the agent's whole
        // run (thinking + tool calls), flattened by the core's formatLine — not
        // just claude's final message. Mirrors the agent runner.
        streamTranscript: true,
      };
      // the phase's engine / exact model over the agent's; the tier picks the
      // opencode model or rides `--model` on claude.
      const target = stageEngineTarget(phase, agent, escalation);
      // on opencode the thinking level picks the model's matching variant.
      const engine = await applyThinkingVariant(
        await this.claude.resolveRunEngine(target),
        opts.thinking,
      );
      if (engine.engine === "opencode") {
        // refused when opencode or the model is unavailable — never run on claude.
        await assertOpencodeReady(engine.model);
        const oc = await this.claude.buildOpencodeCommand(opts, engine.model ?? "");
        return {
          ...oc,
          engine,
          ...(target.model ? { tier: target.model } : {}),
          ...(opts.thinking ? { thinking: opts.thinking } : {}),
          ...(spawnCwd ? { spawnCwd } : {}),
        };
      }
      const built = await this.claude.buildClaudeCommand(opts);
      return spawnCwd ? { ...built, spawnCwd } : built;
    }
    const script =
      process.env.WORKFLOW_DEMO_STAGE_SCRIPT ??
      process.env.PIPELINE_DEMO_STAGE_SCRIPT ??
      path.resolve(__dirname, "demo-stage.mjs");
    return {
      command: process.execPath,
      args: [script, cwd, phase.id, phase.produces ?? "", phase.consumes ?? ""],
    };
  }

  /**
   * An agent phase on an OpenAI text model: no tools, so every input (`consumes` +
   * `include`) is inlined into one request file that `openai-stage.mjs` posts; the
   * reply becomes `produces`. `include` paths must stay inside the run root.
   */
  private async buildOpenAiStage(
    phase: WorkflowPhase,
    cwd: string,
    agent: { instructions: string; thinking?: string },
    skills: readonly { name: string; body: string }[],
    escalation: PhaseEscalation | null,
    consumesAbs: string | null,
    producesAbs: string | null,
  ): Promise<{ command: string; args: string[] }> {
    const price = OPENAI_TEXT_MODELS.find((m) => m.id === phase.openaiModel);
    if (!price) throw new Error(`Unknown OpenAI model "${phase.openaiModel}"`);
    if (!producesAbs) throw new Error(`OpenAI phase "${phase.id}" has no produces file`);
    const runRoot = await fs.realpath(path.dirname(cwd));
    const readCapped = async (file: string, rel: string): Promise<string> => {
      const buf = await fs.readFile(file);
      if (buf.length > OPENAI_FILE_CAP) throw new Error(`File "${rel}" is over 200 KB`);
      return buf.toString("utf8");
    };
    const files: string[] = [];
    if (consumesAbs && phase.consumes) {
      const body = await readCapped(consumesAbs, phase.consumes).catch(
        (e: NodeJS.ErrnoException) => {
          if (e.code === "ENOENT") return null;
          throw e;
        },
      );
      files.push(
        `## Soubor: ${phase.consumes}\n${body === null ? "(soubor chybí)" : dataEnvelope({ label: phase.consumes, text: body, maxChars: OPENAI_FILE_CAP })}`,
      );
    }
    for (const rel of phase.include ?? []) {
      const abs = await fs.realpath(path.join(runRoot, rel)).catch(() => {
        throw new Error(`Include file "${rel}" not found`);
      });
      if (!abs.startsWith(runRoot + path.sep)) {
        throw new Error(`Include "${rel}" escapes the run folder`);
      }
      files.push(`## Soubor: ${rel}\n\`\`\`\n${await readCapped(abs, rel)}\n\`\`\``);
    }
    const input = [
      `Proveď fázi workflow "${phase.id}". Nemáš přístup k souborům ani nástrojům — všechny vstupy jsou níže a celá tvoje odpověď se uloží jako soubor "${phase.produces}". Odpověz jen obsahem toho souboru, bez úvodu a bez obalu do bloku kódu.`,
      phase.qualify ? QUALIFY_VERDICT_RIDER : "",
      phase.prompt ? `## Zadání kroku\n${phase.prompt}` : "",
      skillsPromptSection(skills),
      ...files,
    ]
      .filter(Boolean)
      .join("\n\n");
    const requestPath = path.join(cwd, "openai-request.json");
    await fs.writeFile(
      requestPath,
      JSON.stringify({
        model: phase.openaiModel,
        effort: escalation?.thinking ?? phase.thinking ?? agent.thinking ?? "medium",
        instructions: agent.instructions,
        input,
        price: { inputUsd: price.inputUsd, cachedUsd: price.cachedUsd, outputUsd: price.outputUsd },
      }),
    );
    return { command: process.execPath, args: [OPENAI_STAGE_SCRIPT, requestPath, producesAbs] };
  }
}
