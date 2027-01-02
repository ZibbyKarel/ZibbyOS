import { z } from "zod";
import { AvatarSchema, DiffFileSchema, IsoDateTimeSchema } from "../common.schema";
import { AgentIdSchema, AgentModelSchema, AgentThinkingSchema } from "../agents/agent.schema";
import { SkillIdSchema } from "../skills/skill.schema";
import { AiEngineSchema } from "../ai-providers/ai-providers.schema";
import { MakerRefSchema, VerifierSpecSchema } from "../loops/loop.schema";
import { ProjectIdSchema } from "../projects/project.schema";
import { DepartmentIdSchema } from "../departments/department.schema";
import { TeamIdSchema } from "../teams/team.schema";
import { AutonomyLocationSchema } from "../autonomy/autonomy.schema";
import { ProjectTodoRefSchema } from "../todo/todo.schema";

/** A run id whose latest output a new task starts from; filename-safe by construction. */
const FromRunRefSchema = z
  .string()
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/)
  .max(200);

/**
 * Metadata for one uploaded attachment. The bytes live on disk under the set's dir
 * (`data/tasks/attachments/<setId>/`); this is only what the UI and the run manifest
 * need — original filename (basename), byte size, and the browser-reported MIME.
 */
export const AttachmentSchema = z.object({
  name: z.string().min(1),
  size: z.number().int().nonnegative(),
  mediaType: z.string().optional(),
});
export type Attachment = z.infer<typeof AttachmentSchema>;

/**
 * Display fields every routing target carries. `glyph` is a free-form string
 * (the API doesn't know the design system's `IconName` union, exactly as
 * `AgentSchema.glyph` is a plain string); the web client narrows it to an
 * `IconName` on receipt.
 */
const taskTargetDisplayShape = {
  name: z.string().min(1),
  glyph: z.string().optional(),
  /** Optional avatar (data URI or `/avatars/*.png` path); overrides the glyph in chat/HUD. */
  avatar: AvatarSchema.optional(),
  /** Free-form functional area, when the definition carries one. */
  category: z.string().optional(),
};

/** A stored agent as a routing destination. */
export const AgentTaskTargetSchema = z.object({
  kind: z.literal("agent"),
  id: AgentIdSchema,
  /** Skills attached to this agent run; their bodies ride the task prompt in order. */
  skills: z.array(SkillIdSchema).max(8).optional(),
  /** Model tier / effort for this run, over the agent's own. */
  model: AgentModelSchema.optional(),
  thinking: AgentThinkingSchema.optional(),
  /**
   * File name of the report the run must write into its sandbox. Such a run needs its
   * worktree: a git project whose worktree cannot be created fails instead of degrading.
   */
  report: z
    .string()
    .max(100)
    .regex(/^[\w-]+(\.[\w-]+)*$/)
    .optional(),
  ...taskTargetDisplayShape,
});

/** A stored workflow as a routing destination. */
export const WorkflowTaskTargetSchema = z.object({
  kind: z.literal("workflow"),
  id: AgentIdSchema,
  ...taskTargetDisplayShape,
});

/**
 * A stored loop as a routing destination (Phase 10). Like a workflow it references
 * a stored definition (`id`), but it is NEVER auto-classified — the classifier only
 * routes to agent/workflow/orchestrator. A loop-targeted task is created explicitly
 * (the loops contract) or by approving a `proposed-task`.
 */
export const LoopTaskTargetSchema = z.object({
  kind: z.literal("loop"),
  id: AgentIdSchema,
  ...taskTargetDisplayShape,
});

/**
 * The terminal routing fallback: a single orchestrator session that has every
 * stored agent available as a delegatable subagent and can also do the task
 * directly — so a task always executes. It is synthetic (no stored definition),
 * hence no `id`; `name`/`glyph` exist purely so the dashboard can render it.
 */
export const OrchestratorTaskTargetSchema = z.object({
  kind: z.literal("orchestrator"),
  ...taskTargetDisplayShape,
});

/**
 * Phase 91 — a named department as a routing destination (the `@`-mention /
 * "dispatch to Comms" case). Like loop it is EXPLICIT-ONLY: the top-level
 * `TaskClassifierService` never emits this kind (scope guard — see
 * `docs/plans/phase-91-department-dispatch.md`). It never reaches a stored run
 * record either — `TaskSchedulerService` resolves it to a concrete
 * `{ kind: "workflow" }` target (the department's one owned workflow, or the
 * scoped classifier's pick among several) before dispatch, so a run's "via
 * <department>" attribution rides for free on the dispatched workflow's own
 * `Workflow.department` (Phase 81) — no new run-level field needed.
 */
export const DepartmentTaskTargetSchema = z.object({
  kind: z.literal("department"),
  id: DepartmentIdSchema,
  ...taskTargetDisplayShape,
});

/**
 * A destination for a free-text task: a stored agent, a stored workflow, a
 * named department (Phase 91, explicit-only), or the orchestrator fallback.
 * (The retired `chain` kind is dropped from STORED tasks by
 * {@link StoredTaskTargetSchema}; it can no longer be created.)
 */
export const TaskTargetSchema = z.discriminatedUnion("kind", [
  AgentTaskTargetSchema,
  WorkflowTaskTargetSchema,
  LoopTaskTargetSchema,
  DepartmentTaskTargetSchema,
  OrchestratorTaskTargetSchema,
]);
export type TaskTarget = z.infer<typeof TaskTargetSchema>;
export type TaskTargetKind = TaskTarget["kind"];

/**
 * The target of a PERSISTED task: like {@link TaskTargetSchema}, but a legacy
 * `{ kind: "chain" }` target (written before chains were removed) reads as absent
 * instead of failing the whole record — history must never break a list endpoint.
 */
export const StoredTaskTargetSchema = z.preprocess(
  (value) =>
    typeof value === "object" && value !== null && (value as { kind?: unknown }).kind === "chain"
      ? undefined
      : value,
  TaskTargetSchema.optional(),
);

/** A target that references a stored definition (has an `id`) — what the routers rank. */
export type CatalogTaskTarget = Extract<TaskTarget, { kind: "agent" | "workflow" }>;

/**
 * Reserved owner id orchestrator runs carry as their `agentId` in the run feed.
 * Not a stored agent — a stored definition with this id would shadow it.
 */
export const ORCHESTRATOR_ID = "orchestrator";

/** The orchestrator's synthetic display identity (the dashboard renders these). */
export const ORCHESTRATOR_TARGET = {
  kind: "orchestrator",
  name: "Orchestrator",
  glyph: "compass",
} as const satisfies TaskTarget;

/**
 * The roadmap decomposer (Phase 125g) is the `roadmap-decomposer` SKILL
 * (id below) run by the generic `builder` agent. Lives here, beside
 * {@link ORCHESTRATOR_ID}, rather than in the API's own roadmap module because
 * the classifier has to know it too — and importing it from there would close a
 * runtime cycle (classifier -> decomposition -> scheduler -> classifier).
 */
export const ROADMAP_DECOMPOSER_SKILL_ID = "roadmap-decomposer";
/** The agent that runs {@link ROADMAP_DECOMPOSER_SKILL_ID}. */
export const ROADMAP_DECOMPOSER_AGENT_ID = "builder";

/**
 * Old agent id -> the generic agent that absorbed it plus the skill that carries its
 * know-how (docs/plans/fewer-agents-more-skills.md, "Mapping rule"). Persisted runtime
 * data (loops, scheduled tasks, automations, quick actions) may still name an old id; the
 * dispatch callers run such an id as `agent` with `skill` prepended instead of failing.
 */
const LEGACY_AGENT_GROUPS: Record<string, readonly string[]> = {
  builder: [
    "fullstack-developer",
    "rebase-resolver",
    "test-automator",
    "build-engineer",
    "deployment-engineer",
    "devops-engineer",
    "git-workflow-manager",
    "dependency-manager",
    "devops-incident-responder",
    "error-detective",
    "sre-engineer",
    "documentation-engineer",
    "performance-engineer",
    "architect",
    "roadmap-decomposer",
  ],
  reviewer: [
    "code-reviewer",
    "architect-reviewer",
    "accessibility-auditor",
    "qa-expert",
    "ui-ux-tester",
    "security-auditor",
    "security-engineer",
    "penetration-tester",
    "compliance-auditor",
    "github-commenter",
    "book-reviewer",
    "kids-book-qa",
  ],
  researcher: [
    "research-skeptic",
    // The old market-<retired word> agent is NOT listed: `check:names` bans that word in libs/.
    "ux-researcher",
    "product-manager",
    "finance-analyst",
    "knowledge-synthesizer",
    "context-manager",
    "kb-librarian",
  ],
  writer: [
    "copywriter",
    "content-quality-editor",
    "seo-specialist",
    "listing-writer",
    "marketing-strategist",
    "sdr",
    "account-executive",
    "book-planner",
  ],
  publisher: ["social-operator"],
  designer: ["creative-director", "illustrator", "model-3d-designer"],
  "general-purpose": ["personal-assistant"],
};

export const LEGACY_AGENT_MAP: Readonly<Record<string, { agent: string; skill: string }>> =
  Object.fromEntries(
    Object.entries(LEGACY_AGENT_GROUPS).flatMap(([agent, olds]) =>
      olds.map((old) => [old, { agent, skill: old }] as const),
    ),
  );

/**
 * Agents that are EXPLICIT-TARGET ONLY: real, stored, dispatchable agents that
 * the CLASSIFIER must never pick out of free text. The only sanctioned way in is
 * a caller supplying an `explicitTarget` (the house rule "an explicit target
 * skips the classifier", read from the other side).
 *
 * `roadmap-decomposer` is the first member, and the reason the list exists. It is
 * now a skill of `builder` (skills are never classified into), so the entry only
 * keeps a LEGACY stored agent of that id (pre-migration data) unroutable.
 * Both its own definition and `RoadmapDecompositionService` promise "never
 * classified into" — but that promise lived ONLY as a sentence in the agent's
 * system prompt, never as a filter. So an ordinary roadmap task, whose text the
 * gate itself stamps with a "ZIBBY ROADMAP CONTEXT" footer full of
 * epic/roadmap wording, could out-score every real delivery target and route
 * here; the agent then correctly answered `[]` (not an epic to decompose), the
 * run produced no PR and no file, and the item died as "Run finished without
 * producing an artifact". The guarantee has to be structural, not a prompt.
 */
export const EXPLICIT_ONLY_AGENT_IDS: readonly string[] = [ROADMAP_DECOMPOSER_SKILL_ID];

/** True when `id` names an {@link EXPLICIT_ONLY_AGENT_IDS} agent. */
export function isExplicitOnlyAgent(id: string): boolean {
  return EXPLICIT_ONLY_AGENT_IDS.includes(id);
}

/**
 * What happens to a task's finished work — the operator's per-task choice in the
 * New Task dialog, the directed-task counterpart of a workflow's `outputs:` block.
 * Like the workflow sinks it is deterministic and system-owned (no agent, no
 * tokens); unlike them a task has no named `from` artifact, so the source is
 * implicit: a `pr` pushes the run's worktree branch, a `file` writes the run's
 * summary to the chosen destination.
 *
 *  - `pr`   — open a PR from the run's branch. Tier-2 (act-then-report): opened
 *             immediately when the run finishes, no approval gate. The url + line
 *             totals land on the outcome's {@link PrOutputSchema}.
 *  - `file` — write the result to a path in the project worktree (`dest: project`)
 *             or as a vault note (`dest: vault`). Tier-1, runs immediately.
 *  - `void` — explicitly produce no output (suppresses even a workflow's own
 *             declared `pr` output for this run).
 *
 * ABSENT on a task (the field is `optional`) means *inherit*, NOT void: a
 * workflow-routed task falls back to the workflow's declared `outputs:`, an
 * agent/orchestrator task to today's behaviour (no terminal delivery). "Didn't
 * choose" and "chose void" are two distinct states.
 *
 * Declared HERE — above {@link ClassifyTaskInputSchema} rather than beside the
 * task entity — because the required sink is also a ROUTING CONSTRAINT, not only a
 * post-run action: see that schema's `output` field.
 */
export const TaskOutputSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("pr") }),
  z.object({
    type: z.literal("file"),
    dest: z.enum(["project", "vault", "generated"]),
    to: z.string().min(1),
  }),
  z.object({ type: z.literal("void") }),
]);
export type TaskOutput = z.infer<typeof TaskOutputSchema>;

/**
 * Request body for the classifier: the free-text task plus any file/folder paths
 * the client already detected (strong routing hints — a `/media/…` path nudges
 * toward the media curator).
 */
export const ClassifyTaskInputSchema = z.object({
  text: z.string().min(1).max(8000),
  paths: z.array(z.string()).max(64).optional(),
  /**
   * The sink the finished work MUST land in, when the caller already knows it —
   * and therefore a hard constraint on which units may be ranked at all, not a
   * hint. `{ type: "pr" }` means "this task has to end in a PR-shaped code
   * change", which only a department's PR-capable workflow can honour; see
   * `TaskClassifierService.prCapableWorkflows`.
   *
   * The motivating failure: a JIRA-imported roadmap item is by construction
   * "implement this → PR", the roadmap gate already stamps `output: {type:"pr"}`
   * on the task it queues — and stage-2 routing then ranked the whole dev
   * roster anyway and picked `documentation-engineer`, an agent with no Bash that
   * cannot run a build, a test or a commit. The strongest available signal for
   * "this is implementation work" was being computed and then dropped on the
   * floor before routing. Carrying it here is what makes capability structural
   * rather than something an LLM leg is asked to infer from prose.
   *
   * Absent means unconstrained (the operator hasn't chosen a sink, or the task
   * genuinely has none) — NOT `void`, exactly as on {@link TaskOutputSchema}.
   */
  output: TaskOutputSchema.optional(),
});
export type ClassifyTaskInput = z.infer<typeof ClassifyTaskInputSchema>;

/**
 * Phase 11: how a classified task should EXECUTE. `single` is the default
 * agent/workflow/orchestrator dispatch; `loop` means the task asked to
 * iterate-until-satisfied and the classifier synthesized a loop proposal. `mode`
 * is an orthogonal overlay on the routing — the `target` always stays the maker
 * (agent/workflow/orchestrator); a synthesized loop has no stored loop id yet, so
 * it is NEVER a `target.kind: "loop"` at classify time (loop targets require a
 * persisted `.loop.md`). Persistence happens only on submit.
 */
export const TaskModeSchema = z.enum(["single", "loop"]);
export type TaskMode = z.infer<typeof TaskModeSchema>;

/**
 * Phase 11: a synthesized (un-persisted) loop definition the classifier proposes
 * when it detects a loop. It is the {@link CreateLoopInput} shape minus a committed
 * `id` — editable in the dialog's "Edit" disclosure before submit, then turned into
 * a real `<id>.loop.md` only when the operator confirms. The classifier writes
 * nothing; this is an in-memory proposal carried on the verdict.
 */
export const ProposedLoopSchema = z.object({
  objective: z.string().min(1),
  maker: MakerRefSchema,
  verifier: VerifierSpecSchema,
  maxIterations: z.number().int().positive(),
  instructions: z.string().min(1),
});
export type ProposedLoop = z.infer<typeof ProposedLoopSchema>;

/**
 * Phase 11: one of the task's detected paths resolved against the project registry
 * by the backend `matchProject` (Law 4 — read-only attribution). `project` is set
 * when the path lives inside a registered workspace root (→ the web shows
 * "scoped to <name>"); `null` when it is outside any project (→ the web offers a
 * gated "grant access" action that registers the folder). Resolution is
 * backend-only so the web never reimplements the diacritics-folded matcher.
 */
export const ResolvedPathSchema = z.object({
  path: z.string(),
  project: z.object({ id: ProjectIdSchema, name: z.string() }).nullable(),
});
export type ResolvedPath = z.infer<typeof ResolvedPathSchema>;

/**
 * NS2 F10 — the router's SECOND-best pick, carried alongside the winner.
 *
 * Exists because the routing signal we actually trust is the MARGIN between the
 * model's top two, not its absolute self-reported `confidence`: both numbers come
 * out of one completion and therefore share that model's calibration bias, so
 * their difference survives even where neither absolute value means much. A
 * relative "A vs B" is also the judgment an LLM makes well, unlike "how sure am I
 * on a 0..1 scale". See `TaskClassifierService.isAmbiguous`.
 *
 * `null` when the router named no alternative (or when the verdict came from the
 * deterministic keyword scorer, which does not report one).
 */
/** Which leg of the classifier produced a verdict — see {@link TaskRoutingSchema.leg}. */
export const RoutingLegSchema = z.enum(["router", "scorer", "fallback"]);
export type RoutingLeg = z.infer<typeof RoutingLegSchema>;

export const RoutingAlternativeSchema = z.object({
  target: TaskTargetSchema,
  /** 0–1, on the same scale as the winner's — only their difference is read. */
  confidence: z.number().min(0).max(1),
  /** One short human sentence for why this was the runner-up. */
  reason: z.string(),
});
export type RoutingAlternative = z.infer<typeof RoutingAlternativeSchema>;

/**
 * The router verdict the approval gate renders: the chosen target, a 0–1
 * confidence, a short human reason, the catalog terms that matched, and the full
 * candidate list so the user can override the destination.
 *
 * Phase 11 adds three additive/optional fields (an old-shaped response still
 * parses, defaults applied): `mode` (`single` vs a synthesized `loop`),
 * `proposedLoop` (the loop's editable loop proposal, `null` for single mode), and
 * `paths` (each detected path resolved to a project or `null`).
 *
 * NS2 F10 adds two more, same additive/defaulted posture: `runnerUp` (the
 * second-best pick) and `ambiguous` (the classifier's verdict that the top two are
 * too close to act on unattended).
 */
export const TaskRoutingSchema = z.object({
  target: TaskTargetSchema,
  /** 0–1; low values steer the user toward the manual picker. */
  confidence: z.number().min(0).max(1),
  /** One short human sentence explaining the choice. */
  reason: z.string(),
  /** Catalog terms that justified the match. */
  matchedTerms: z.array(z.string()),
  candidates: z.array(TaskTargetSchema).min(1),
  /** Phase 11: execute as a one-shot dispatch (`single`) or a synthesized loop. */
  mode: TaskModeSchema.default("single"),
  /** Phase 11: the synthesized loop proposal when `mode === "loop"`, else `null`. */
  proposedLoop: ProposedLoopSchema.nullable().default(null),
  /** Phase 11: detected paths resolved against the project registry. */
  paths: z.array(ResolvedPathSchema).default([]),
  /**
   * The classifier's advisory PROPOSAL of which of the target's `optionalTools`
   * look relevant to this task — a subset never invented outside that ceiling.
   * Advisory only: the operator's confirmed set (`CreateTaskInput.toolGrants`) is
   * independent of this and is what actually rides into dispatch. Defaults to
   * `[]` so an old-shaped response still parses.
   */
  toolGrants: z.array(z.string()).default([]),
  /** NS2 F10: the router's second-best pick, or `null` when it named none. */
  runnerUp: RoutingAlternativeSchema.nullable().default(null),
  /**
   * NS2 F10: the top two are too close (or the winner too weak) to act on
   * unattended — `TaskClassifierService.isAmbiguous`. Advisory: the verdict's
   * `target` is still the best available pick, so a caller that has a human in the
   * loop (the interactive preview) simply surfaces the doubt, while an autonomous
   * caller (the roadmap gate) treats it as the Tier-3 "surface and wait" trigger.
   * Defaults to `false` so an old-shaped response still parses.
   */
  ambiguous: z.boolean().default(false),
  /**
   * WHICH LEG produced this verdict — the observability field.
   *
   *  - `router`   — the `claude -p` LLM categorizer answered coherently.
   *  - `scorer`   — the router was UNUSABLE (missing CLI, timeout, unparseable
   *                 reply, an id outside the catalog) and the deterministic
   *                 {@link KeywordScorer} answered instead.
   *  - `fallback` — neither leg matched confidently; the terminal rule fired.
   *
   * Exists because a silent degradation to the scorer is invisible in the record
   * and reads exactly like a real decision. Two roadmap items both landed on
   * `documentation-engineer` with an identical `confidence: 0.55` and
   * `reason: "Matched catalog terms: code"` — a number only the scorer's curve can
   * produce (`0.42 + 0.13×1` for one matched term and a tie) — but nothing said so,
   * and diagnosing it meant reverse-engineering that arithmetic by hand. Recording
   * the leg turns that archaeology into a field read.
   *
   * Optional rather than defaulted: absent means "an old record that predates this
   * field", which is honestly different from any of the three legs.
   */
  leg: RoutingLegSchema.optional(),
});
export type TaskRouting = z.infer<typeof TaskRoutingSchema>;

/**
 * F2c — the persisted classification trace: the switchboard's STAGE-1 verdict
 * (the terminal unit that actually ran already lives on `ScheduledTask.target`/
 * `TaskRun.target`, so this is the "why", not a second target). `department` is
 * set only when stage-1 delegated to a department (a stage-2 `classifyWithinDepartment`
 * call happened); absent when stage-1 already named a concrete agent/workflow.
 * Optional/additive on both `ScheduledTask` and `TaskRun` — an old-shaped record
 * still parses with no trace, and the explicit `@mention` path never writes one
 * (nothing was actually classified).
 */
export const ClassificationTraceSchema = z.object({
  /** The switchboard's stage-1 pick — may itself be a `{kind:"department"}` verdict. */
  stage1: TaskTargetSchema,
  /** 0–1; the stage-1 verdict's confidence. */
  confidence: z.number().min(0).max(1),
  /** The stage-1 verdict's one-sentence reason. */
  reason: z.string(),
  /** Catalog terms that justified the stage-1 pick. */
  matchedTerms: z.array(z.string()),
  /** Set when stage-1 delegated to a department and stage-2 resolved the unit. */
  department: DepartmentIdSchema.optional(),
  /** Which leg produced the stage-1 verdict — see {@link TaskRoutingSchema.leg}. */
  leg: RoutingLegSchema.optional(),
  /**
   * The STAGE-2 verdict — how the department named at `stage1` chose the unit that
   * actually ran. Present only when a stage-2 pass happened (`department` set AND
   * the department owned 2+ units; a 0/1-owned roster resolves without classifying).
   *
   * Without this the record answered "which department, and why" but was silent on
   * the decision that picks the thing that runs — `resolveDepartmentTargetOrNull`
   * used to return `routing?.target ?? primary`, discarding the reason, the
   * confidence and the leg. That is the half of the trace whose absence made a
   * misroute undiagnosable from the files.
   */
  stage2: z
    .object({
      /** The unit stage 2 picked (also on `ScheduledTask.target` — here with its "why"). */
      target: TaskTargetSchema,
      confidence: z.number().min(0).max(1),
      reason: z.string(),
      leg: RoutingLegSchema.optional(),
      /**
       * How many candidates stage 2 actually ranked, AFTER any constraint filter.
       * A `1` here says the choice was forced by the constraint rather than won on
       * merit — the difference between "the router picked delivery" and "delivery
       * was the only PR-capable workflow dev owns".
       */
      rankedCandidates: z.number().int().min(0),
      /**
       * Set when a required sink narrowed the stage-2 catalog — the audit trail for
       * {@link ClassifyTaskInputSchema.output} having been enforced structurally.
       */
      constrainedBy: z.enum(["pr-output"]).optional(),
    })
    .optional(),
});
export type ClassificationTrace = z.infer<typeof ClassificationTraceSchema>;

/**
 * The three delayed-start presets the New Task dialog offers. The wire format is
 * always the *resolved* absolute `scheduledAt` epoch ms (the client turns a preset
 * into a timestamp — `now` → null), so the backend never has to know preset
 * semantics; this enum is shared only so both ends name the choices the same way.
 */
export const SchedulePresetSchema = z.enum(["now", "in-1h", "limit-reset"]);
export type SchedulePreset = z.infer<typeof SchedulePresetSchema>;

/**
 * Lifecycle of a deferred task. It waits at `scheduled` until its `scheduledAt`,
 * when the scheduler classifies and dispatches it — to `dispatched` (carrying the
 * started run's `runRef`) or `failed` (carrying a short reason). A user may
 * `cancel` it while it is still waiting.
 *
 * Phase 8 adds two pre-dispatch holds for the per-engagement budget guard:
 * `held` (over a budget cap — parked behind a Tier-3 `spend-past-cap` approval)
 * and `queued` (waiting for a machine-fuse slot — no approval).
 * Both release into `dispatched` once cleared; both are cancellable.
 */
export const ScheduledTaskStatusSchema = z.enum([
  "scheduled",
  "queued",
  "held",
  // The task was accepted and persisted, and its dispatch (Haiku titling + classify +
  // spawn) is running in the BACKGROUND — the interactive create path returns this
  // immediately so the New Task dialog can redirect to the run without waiting on the
  // spawn. It flips to `dispatched` once the run starts, or to `failed` if the
  // background dispatch can't route (no silent no-op — Law: a described task always
  // executes). Only the web dialog path produces it; server callers stay synchronous.
  "pending",
  "dispatched",
  "cancelled",
  "failed",
  // M8 dead-letter: a task whose dispatch threw a transient error and exhausted its
  // bounded retry/backoff budget. Terminal — distinct from `failed` (a one-shot or
  // permanent dispatch failure) so a repeatedly-failing task is surfaced for the
  // operator (briefing needs-you + a `task-dead-lettered` activity), never silent.
  "dead-letter",
  // The dispatched run finished `done` and the task's chosen `pr` output is now
  // waiting at the gate (a `task-output` approval) before the push. Durable — the
  // run already ended, so there is no live child; the task record IS the durable
  // state, so it survives a restart for free. Resolves to `dispatched` (the run's
  // outcome is written) once the operator approves or rejects the PR.
  "awaiting-output",
]);
export type ScheduledTaskStatus = z.infer<typeof ScheduledTaskStatusSchema>;

/**
 * ZB-04a / O-18 — WHO/WHAT created a task, stamped by the creator itself
 * (never client-asserted for the four server-side legs — Law 4, the same
 * posture as `roadmapItemId`):
 *
 *  - `operator`   — the CommandLine / New Task dialog (`TasksController`'s
 *                    default when nothing else names a source).
 *  - `department` — an explicit `@department` target (`rawTarget.kind ===
 *                    "department"` in `TaskSchedulerService.createTask`).
 *  - `chain`      — LEGACY (read-only): a subtask of the retired chain feature.
 *  - `channel`    — `ChannelTriageFlowService`'s Tier-1 dispatch.
 *  - `automation` — the automations `SchedulerService`'s `task` job kind.
 *  - `handoff`    — LEGACY (read-only): the retired handoff engine's dispatch.
 *  - `goal`       — the goal engine's `start-task` / `run-loop` (stamps `goalId`).
 *  - `inbox`      — a PR-inbox action (review, address comments, fix CI, CI triage,
 *                    rebase, stack update).
 *  - `monitor`    — a monitor watcher's fix task.
 *  - `project-ci` — the project CI watcher's red-run task.
 *  - `project-health` — the project health watcher's task.
 *  - `roadmap`    — the roadmap gate / decomposition.
 *  - `chat`       — the operator chat's `create_task` tool.
 *
 * Only `operator` / `department` may come over `POST /api/tasks` ({@link ClientTaskSourceSchema});
 * every other leg is stamped by its creator, and `TaskSchedulerService.createTask` refuses a
 * task without one. Older tasks are not re-attributed: the scheduler used to default an
 * absent source to `operator`, so earlier server-made tasks are stored as `operator`.
 */
export const TaskSourceSchema = z.enum([
  "operator",
  "department",
  "chain",
  "channel",
  "automation",
  "handoff",
  "goal",
  "inbox",
  "monitor",
  "project-ci",
  "project-health",
  "roadmap",
  "chat",
]);
export type TaskSource = z.infer<typeof TaskSourceSchema>;

/** The sources a client may claim on `POST /api/tasks` (Law 4: the rest are server-stamped). */
export const ClientTaskSourceSchema = TaskSourceSchema.extract(["operator", "department"]);

/**
 * The structured result of a task whose output opened a PR — the reference the run
 * detail's "Výstup úkolu" surface renders: the PR url plus the branch's line-change
 * totals (green/red counts, no diffstat body). Computed at PR-open time from
 * `git diff --numstat`; absent on non-PR outputs and every outcome predating it.
 */
export const PrOutputSchema = z.object({
  url: z.string().min(1),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  /** Per-file rows of the same diff; absent on outcomes predating them. */
  files: z.array(DiffFileSchema).optional(),
  /** The PR's head branch; absent on outcomes predating it. */
  branch: z.string().min(1).optional(),
});
export type PrOutput = z.infer<typeof PrOutputSchema>;

/**
 * Phase 129 P2 — lifecycle of a PR-inbox code review (`ScheduledTask.prReview`):
 * `running` → the agent works; `awaiting-approval` → parked as a Tier-3 "Post review
 * to GitHub" approval; `posted`/`discarded` → decided; `failed` → the run errored or
 * left no review artifact (nothing is ever drafted from filler).
 */
export const PrReviewStateSchema = z.enum([
  "running",
  "awaiting-approval",
  "posted",
  "discarded",
  "failed",
]);
export type PrReviewState = z.infer<typeof PrReviewStateSchema>;

/**
 * todo-11 — lifecycle of a PR-inbox rebase (`ScheduledTask.prRebase`): `running` → the
 * `rebase-resolver` agent rebases in the run's worktree; `awaiting-approval` → its report
 * is parked as a `pr-rebase` force-push approval (pending when conflicts were resolved,
 * approved on the spot when there were none); `pushed` → force-pushed with lease;
 * `discarded` → rejected, nothing pushed; `failed` → the run errored, left no report, or
 * the push was refused.
 */
export const PrRebaseStateSchema = z.enum([
  "running",
  "awaiting-approval",
  "pushed",
  "discarded",
  "failed",
]);
export type PrRebaseState = z.infer<typeof PrRebaseStateSchema>;

/**
 * PR inbox redesign — lifecycle of "Address review comments" (`ScheduledTask.prAddressComments`):
 * same states as a rebase. `running` → the agent commits fixes in the run's worktree;
 * `awaiting-approval` → its report is parked as a `pr-address-comments` push approval (approved
 * on the spot for `Addressed: all` on a clicked run; never for an auto-started one, todo-16); `pushed` → fast-forwarded onto the PR head; `discarded`;
 * `failed` → errored, no report, no new commits, or the push was refused. With the in-run gate
 * (docs/plans/workflow-branching.md) approval lands on `approved`; the finished run then pushes.
 */
export const PrAddressCommentsStateSchema = z.enum([
  "running",
  "awaiting-approval",
  /** The operator approved the in-run gate; the run continues (file phase), then the terminal hook pushes + posts. */
  "approved",
  "pushed",
  "discarded",
  "failed",
]);
export type PrAddressCommentsState = z.infer<typeof PrAddressCommentsStateSchema>;

/**
 * "Fix CI" (`ScheduledTask.prFixCi`): same lifecycle as a rebase / address-comments, plus
 * `not-code` → the run finished with `Fixed: not code` and no commits: CI fails outside the code,
 * so there is nothing to fix (a success, not a failure).
 */
export const PrFixCiStateSchema = z.enum([...PrRebaseStateSchema.options, "not-code"]);
export type PrFixCiState = z.infer<typeof PrFixCiStateSchema>;

/** `ScheduledTask.prCiTriage` lifecycle (see the field). */
export const PrCiTriageStateSchema = z.enum([
  "running",
  "triaged",
  "awaiting-approval",
  "rerun",
  "fix-started",
  "parked",
  "discarded",
  "failed",
]);
export type PrCiTriageState = z.infer<typeof PrCiTriageStateSchema>;

/** The triage agent's overall classification of a PR's failing CI. */
export const PrCiTriageVerdictSchema = z.enum(["flaky", "infra", "code", "unclear"]);
export type PrCiTriageVerdict = z.infer<typeof PrCiTriageVerdictSchema>;

/** One reply ZIBBY posts on a review thread after the fixes are pushed (GraphQL thread node id or GitLab discussion id + body). */
export const PrThreadReplySchema = z
  .object({
    threadId: z.string().regex(/^(?:PRRT_[\w-]+|[0-9a-f]{40})$/),
    body: z.string().trim().max(500),
    /** Only for a thread the `address` phase marked `done in <sha>`: ZIBBY resolves it after the reply. */
    resolve: z.boolean().optional(),
    /** Brief for a follow-up issue (what, why, agreed assignee/team/labels); the body then holds `{{ISSUE}}`. */
    followUp: z.string().trim().max(4000).optional(),
  })
  .strict();
export type PrThreadReply = z.infer<typeof PrThreadReplySchema>;

/** A reply the operator approved (possibly edited) for one review thread; empty body = resolve only. */
export const OperatorThreadReplySchema = z
  .object({
    threadId: z.string().regex(/^(?:PRRT_[\w-]+|[0-9a-f]{40})$/),
    body: z.string().trim().max(65536),
    resolve: z.boolean(),
    /** Brief for a follow-up issue ZIBBY files before posting; empty / absent = no issue. */
    followUp: z.string().trim().max(4000).optional(),
  })
  .strict();
export type OperatorThreadReply = z.infer<typeof OperatorThreadReplySchema>;

/** What the address phase did with one review thread. */
export const PrThreadOutcomeSchema = z.object({
  threadId: z.string().regex(/^(?:PRRT_[\w-]+|[0-9a-f]{40})$/),
  kind: z.enum(["done", "skipped", "question", "followup"]),
  note: z.string().max(500),
});
export type PrThreadOutcome = z.infer<typeof PrThreadOutcomeSchema>;

/**
 * How a task's dispatched run ended: a terminal verdict plus a short, readable
 * summary (an excerpt of the run's `summary.md` result, else its last log line / stage tally).
 */
export const TaskOutcomeSchema = z.object({
  status: z.enum(["done", "error"]),
  summary: z.string(),
  finishedAt: IsoDateTimeSchema,
  /**
   * Set when the task's `pr` output opened a PR (now Tier-2 — opened immediately, no
   * gate): the url + the branch's `+/−` line totals. The enrichment lifts it onto the
   * run view as `prOutput` so the detail shows just the link and the coloured counts.
   */
  pr: PrOutputSchema.optional(),
});
export type TaskOutcome = z.infer<typeof TaskOutcomeSchema>;

/**
 * A task whose dispatch was deferred to a future `scheduledAt`. Persisted as one
 * JSON file per id; the scheduler tick fires it when due (classify → start a run).
 */
/** How urgently a task or ticket is drained from its queue; absent = `normal`. */
export const TaskPrioritySchema = z.enum(["high", "normal", "low"]);
export type TaskPriority = z.infer<typeof TaskPrioritySchema>;

/** Sort key of a {@link TaskPriority}: lower drains first. */
export function priorityRank(priority?: TaskPriority): 0 | 1 | 2 {
  if (priority === "high") return 0;
  return priority === "low" ? 2 : 1;
}

/** The stuck-run watcher's state for a task's run (no log activity). */
export const StuckStateSchema = z.object({
  /** Automatic restarts made so far. */
  restarts: z.number().int().nonnegative(),
  lastRestartAt: IsoDateTimeSchema.optional(),
  /** The run was stopped and its continue is still owed. */
  pendingRestart: z.literal(true).optional(),
  /** Set when the watcher stopped the run for good: it waits for the operator. */
  gaveUpAt: IsoDateTimeSchema.optional(),
  /** How long the run had been silent. */
  idleMinutes: z.number().int().nonnegative(),
});
export type StuckState = z.infer<typeof StuckStateSchema>;

export const ScheduledTaskSchema = z.object({
  id: z.string().min(1),
  /** Optional short human name; `""` when the user left it blank. */
  title: z.string().default(""),
  text: z.string().min(1).max(8000),
  paths: z.array(z.string()).default([]),
  /**
   * Phase 108: the operator's CONFIRMED tool-grant set, persisted so a
   * held/queued/pending/deferred task still carries it into the eventual
   * dispatch — mirrors how `paths`/`output` already travel. Intersected against
   * the resolved target's `optionalTools` ceiling SERVER-SIDE at dispatch time
   * (never trusted blindly). Defaults to `[]` so an old-shaped record still parses.
   */
  toolGrants: z.array(z.string()).default([]),
  /**
   * todo-8 handover: the existing local branch the run's worktree is cut from (the
   * original run's branch). Server-set only — never part of the create contract.
   */
  baseBranch: z.string().optional(),
  /**
   * Server-set only: the PR/MR target for a stacked roadmap release (the parent
   * item's branch). Never part of the create contract.
   */
  prBaseBranch: z.string().optional(),
  /** Phase: the uploaded attachment set this task references (see AttachmentSchema). */
  attachmentSetId: z.string().optional(),
  /** Durable, displayable metadata for the referenced set (empty when none). */
  attachments: z.array(AttachmentSchema).default([]),
  /** Absolute epoch ms the task should fire at. */
  scheduledAt: z.number().int().positive(),
  status: ScheduledTaskStatusSchema,
  createdAt: IsoDateTimeSchema,
  /** Drain order among queued tasks; absent = `normal`. */
  priority: TaskPrioritySchema.optional(),
  /** Server-set by the stuck-run watcher. */
  stuck: StuckStateSchema.optional(),
  /**
   * The engagement this task was attributed to (Phase 8), resolved
   * deterministically by `matchProject` before dispatch. Drives the budget guard,
   * the concurrency queue, briefing grouping and triage tagging. Attribution only,
   * never authorization (Law 4) — a matched project gains the task a label, nothing
   * more.
   */
  projectId: z.string().optional(),
  /**
   * The roadmap item (issue) this task was released for — the REVERSE of
   * `RoadmapItem.runs[].taskId`, so a run can name the issue it solves without
   * scanning every project's roadmap. Written server-side by
   * `RoadmapGateService.release()` immediately after the task is created;
   * absent on every task that didn't come from the roadmap (the overwhelming
   * majority) and on every task released before this field existed.
   *
   * Deliberately NOT part of `CreateTaskInput`: this is provenance, the same
   * class as {@link projectId}, and provenance is server-derived, never
   * client-asserted (Law 4). A forgeable "this task belongs to issue X" would
   * let inbound content attach itself to work it has no relation to.
   *
   * Keyed on the TASK id rather than the run id on purpose — `runs[].runRef` is
   * only written when the release actually dispatched (a `queued`/`held`/
   * `pending` release has none, and nothing backfills it), while `taskId` is
   * always present on both sides.
   */
  roadmapItemId: z.string().optional(),
  /**
   * An operator "continue" of this task's failed/interrupted run, waiting in the
   * queue for a run slot like any dispatch (status `queued`). The drain continues
   * `runRef` in place (a workflow/loop) or re-runs it (an agent) instead of starting
   * a fresh run; cleared once dispatched. `parked`: the run is a parked/paused
   * workflow or loop that no longer holds a run slot (after a restart, or it started
   * uncounted); the drain resumes it in place under a fresh slot.
   */
  continueRun: z
    .object({
      kind: z.enum(["agent", "workflow", "loop"]),
      runRef: z.string().min(1),
      note: z.string().optional(),
      parked: z.boolean().optional(),
      /** With `parked`: skip the parked phase (continue at the next) instead of resuming it. */
      skip: z.boolean().optional(),
    })
    .optional(),
  /**
   * Human label for {@link roadmapItemId}, snapshotted at release time: the
   * item's external key when it has one (`CZ3TDR1-524`), else its name. Stored
   * rather than resolved so the run stays self-describing — the archive can
   * still say what a run came from after the item is renamed or deleted, and no
   * run-read has to reach into the roadmap store (which would close a module
   * cycle: the roadmap module already depends on tasks).
   */
  roadmapItemLabel: z.string().max(512).optional(),
  /**
   * The task that opened the PR this review pass addresses. Server-written provenance (set by
   * `InboxAddressCommentsService.start`), never part of `CreateTaskInput`.
   */
  reworkOfTaskId: z.string().min(1).optional(),
  /** Server-stamped from `CreateTaskInput.projectTodo`: `text` is the line at create time. */
  projectTodo: ProjectTodoRefSchema.extend({ text: z.string() }).optional(),
  /** Persisted so a queued or deferred task still starts from that run's output. */
  fromRunRef: FromRunRefSchema.optional(),
  /**
   * LEGACY (read-only): the parent of a subtask created by the retired chain feature.
   * Nothing creates subtasks any more, but old task files keep this field and it
   * must keep parsing; the `GET /api/tasks/parents` read model still groups by it.
   */
  parentTaskId: z.string().optional(),
  /**
   * O-18 — who/what created this task (see {@link TaskSourceSchema}). Stamped by
   * the creator, never client-asserted for the four server-side legs (Law 4);
   * the operator/department legs are resolved inside
   * `TaskSchedulerService.createTask` itself. Absent on every task that
   * predates this field.
   */
  source: TaskSourceSchema.optional(),
  /** Persisted only when true: this task ran past the concurrency cap. */
  immediate: z.literal(true).optional(),
  /** The automation that fired this task (stamped by the automation scheduler). */
  automationId: z.string().min(1).optional(),
  /** The goal whose engine started this task (`source: "goal"`). */
  goalId: z.string().min(1).optional(),
  /** The firing automation's engine override (wins over the agent's) for an agent target. */
  engine: AiEngineSchema.optional(),
  engineModel: z.string().min(1).optional(),
  /**
   * ZB-04a / O-06 — the department this task's dispatched unit belongs to,
   * stamped at DISPATCH time (never on creation — a scheduled/held/queued task
   * has no resolved unit yet) by both the classifier's stage-1 department
   * verdict and an explicit `@department` target
   * (`TaskSchedulerService.dispatch`'s `ownerDepartmentOf`). Drives the
   * `GET /api/tasks/parents` department filter, the department "subtasks" tab
   * (`GET /api/departments/:id/subtasks`) and spend-by-department (O-06).
   * Deliberately NOT part of `CreateTaskInput`, the same posture as
   * {@link roadmapItemId} — this is provenance, server-derived only.
   */
  department: DepartmentIdSchema.optional(),
  /** Set on `held`: why the budget guard parked it (e.g. "project-daily cap reached"). */
  heldReason: z.string().optional(),
  /**
   * Phase 9: set when the pre-dispatch limit guard re-deferred this task because the
   * usage window was exhausted. The task is re-persisted as `scheduled` with
   * `scheduledAt = resumeAt`, so the existing tick re-fires it when the window
   * resets — no new status. `"limit"` is the only value; absent on operator-scheduled
   * tasks, so the briefing/feed can tell "waiting on the window" from a chosen time.
   */
  deferredReason: z.enum(["limit"]).optional(),
  /** Phase 9: how many times the limit guard has re-deferred this task (diagnostic). */
  limitDeferrals: z.number().int().nonnegative().optional(),
  /** M8: how many times a transient dispatch error retried; at the cap the task dead-letters. */
  attempts: z.number().int().nonnegative().optional(),
  /** Set on `held`: the `spend-past-cap` approval gating the override. */
  approvalId: z.string().optional(),
  /** Set once dispatched: the classifier's chosen target. */
  target: StoredTaskTargetSchema,
  /**
   * F2c — set once dispatched via the undirected classify path: the switchboard's
   * stage-1 verdict trace (see {@link ClassificationTraceSchema}). Absent for an
   * explicit target (nothing was classified) and for any pre-F2c record.
   */
  classification: ClassificationTraceSchema.optional(),
  /**
   * The operator's chosen terminal output (the dialog selector). Absent = inherit
   * (workflow → its own `outputs:`, agent/orchestrator → none). Carried so the
   * dispatch and the terminal-state output gate both see the same choice.
   */
  output: TaskOutputSchema.optional(),
  /**
   * Set when an agent/orchestrator task parks at the `pr` output gate
   * (`status: "awaiting-output"`). Captured at terminal-`done` while the worktree
   * is provably alive, so the push at approval time can run from the repo against a
   * branch ref that outlives a reaped worktree (commit ≠ push). Cleared on resolve.
   */
  pendingOutput: z
    .object({
      /** The run branch to push (the work is already committed onto it). */
      branch: z.string().min(1),
      /** The git repo dir to push from (the worktree may be gone by approval time). */
      repoPath: z.string().min(1),
      /** The `task-output` approval gating the push. */
      approvalId: z.string().min(1),
      /** The PR title, composed at park time. */
      title: z.string().min(1),
      /**
       * The PR body, composed at park time (the run summary + the branch's diffstat).
       * Held here so the push needs neither the worktree nor a recomputed diff at
       * approval time — durable across restart and worktree cleanup.
       */
      body: z.string(),
    })
    .optional(),
  /**
   * Phase 129 P2 — set on a `code-reviewer` task started from the PR inbox ("Do code
   * review"). Provenance, server-written only (like {@link roadmapItemId}), never
   * part of `CreateTaskInput`. At terminal `done` the review artifact is read into
   * `body` and parked as a Tier-3 `pr-review` approval (`approvalId`); approving posts
   * it to GitHub with the review event the operator picks (`COMMENT` when none), rejecting discards it.
   */
  prReview: z
    .object({
      repo: z.string().min(1),
      number: z.number().int().positive(),
      url: z.string().min(1),
      state: PrReviewStateSchema,
      body: z.string().optional(),
      approvalId: z.string().optional(),
      note: z.string().optional(),
      /** todo-22 — the PR head read at start: every phase reviews it, inline comments pin to it (`commit_id`). */
      headSha: z
        .string()
        .regex(/^[0-9a-f]{40}$/)
        .optional(),
      /** When the review reached GitHub (`posted`) — the inbox hides "Review" until the PR changes after it. */
      finishedAt: IsoDateTimeSchema.optional(),
      /**
       * todo-16 — started by the PR automation heartbeat (`autoReview`), not an operator click.
       * Server-written only; posting stays behind the same `pr-review` approval gate.
       */
      auto: z.literal(true).optional(),
      /** Where the PR sits in the autonomy tree (its teams, or its company): the review's autonomy sign-off resolves here. */
      autonomyAt: z.array(AutonomyLocationSchema).max(50).optional(),
    })
    .optional(),
  /**
   * todo-11 — set on a rebase task started from the PR inbox ("Rebase").
   * Server-written provenance (like `prReview`), never part of `CreateTaskInput`.
   * `head`/`base`/`headSha` are read from GitHub at the click; `headSha` is the
   * force-with-lease expectation. `conflictAtStart` = GitHub did not report the PR as
   * cleanly mergeable then, so the push is always gated. `worktree` is the run's
   * worktree, recorded at terminal so the approval runner can push from it.
   */
  prRebase: z
    .object({
      repo: z.string().min(1),
      number: z.number().int().positive(),
      url: z.string().min(1),
      head: z.string().min(1),
      base: z.string().min(1),
      headSha: z.string().min(1),
      conflictAtStart: z.boolean(),
      /** How the base was brought in: `merge` (default) or `rebase`. */
      method: z.enum(["merge", "rebase"]).optional(),
      /** What started the rebase; absent = `click` (the operator). */
      trigger: z.enum(["click", "roadmap-stack"]).optional(),
      /** Stacked PR: head sha of the newest already-merged parent PR found in this branch; the rebase goes `--onto` it. */
      stackBoundary: z
        .string()
        .regex(/^[0-9a-f]{40}$/)
        .optional(),
      /** Number of that merged parent PR. */
      stackParent: z.number().int().positive().optional(),
      state: PrRebaseStateSchema,
      report: z.string().optional(),
      worktree: z.string().optional(),
      /** The worktree HEAD ZIBBY read when parking the approval; the only sha it pushes. */
      rebasedSha: z
        .string()
        .regex(/^[0-9a-f]{40}$/)
        .optional(),
      approvalId: z.string().optional(),
      note: z.string().optional(),
    })
    .optional(),
  /**
   * PR inbox redesign — set on a `pr-address-comments` task ("Address review comments").
   * Server-written like `prRebase`; `headSha` is the head the operator clicked on — the push
   * must fast-forward from it. `fixedSha` = the worktree HEAD ZIBBY read when parking; the only
   * sha it pushes.
   */
  prAddressComments: z
    .object({
      repo: z.string().min(1),
      number: z.number().int().positive(),
      url: z.string().min(1),
      head: z.string().min(1),
      base: z.string().min(1),
      headSha: z.string().min(1),
      /** The PR author is the operator — autonomy may then push onto any head, not only `zibby/*`. */
      ownPr: z.boolean().optional(),
      state: PrAddressCommentsStateSchema,
      report: z.string().optional(),
      worktree: z.string().optional(),
      fixedSha: z
        .string()
        .regex(/^[0-9a-f]{40}$/)
        .optional(),
      approvalId: z.string().optional(),
      /** The workflow run parked at its `describe` gate (set when the gate presented the approval); absent = legacy post-run park. */
      gateRunId: z.string().optional(),
      note: z.string().optional(),
      /** Thread replies `github-commenter` drafted (validated at park time); posted only after the push. */
      outcomes: z.array(PrThreadOutcomeSchema).max(100).optional(),
      replies: z
        .array(z.union([PrThreadReplySchema, OperatorThreadReplySchema]))
        .max(100)
        .optional(),
      /** Refreshed PR title + body from the documentation phase; applied to GitHub after the push. */
      description: z.object({ title: z.string().min(1), body: z.string().min(1) }).optional(),
      /** Why updating the PR description failed (empty / absent = updated or nothing to update). */
      descriptionNote: z.string().optional(),
      /** When the push + follow-up finished (`pushed`) — the inbox hides "Address" until the PR changes after it. */
      finishedAt: IsoDateTimeSchema.optional(),
      /** How many replies reached GitHub, and why any did not. */
      replied: z.number().int().nonnegative().optional(),
      repliesNote: z.string().optional(),
      /** Threads ZIBBY resolved after replying (only `resolve: true` replies that were posted). */
      resolved: z.number().int().nonnegative().optional(),
      /** Logins whose latest review was "Changes requested" and got a fresh review request. */
      reviewersRequested: z.array(z.string()).optional(),
      /** Why resolving or re-requesting review (partly) failed. */
      followUpNote: z.string().optional(),
      /** The follow-up issue filing that runs between the push and the replies (the recipe's `file` phase, docs/plans/workflow-branching.md). */
      followUps: z
        .object({
          state: z.enum(["filing", "done", "failed"]),
          created: z
            .array(z.object({ threadId: z.string(), key: z.string(), url: z.string() }))
            .optional(),
          note: z.string().optional(),
        })
        .optional(),
      /**
       * todo-16 — started by the PR automation heartbeat (`autoAddressComments`), not an operator
       * click. Server-written only. Such a run never auto-pushes: even `Addressed: all` parks the
       * push approval (Tier 3 — nobody clicked).
       */
      auto: z.literal(true).optional(),
      /** Where the PR sits in the autonomy tree (its teams, or its company): the autonomy push/replies resolve here. */
      autonomyAt: z.array(AutonomyLocationSchema).max(50).optional(),
    })
    .optional(),
  /**
   * Set on a Fix CI task ("Fix CI"). Server-written like `prAddressComments`, minus the
   * reply fields. `ownPr` = the PR author is the operator (only then is the fix auto-pushed).
   */
  prFixCi: z
    .object({
      repo: z.string().min(1),
      number: z.number().int().positive(),
      url: z.string().min(1),
      head: z.string().min(1),
      base: z.string().min(1),
      headSha: z.string().min(1),
      ownPr: z.boolean().optional(),
      state: PrFixCiStateSchema,
      report: z.string().optional(),
      worktree: z.string().optional(),
      fixedSha: z
        .string()
        .regex(/^[0-9a-f]{40}$/)
        .optional(),
      approvalId: z.string().optional(),
      note: z.string().optional(),
      finishedAt: IsoDateTimeSchema.optional(),
      /**
       * Started by the PR automation heartbeat (`autoFixCi`), not an operator click. Server-written
       * only. Such a run is never auto-pushed by the "click" rule: even `Fixed: all` parks the push
       * approval, unless Autonomy is on (the `byAutonomy` path) and it is the operator's own PR.
       */
      auto: z.literal(true).optional(),
      /** The CI triage task that led to this fix, when the heartbeat started it. */
      triageTaskId: z.string().optional(),
      /** Where the PR sits in the autonomy tree: the fix's push approval resolves its level here. */
      autonomyAt: z.array(AutonomyLocationSchema).max(50).optional(),
    })
    .optional(),
  /**
   * todo-10 — set on a base-branch "Fix CI" task (`POST /api/project-ci/:projectId/fix`): the
   * project and the red commit it fixes. Server-written; an open one blocks a second click.
   */
  baseFixCi: z.object({ projectId: z.string().min(1), headSha: z.string().min(1) }).optional(),
  /**
   * Set on a CI triage task (the cheap read-only first step of the CI auto-fix). Server-written.
   * - `running` — the triage agent is working;
   * - `triaged` — the verdict was parsed, the heartbeat decides what follows;
   * - `awaiting-approval` — a CI rerun waits for the operator (Autonomy off);
   * - `rerun` — the failed GitHub Actions jobs were re-run;
   * - `fix-started` — handed to Fix CI (`fixTaskId`);
   * - `parked` — the automation gave up and told the operator;
   * - `discarded` — the rerun approval was rejected;
   * - `failed` — no / invalid report, or the rerun errored.
   */
  prCiTriage: z
    .object({
      repo: z.string().min(1),
      number: z.number().int().positive(),
      url: z.string().min(1),
      head: z.string().min(1),
      headSha: z.string().min(1),
      /** Non-ignored failing check names the heartbeat saw. */
      failingChecks: z.array(z.string()).max(100),
      /** The CI result being triaged. */
      ciCompletedAt: IsoDateTimeSchema.optional(),
      state: PrCiTriageStateSchema,
      verdict: PrCiTriageVerdictSchema.optional(),
      report: z.string().optional(),
      approvalId: z.string().optional(),
      rerunAt: IsoDateTimeSchema.optional(),
      fixTaskId: z.string().optional(),
      note: z.string().optional(),
      /** Where the PR sits in the autonomy tree: the rerun's Autonomy check resolves here. */
      autonomyAt: z.array(AutonomyLocationSchema).max(50).optional(),
    })
    .optional(),
  /** Set once dispatched: the started agent-run / workflow-run id. */
  runRef: z.string().optional(),
  /** Set on `failed`: a short reason. */
  error: z.string().optional(),
  /**
   * Written back once the dispatched run reaches a terminal state. `status` is
   * the run's verdict (`interrupted` and a failed workflow both map to `error`);
   * the task-level `status` enum is untouched — `failed` keeps meaning the
   * DISPATCH failed, while a dispatched run that errored lands here.
   */
  outcome: TaskOutcomeSchema.optional(),
});
export type ScheduledTask = z.infer<typeof ScheduledTaskSchema>;

/**
 * Request body for creating a task. `title` is an optional short name. A future
 * `scheduledAt` (absolute epoch ms) defers the task; a null/absent (or past) value
 * dispatches it immediately.
 */
export const CreateTaskInputSchema = z.object({
  title: z.string().max(200).optional(),
  text: z.string().min(1).max(8000),
  /**
   * The text to ROUTE on, when it differs from the text to RUN on. Absent (the
   * ordinary case) → `text` is used for both.
   *
   * Exists for exactly one shape of caller: one that wraps the operator's/issue's own
   * words in system framing an ACTOR needs but a RANKER must not see. The roadmap gate
   * is that caller — it appends a trust-boundary footer (`buildRoadmapTaskText`) whose
   * prose about instructions and generated content overlaps agent descriptions far more
   * than it overlaps any real task, and that footer measurably decided a misroute. It
   * therefore sets this to the item's bare name + description
   * (`buildRoadmapRoutingText`) while `text` keeps the framing.
   *
   * Routing-only by contract: nothing dispatches, logs or displays this — the run
   * always sees `text`.
   */
  routingText: z.string().min(1).max(8000).optional(),
  paths: z.array(z.string()).max(64).optional(),
  /** Phase: reference a previously-uploaded attachment set (POST /tasks/attachments). */
  attachmentSetId: z.string().optional(),
  scheduledAt: z.number().int().positive().nullish(),
  /**
   * The operator's chosen terminal output for this task (PR / file / void). Absent =
   * inherit (see {@link TaskOutputSchema}). The dialog selector sets it; the
   * scheduler threads it into dispatch and the terminal output gate.
   */
  output: TaskOutputSchema.optional(),
  /**
   * Phase 11: a pre-chosen dispatch target that bypasses classification — used by
   * the unified composer for a SCHEDULED loop, where the loop is created up front
   * and the task carries its `{ kind: "loop", id }` target so the scheduler's
   * defer/limit/budget machinery owns it (an immediate loop starts the loop run
   * directly instead). The scheduler already accepts an `explicitTarget`; this
   * threads it from the wire. Attribution stays server-derived (Law 4) — this is a
   * dispatch destination, not a project assertion.
   */
  target: TaskTargetSchema.optional(),
  /**
   * Task 8: the operator's explicit team tag, carried alongside (never inside)
   * `target` — deliberately NOT a `TaskTarget` variant. `target` answers WHO runs
   * this (agent/workflow/loop/department/orchestrator); `teamId` is INTENDED to
   * answer WHAT it can see, by wiring the `zibby-kb` MCP server's
   * team-knowledge-base scope the same way a chat turn's tagged team does.
   *
   * Fix round (final review): today it is accepted but INERT on the task path —
   * nothing on the API reads it. It is the seam a later branch builds on, not
   * live wiring: the task composer doesn't even offer the `@team` mention (see
   * `CommandLine`'s `allowTeamMentions` prop), and even if a caller set this
   * directly over the wire, a task's dispatched run has no field to carry it
   * through to `KbScopeService.rootsForRun`. Wiring it needs a new field on each
   * of three persisted schemas that don't have one today —
   * `ScheduledTaskSchema` (this task itself, the earliest point the tag would
   * otherwise die), `WorkflowRunSchema`, and `LoopRunSchema` — plus
   * `rootsForRun` extended to prefer that explicit tag over the project's own
   * team. That work is deliberately deferred to a later branch.
   */
  teamId: TeamIdSchema.optional(),
  /**
   * The operator's CONFIRMED tool-grant set for this run — independent of
   * `TaskRouting.toolGrants` (the classifier's advisory proposal). The New Task
   * composer pre-checks the proposal but the operator may edit it; this field is
   * what actually rides into dispatch and is intersected against the resolved
   * target's `optionalTools` ceiling server-side (never trusted blindly).
   */
  toolGrants: z.array(z.string()).optional(),
  /**
   * O-18 — the client's own source claim: only `operator` / `department`
   * ({@link ClientTaskSourceSchema}); absent = `TasksController` stamps `operator`, or
   * `department` for an explicit `@department` target. Server-side creators stamp their
   * own (wider) source through the scheduler's server input, never through this schema.
   */
  source: ClientTaskSourceSchema.optional(),
  /**
   * Run past the concurrency cap (no run slot). Budget, limits and gates still apply.
   * Operator-set; also forced on server-side for every `source: "automation"` task
   * (those runs never count toward the run-slot cap). A `source: "goal"` task is NOT immediate:
   * it takes a slot and queues like an operator task. Triage never sets it.
   */
  immediate: z.boolean().optional(),
  /** Drain order among queued tasks; absent = `normal`. */
  priority: TaskPrioritySchema.optional(),
  /** The automation firing this task — set only by the automation scheduler. */
  automationId: z.string().min(1).optional(),
  /** The goal starting this task — set only by the goal engine. */
  goalId: z.string().min(1).optional(),
  /** The automation's engine override, forwarded to an agent target's run (see `Automation.engine`). */
  engine: AiEngineSchema.optional(),
  engineModel: z.string().min(1).optional(),
  /**
   * The TODO note this task was created from (the new-task sheet's `todo` preset). After the
   * task is created the server stamps that note `handled` — a missing note is ignored and a
   * failed write never fails the create. Not persisted on the task.
   */
  todoId: z.string().min(1).optional(),
  /**
   * The project TODO line this task was played from. The server keeps it only while the line is
   * open, and ticks the line when the run ends `done`.
   */
  projectTodo: ProjectTodoRefSchema.optional(),
  /** Start from this run's output: it is copied into the new run's `context/from-run/`. */
  fromRunRef: FromRunRefSchema.optional(),
});
export type CreateTaskInput = z.infer<typeof CreateTaskInputSchema>;

/**
 * Outcome of `createTask`: the task was dispatched right away (→ a live run the
 * client can open), accepted with its dispatch still running in the background (→ a
 * `pending` task the client redirects to by id), or parked for later (→ the persisted
 * scheduled task). The interactive (dialog) path returns `pending`; synchronous
 * server callers return `dispatched`/`scheduled` exactly as before.
 */
export const CreateTaskResultSchema = z.discriminatedUnion("outcome", [
  z.object({
    outcome: z.literal("dispatched"),
    runRef: z.string().min(1),
    target: TaskTargetSchema,
    /** The persisted task record the run was born linked to (outcome lands on it). */
    task: ScheduledTaskSchema,
  }),
  z.object({
    outcome: z.literal("pending"),
    /**
     * The persisted `pending` task whose dispatch is running in the background. It has
     * no `runRef` yet — the client redirects to `/runs?run=<task.id>` and the feed
     * row flips from this task to its run in place (selection follows `taskId`).
     */
    task: ScheduledTaskSchema,
  }),
  z.object({
    outcome: z.literal("scheduled"),
    task: ScheduledTaskSchema,
  }),
]);
export type CreateTaskResult = z.infer<typeof CreateTaskResultSchema>;
