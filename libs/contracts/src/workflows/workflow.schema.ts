import { z } from "zod";
import { AgentIdSchema, AgentModelSchema, AgentThinkingSchema } from "../agents/agent.schema";
import { AiEngineSchema, OpenAiTextModelSchema } from "../ai-providers/ai-providers.schema";
import { AvatarSchema } from "../common.schema";
import { DepartmentIdSchema } from "../departments/department.schema";
import { SkillIdSchema } from "../skills/skill.schema";
import { StageVerdictSchema } from "./stage-verdict.schema";

/**
 * A workflow's `id` — same restrictive filename-safe shape as `AgentIdSchema`
 * (mirrors `ProjectIdSchema`/`SkillIdSchema`, both `= AgentIdSchema` aliases).
 * A naming alias only — NOT a branded type (see `docs/plans/entity-id-refactor.md`
 * for the owning effort on that). Used to label fields that hold a workflow id
 * (rather than an agent id) without changing the accepted shape.
 */
export const WorkflowIdSchema = AgentIdSchema;

/**
 * One rung of the loop's escalation ladder: the model/thinking override applied
 * to a retry attempt (rung n applies to retry n, 1-based; later retries clamp
 * to the last rung). Both fields optional — escalate only what changes.
 */
export const PhaseEscalationSchema = z.object({
  model: AgentModelSchema.optional(),
  thinking: AgentThinkingSchema.optional(),
});
export type PhaseEscalation = z.infer<typeof PhaseEscalationSchema>;

/**
 * A phase's optional back-edge (the "tester loop"). On failure the runner jumps
 * back to phase `to` with the failure context as its handoff input, up to
 * `maxRetries` times — the hard fuse against an infinite loop. After exhaustion it
 * `escalate`s (surfaces, never continues silently) and falls through to `then`
 * (another phase id, the literal `"fail"`, `"park"` — durable parking for a
 * human note instead of failing — or `"continue"`: proceed to the next phase in
 * order as if the phase had passed, "close to perfect is good enough"; the failed
 * stage stays on the record).
 */
export const PhaseLoopSchema = z.object({
  to: z.string().min(1),
  maxRetries: z.number().int().min(0),
  escalate: z.boolean(),
  then: z.string().min(1),
  /** Per-retry model/thinking ladder (rung n → retry n; clamps to the last rung). */
  escalation: z.array(PhaseEscalationSchema).optional(),
  /** A qualify phase's `drift` verdict routes here instead of `to` (default: `to`). */
  driftTo: z.string().min(1).optional(),
});
export type PhaseLoop = z.infer<typeof PhaseLoopSchema>;

/**
 * TODO 9 — the phase advisor behind `ask_advisor`: a stronger model, forked from the
 * session of the phase that planned the work, that an agent asks before it deviates
 * from the plan. Set on the workflow (default) and/or a phase (field-by-field
 * override; `false` turns it off). `from` names the phase whose claude session the
 * advisor resumes — default: the phase that produced the handoff this phase consumes.
 * `maxCalls` caps the calls per phase run. Scope / acceptance-criteria questions are
 * never the advisor's to settle: it replies `ESCALATE:` and the agent asks the operator.
 */
export const PhaseAdvisorSchema = z
  .object({
    model: AgentModelSchema.optional(),
    thinking: AgentThinkingSchema.optional(),
    maxCalls: z.number().int().min(1).max(20).optional(),
    from: z.string().min(1).optional(),
  })
  .strict();
export type PhaseAdvisor = z.infer<typeof PhaseAdvisorSchema>;

/** Values a configured advisor falls back to for the fields neither level sets. */
export const ADVISOR_DEFAULTS = { model: "opus", thinking: "high", maxCalls: 3 } as const;

export interface ResolvedPhaseAdvisor {
  model: z.infer<typeof AgentModelSchema>;
  thinking: z.infer<typeof AgentThinkingSchema>;
  maxCalls: number;
  /** Explicit source phase; absent = derive it from the consumed handoff. */
  from?: string;
}

/**
 * A phase's optional condition. Evaluated when the cursor reaches the phase; false
 * means the phase is skipped (no stage, a `skipped` StageRun). `phase` names an
 * EARLIER phase with `produces`; its latest output is the input. Branching "A or B"
 * is two consecutive phases with mutually exclusive `when`s (use `negate`).
 */
export const PhaseWhenSchema = z
  .object({
    phase: z.string().min(1),
    /** Default true: the output exists and is non-blank. false: missing or blank. */
    exists: z.boolean().optional(),
    /** JS regex (flag "m") that must match the output text. Needs exists !== false. */
    match: z.string().min(1).max(500).optional(),
    /** The output's <verdict> token must equal this. Needs exists !== false. */
    verdict: StageVerdictSchema.optional(),
    /** Flip the result (the "else" branch). */
    negate: z.boolean().optional(),
  })
  .strict();
export type PhaseWhen = z.infer<typeof PhaseWhenSchema>;

/**
 * What a phase executes. `agent` (the default, so every committed `.workflow.md`
 * parses unchanged) spawns the phase agent; `tool` runs deterministic shell `commands` IN THE STAGE
 * SANDBOX (consumes → commands → produces) — a transform step between agents;
 * `workflow` runs another workflow as a child run (sub-run): `consumes` is its input,
 * its latest produced file comes back as `produces`; `system` runs a registered in-process
 * `action` (no child process, no tokens) and writes its report to `produces`;
 * `parallel` fans out: it starts one child run per `branches` entry at once, waits for
 * all of them and joins their artifacts into `produces` (a single linear phase — the
 * concurrency lives only in the child runs).
 */
export const WorkflowPhaseTypeSchema = z.enum(["agent", "tool", "workflow", "system", "parallel"]);
export type WorkflowPhaseType = z.infer<typeof WorkflowPhaseTypeSchema>;

/** Field schemas shared by a phase and an inline parallel branch (one definition each). */
const StepCommandsSchema = z.array(z.string().min(1)).max(50);
const StepPromptSchema = z.string().min(1).max(20_000);
const StepSkillsSchema = z.array(SkillIdSchema).max(8);
const StepIncludeSchema = z
  .array(
    z
      .string()
      .min(1)
      .refine((p) => !p.startsWith("/") && !p.split("/").includes(".."), {
        message: "must be a path inside the run folder",
      }),
  )
  .max(10);

/** What a parallel branch runs: a child workflow (default), or an inline agent / tool step. */
export const ParallelBranchTypeSchema = z.enum(["workflow", "agent", "tool"]);
export type ParallelBranchType = z.infer<typeof ParallelBranchTypeSchema>;

/**
 * One branch of a `parallel` phase: a child workflow run (`type` absent or
 * "workflow"), or an inline `agent` / `tool` step. `id` is unique within the
 * phase; `produces` names where the branch's artifact lands in the phase's stage dir
 * (default `<id>.md`). Per-type field requirements are enforced by `refineBranch`.
 * `type` has no default so a legacy branch parses unchanged.
 */
export const ParallelBranchSchema = z
  .object({
    id: AgentIdSchema,
    type: ParallelBranchTypeSchema.optional(),
    workflow: WorkflowIdSchema.optional(),
    produces: z.string().min(1).optional(),
    agent: AgentIdSchema.optional(),
    model: AgentModelSchema.optional(),
    thinking: AgentThinkingSchema.optional(),
    prompt: StepPromptSchema.optional(),
    skills: StepSkillsSchema.optional(),
    reviewPacks: z.boolean().optional(),
    engine: AiEngineSchema.optional(),
    engineModel: z.string().min(1).optional(),
    openaiModel: OpenAiTextModelSchema.optional(),
    include: StepIncludeSchema.optional(),
    commands: StepCommandsSchema.optional(),
  })
  .strict();
export type ParallelBranch = z.infer<typeof ParallelBranchSchema>;

/**
 * One stage of a workflow. Taken 1:1 from the dashboard's `WorkflowPhase`, plus an
 * explicit `id`: loop targets reference phases by id (not array position or agent
 * name, since two phases may run the same agent). `consumes`/`produces` are
 * RELATIVE paths inside the stage's sandbox — the handoff files.
 *
 * Field requirements depend on `type` (enforced by the workflow-level
 * superRefine): an `agent` phase requires `agent`/`model`/`thinking` and
 * `consumes`/`produces`; a `tool` phase requires `commands` + `produces`; a
 * `workflow` phase requires `workflow`/`consumes`/`produces`; a `parallel` phase requires
 * `consumes`/`produces`/`branches` (≥ 2). How a target repo
 * verifies itself lives in that repo (its CLAUDE.md / AGENTS.md / scripts), never
 * in a workflow phase (D-024).
 */
export const WorkflowPhaseSchema = z.object({
  id: z.string().min(1),
  type: WorkflowPhaseTypeSchema.default("agent"),
  agent: AgentIdSchema.optional(),
  /** `system` phase only: the id of a registered in-process action (e.g. "pr-address-comments.deliver"). */
  action: z.string().min(1).optional(),
  /** `workflow` phase only: the id of the workflow run as the sub-run. */
  workflow: z.string().min(1).optional(),
  /**
   * `parallel` phase only: the branches started at once (min 2) — child workflows, or
   * inline agent / tool steps (`type: "agent" | "tool"`) each run as a one-phase sub-run.
   */
  branches: z.array(ParallelBranchSchema).optional(),
  consumes: z.string().min(1).optional(),
  produces: z.string().min(1).optional(),
  model: AgentModelSchema.optional(),
  thinking: AgentThinkingSchema.optional(),
  /** Tool phase only: shell commands run with `&&` in the stage sandbox. */
  commands: StepCommandsSchema.optional(),
  /** Agent phase only: parse a <verdict> from `produces`; non-`pass` takes the back-edge. */
  qualify: z.boolean().optional(),
  /** Agent phase only: a step-specific brief appended to the stage task. */
  prompt: StepPromptSchema.optional(),
  /** Agent phase only: skills (own or external) whose bodies ride the stage task, injected in this order. */
  skills: StepSkillsSchema.optional(),
  /**
   * Agent phase only: stage the vault's review rule packs that match the run's
   * project/company (`knowledge/review-packs/*.md`) into the stage sandbox and tell
   * the agent to check the change against them. No project = nothing staged.
   * Skipped on an `openaiModel` step (vault content never leaves the machine).
   */
  reviewPacks: z.boolean().optional(),
  /**
   * Agent phase only: run the step on this OpenAI model over the Responses API
   * instead of the local `claude` CLI. Text in, text out — no tools, no shell: the
   * agent's instructions + the task + the `consumes`/`include` files go in, the reply
   * is written to `produces`. `thinking` becomes the reasoning effort; `model` is
   * ignored. Needs the OpenAI key (Settings → AI models).
   */
  openaiModel: OpenAiTextModelSchema.optional(),
  /**
   * agent phase only: run this step on this engine, over the agent's own
   * `engine` and the global `SystemConfig.aiEngine`. `"claude"` forces the native CLI
   * (with the tier `model`). Not combinable with `openaiModel`. Changing it needs the
   * operator token.
   */
  engine: AiEngineSchema.optional(),
  /**
   * agent phase on `engine: "opencode"` only: the exact opencode
   * `provider/model[#variant]` for this step, over the agent's `engineModel` and the
   * tier mapping. Changing it needs the operator token.
   */
  engineModel: z.string().min(1).optional(),
  /**
   * `openaiModel` phase only: extra run-relative text files (e.g. `book/plan.json`)
   * inlined into the request next to `consumes` — the model can't read files itself.
   */
  include: StepIncludeSchema.optional(),
  loop: PhaseLoopSchema.optional(),
  /**
   * P1-02 — an optional human checkpoint: once this phase lands green (its
   * `produces` written), the run parks (`parkedReason: "gate"`) on a
   * `workflow-gate` approval and continues only when the operator approves; a
   * reject fails the run. Absent (the default) = fully autonomous.
   */
  approval: z.enum(["ask"]).optional(),
  /** Run the phase only when this holds; otherwise it is skipped (see `PhaseWhenSchema`). */
  when: PhaseWhenSchema.optional(),
  /** Agent phase only: override the workflow's `advisor` field by field, or `false` to turn it off. */
  advisor: z.union([z.literal(false), PhaseAdvisorSchema]).optional(),
});
export type WorkflowPhase = z.infer<typeof WorkflowPhaseSchema>;

/**
 * What a workflow does with its finished work — a terminal *delivery sink*,
 * configured at the workflow level rather than baked into an agent. Sinks are
 * deterministic and system-owned (no agent, no model, no tokens), the output-side
 * counterpart of the `tool` phase. A workflow may declare several (e.g. open a PR
 * *and* drop a report file). Each names a `from` artifact — the relative path a
 * phase `produces` — as its source.
 *
 * - `pr`: derive `# title` + body from `from` (a Markdown artifact) and open a PR
 *   via the gated `git push && gh pr create`. ALWAYS parks for approval — the PR is
 *   the gate, enforced structurally by the system (Law 3), not by an agent's config.
 * - `file`: copy `from` to `to` — into the project worktree (`dest: project`, rides
 *   the run's `zibby/*` branch), as a vault note (`dest: vault`, a durable
 *   second-brain artifact for workflows whose result is information, not code) or
 *   as a file under the generated-artifacts root (`dest: generated`).
 * - `folder`: copy a whole folder of the run (`from` is relative to the run dir,
 *   e.g. `book` — a run-wide artifact, not a phase handoff) into the local
 *   directory `to` (absolute or `~/…`), as `<to>/<workflowRunId>/`. For products
 *   whose result is a set of files (a book: PDFs + images), not code or a note.
 */
export const WorkflowPrOutputSchema = z.object({
  type: z.literal("pr"),
  from: z.string().min(1),
});
export type WorkflowPrOutput = z.infer<typeof WorkflowPrOutputSchema>;

export const WorkflowFileOutputSchema = z.object({
  type: z.literal("file"),
  from: z.string().min(1),
  /**
   * Where `to` resolves: a project-relative path, a vault note id, or a path
   * under the machine's generated-artifacts root (`generated`, no `..`).
   */
  dest: z.enum(["project", "vault", "generated"]),
  to: z.string().min(1),
});
export type WorkflowFileOutput = z.infer<typeof WorkflowFileOutputSchema>;

/** A run-relative folder name: no absolute path, no `..` segment. */
const RunRelativeDirSchema = z
  .string()
  .min(1)
  .refine((v) => !v.startsWith("/") && !v.split(/[\\/]/).includes(".."), {
    message: "from must be a folder inside the run dir (relative, no ..)",
  });

export const WorkflowFolderOutputSchema = z.object({
  type: z.literal("folder"),
  /** Folder relative to the run dir, e.g. `book`. */
  from: RunRelativeDirSchema,
  /**
   * Target directory. A relative name (`coloring-books`, no `..`) lands under the
   * machine's generated-artifacts root (Settings → Machine); an absolute or `~/…`
   * path is an explicit override. Each run lands in `<to>/<workflowRunId>/`.
   */
  to: z
    .string()
    .min(1)
    .refine((v) => v.startsWith("/") || v.startsWith("~/") || !v.split(/[\\/]/).includes(".."), {
      message: "to must be absolute, start with ~/, or be relative without ..",
    }),
});
export type WorkflowFolderOutput = z.infer<typeof WorkflowFolderOutputSchema>;

export const WorkflowOutputSchema = z.discriminatedUnion("type", [
  WorkflowPrOutputSchema,
  WorkflowFileOutputSchema,
  WorkflowFolderOutputSchema,
]);
export type WorkflowOutput = z.infer<typeof WorkflowOutputSchema>;

/**
 * NS2 F9 — a workflow's rung on its owning department's complexity ladder. The
 * order of this enum IS the ladder, cheapest first: `light` (2–3 phases, cheap
 * models — narrow work that still wants a second pair of eyes), `standard` (3–4
 * phases — ordinary work with review and verification), `deep` (4–6 phases with
 * loops and escalation — multi-surface work, or work that genuinely needs
 * design + review + tests + docs).
 *
 * The rung below `light` is not a workflow at all: a single owned agent, for
 * single-surface work like a rename or a copy fix.
 */
export const WorkflowComplexitySchema = z.enum(["light", "standard", "deep"]);
export type WorkflowComplexity = z.infer<typeof WorkflowComplexitySchema>;

/**
 * The ladder as an ordered tuple — the canonical cheapest-first sort key, so no
 * consumer re-derives an ordering from the enum's declaration order by hand.
 */
export const WORKFLOW_COMPLEXITY_ORDER: readonly WorkflowComplexity[] = [
  "light",
  "standard",
  "deep",
];

/**
 * P1-03 — a per-run spend cap. Every stage's model cost plus the external cost a
 * tool reports in `<stageDir>/costs.jsonl` accrues on the run; past `maxCostUsd`
 * the run parks (`parkedReason: "budget"`) at the next phase boundary on a
 * `workflow-gate` approval (approve raises the cap by another `maxCostUsd`).
 */
export const WorkflowBudgetSchema = z
  .object({
    maxCostUsd: z.number().positive(),
    warnAtPct: z.number().int().min(1).max(100).default(70),
  })
  .strict();
export type WorkflowBudget = z.infer<typeof WorkflowBudgetSchema>;

/** The plain object form — `update` derives from this (a refined schema can't `.omit`). */
const WorkflowObject = z.object({
  id: AgentIdSchema,
  name: z.string().min(1).optional(),
  /** Optional avatar image (data URI or `/avatars/*.png` path) shown in place of the glyph. */
  avatar: AvatarSchema.optional(),
  desc: z.string().optional(),
  phases: z.array(WorkflowPhaseSchema).min(1),
  /** Terminal delivery sinks (default none, so every committed workflow parses). */
  outputs: z.array(WorkflowOutputSchema).default([]),
  instructions: z.string().min(1),
  /**
   * Attribution to a department of the federation (Phase 81) — which department
   * "owns" this workflow for the Roster (phase 85) and, since NS2 F9, whether it
   * is reachable at all: the switchboard routes only to departments, and a
   * department offers only its own owned units, so an unowned workflow is
   * structurally unroutable.
   *
   * Still `.optional()` here ON PURPOSE, even though F9's invariant is "no free
   * units". The entity store's listing is tolerant (a file that fails schema
   * validation is skipped, never fatal — `entity-file-store.ts`), so making this
   * required would turn a hand-edited file that lost its owner into a SILENT
   * disappearance instead of a reportable one. Keeping it optional is what lets
   * `GET /api/departments/unowned` stay a working diagnostic. Enforcement lives on
   * the write path instead — `workflows.controller.ts` 422s without it, mirroring
   * `agents.controller.ts`.
   */
  department: DepartmentIdSchema.optional(),
  /**
   * NS2 F9 — the workflow's rung on its department's complexity ladder, ordered
   * cheapest/shortest → most expensive/deepest. Stage-2 scoped routing
   * (`TaskClassifierService.classifyWithinDepartment`) grades a task onto a rung:
   * a single owned agent below `light`, then `light` → `standard` → `deep`.
   *
   * Data rather than file order because `DEPARTMENT_FALLBACK`'s `"primary"` policy
   * resolves a low-confidence verdict by reading `candidates[0]`, and file order
   * would silently change that the first time a directory listing reorders.
   * Defaulted so every workflow written before F9 still parses.
   */
  complexity: WorkflowComplexitySchema.default("standard"),
  /** P1-03 — optional per-run spend cap (absent = uncapped, as before). */
  budget: WorkflowBudgetSchema.optional(),
  /**
   * Default project a run of this workflow binds to when the caller names none
   * (an automation, a manual start). The project supplies the stage env + secrets
   * (e.g. which image provider a tool phase uses) and its checkout as the agent
   * cwd. An explicit project on the start request still wins.
   */
  project: AgentIdSchema.optional(),
  /**
   * TODO 13 — a precondition on the run's project, checked by the runner before
   * any phase spawns. `"web"` = the project must carry `web.url`; unmet → the
   * run ends `failed` with `failedReason`, no agent started. Absent = no check.
   */
  requires: z.array(z.enum(["web"])).optional(),
  /** TODO 9 — default phase advisor for every agent phase (absent = no advisor). */
  advisor: PhaseAdvisorSchema.optional(),
});

type BranchKey = Exclude<keyof ParallelBranch, "id" | "type" | "produces">;

/** Per-type required / forbidden keys of an inline parallel branch. */
const BRANCH_RULES: Record<
  ParallelBranchType,
  { required: readonly BranchKey[]; forbidden: readonly BranchKey[] }
> = {
  workflow: {
    required: ["workflow"],
    forbidden: [
      "agent",
      "model",
      "thinking",
      "prompt",
      "skills",
      "reviewPacks",
      "engine",
      "engineModel",
      "openaiModel",
      "include",
      "commands",
    ],
  },
  agent: { required: ["agent", "model", "thinking"], forbidden: ["workflow", "commands"] },
  tool: {
    required: ["commands"],
    forbidden: [
      "workflow",
      "agent",
      "model",
      "thinking",
      "prompt",
      "skills",
      "reviewPacks",
      "engine",
      "engineModel",
      "openaiModel",
      "include",
    ],
  },
};

function refineBranch(b: ParallelBranch, ctx: z.RefinementCtx, path: (string | number)[]): void {
  const type = b.type ?? "workflow";
  const rules = BRANCH_RULES[type];
  for (const key of rules.required) {
    if (b[key] === undefined || (key === "commands" && !b.commands?.length))
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `${type === "agent" ? "an" : "a"} ${type} branch requires "${key}"`,
        path: [...path, key],
      });
  }
  for (const key of rules.forbidden) {
    if (b[key] !== undefined)
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `${type === "agent" ? "an" : "a"} ${type} branch must not set "${key}"`,
        path: [...path, key],
      });
  }
  if (type !== "agent") return;
  if (b.openaiModel && (b.engine !== undefined || b.engineModel !== undefined))
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "engine / engineModel can't be combined with openaiModel",
      path: [...path, b.engine !== undefined ? "engine" : "engineModel"],
    });
  if (b.engineModel !== undefined && b.engine !== "opencode")
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'engineModel requires engine: "opencode"',
      path: [...path, "engineModel"],
    });
  if (b.include && !b.openaiModel)
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "include needs openaiModel (a claude step reads files itself)",
      path: [...path, "include"],
    });
}

/** Shared phase/loop validation (used by the full schema; storage re-validates updates). */
function refineWorkflow(p: z.infer<typeof WorkflowObject>, ctx: z.RefinementCtx): void {
  const ids = p.phases.map((ph) => ph.id);
  const idSet = new Set(ids);
  const parallelIds = new Set(p.phases.filter((ph) => ph.type === "parallel").map((ph) => ph.id));
  if (idSet.size !== ids.length) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "phase ids must be unique",
      path: ["phases"],
    });
  }
  p.phases.forEach((ph, i) => {
    if (ph.type === "agent") {
      for (const key of ["agent", "model", "thinking", "consumes", "produces"] as const) {
        if (ph[key] === undefined) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `an agent phase requires "${key}"`,
            path: ["phases", i, key],
          });
        }
      }
    } else if (ph.type === "tool") {
      // tool: a deterministic sandbox transform — it must say what it runs and
      // what it leaves behind, and nothing model-shaped applies.
      if (!ph.commands?.length)
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'a tool phase requires "commands"',
          path: ["phases", i, "commands"],
        });
      if (ph.produces === undefined)
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'a tool phase requires "produces"',
          path: ["phases", i, "produces"],
        });
      for (const key of [
        "agent",
        "model",
        "thinking",
        "prompt",
        "skills",
        "reviewPacks",
        "engine",
        "engineModel",
      ] as const) {
        if (ph[key] !== undefined)
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `a tool phase must not set "${key}"`,
            path: ["phases", i, key],
          });
      }
    } else if (ph.type === "system") {
      // system: an in-process registered action — nothing model- or shell-shaped applies.
      if (!ph.action)
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'a system phase requires "action"',
          path: ["phases", i, "action"],
        });
      for (const key of [
        "agent",
        "model",
        "thinking",
        "commands",
        "prompt",
        "skills",
        "reviewPacks",
        "engine",
        "engineModel",
        "openaiModel",
        "include",
        "qualify",
        "workflow",
      ] as const) {
        if (ph[key] !== undefined)
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `a system phase must not set "${key}"`,
            path: ["phases", i, key],
          });
      }
    } else if (ph.type === "parallel") {
      // parallel: a fan-out of child runs — joined into one artifact, nothing agent-shaped applies.
      for (const key of ["consumes", "produces"] as const) {
        if (ph[key] === undefined)
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `a parallel phase requires "${key}"`,
            path: ["phases", i, key],
          });
      }
      for (const key of [
        "agent",
        "model",
        "thinking",
        "commands",
        "prompt",
        "skills",
        "reviewPacks",
        "engine",
        "engineModel",
        "openaiModel",
        "include",
        "qualify",
        "workflow",
        "action",
        "loop",
        "advisor",
      ] as const) {
        if (ph[key] !== undefined)
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `a parallel phase must not set "${key}"`,
            path: ["phases", i, key],
          });
      }
      if (!ph.branches || ph.branches.length < 2) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'a parallel phase requires "branches" with at least 2 entries',
          path: ["phases", i, "branches"],
        });
      } else {
        const branchIds = new Set<string>();
        const files = new Set<string>();
        ph.branches.forEach((b, j) => {
          if (branchIds.has(b.id))
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              message: `branch id "${b.id}" must be unique within the phase`,
              path: ["phases", i, "branches", j, "id"],
            });
          branchIds.add(b.id);
          const file = b.produces ?? `${b.id}.md`;
          if (files.has(file) || file === ph.produces)
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              message: `branch produces "${file}" must be unique and differ from the phase produces`,
              path: ["phases", i, "branches", j, "produces"],
            });
          files.add(file);
          // An inline branch runs as the synthetic workflow `<id>.branch-<i>-<j>` (see
          // apps/api inline-branch.ts), which must still fit an id (AgentIdSchema max 128).
          const synthetic = `${p.id}.branch-${i}-${j}`;
          if ((b.type === "agent" || b.type === "tool") && synthetic.length > 128)
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              message: `workflow id too long for an inline branch (synthetic id "${synthetic}" exceeds 128 characters)`,
              path: ["phases", i, "branches", j, "type"],
            });
          refineBranch(b, ctx, ["phases", i, "branches", j]);
        });
      }
    } else {
      // workflow: a sub-run — it names the child, hands it a file and takes one back.
      for (const key of ["workflow", "consumes", "produces"] as const) {
        if (ph[key] === undefined)
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `a workflow phase requires "${key}"`,
            path: ["phases", i, key],
          });
      }
      for (const key of [
        "agent",
        "model",
        "thinking",
        "commands",
        "prompt",
        "skills",
        "reviewPacks",
        "engine",
        "engineModel",
      ] as const) {
        if (ph[key] !== undefined)
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `a workflow phase must not set "${key}"`,
            path: ["phases", i, key],
          });
      }
      if (ph.workflow !== undefined && ph.workflow === p.id)
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "a workflow phase cannot run its own workflow",
          path: ["phases", i, "workflow"],
        });
    }
    if (ph.branches !== undefined && ph.type !== "parallel")
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "branches is for parallel phases only",
        path: ["phases", i, "branches"],
      });
    if (ph.action !== undefined && ph.type !== "system")
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "action is for system phases only",
        path: ["phases", i, "action"],
      });
    // A qualify gate is meaningless without a back-edge to take, makes no sense on a
    // deterministic phase, and its drift target must resolve like to/then.
    if (ph.openaiModel && ph.type !== "agent")
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "openaiModel is for agent phases only",
        path: ["phases", i, "openaiModel"],
      });
    if (ph.openaiModel && (ph.engine !== undefined || ph.engineModel !== undefined))
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "engine / engineModel can't be combined with openaiModel",
        path: ["phases", i, ph.engine !== undefined ? "engine" : "engineModel"],
      });
    if (ph.engineModel !== undefined && ph.engine !== "opencode")
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'engineModel requires engine: "opencode"',
        path: ["phases", i, "engineModel"],
      });
    if (ph.include && !ph.openaiModel)
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "include needs openaiModel (a claude step reads files itself)",
        path: ["phases", i, "include"],
      });
    if (ph.qualify) {
      if (ph.type !== "agent")
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "qualify is for agent phases only",
          path: ["phases", i, "qualify"],
        });
      if (!ph.loop)
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "a qualify phase requires a loop",
          path: ["phases", i, "qualify"],
        });
    }
    if (ph.when) {
      const w = ph.when;
      const ref = p.phases.findIndex((x) => x.id === w.phase);
      if (ref < 0 || ref >= i)
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `when.phase "${w.phase}" must be an earlier phase`,
          path: ["phases", i, "when", "phase"],
        });
      else if (!p.phases[ref]?.produces)
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `when.phase "${w.phase}" has no "produces" to test`,
          path: ["phases", i, "when", "phase"],
        });
      if (w.match !== undefined) {
        try {
          new RegExp(w.match, "m");
        } catch {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: "when.match is not a valid regular expression",
            path: ["phases", i, "when", "match"],
          });
        }
      }
      if (w.match !== undefined && w.verdict !== undefined)
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "when.match and when.verdict are mutually exclusive",
          path: ["phases", i, "when", "verdict"],
        });
      if (w.exists === false && (w.match !== undefined || w.verdict !== undefined))
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "when.match / when.verdict need exists !== false",
          path: ["phases", i, "when", "exists"],
        });
    }
    if (ph.loop?.driftTo && !idSet.has(ph.loop.driftTo))
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `loop.driftTo "${ph.loop.driftTo}" is not an existing phase id`,
        path: ["phases", i, "loop", "driftTo"],
      });
    if (ph.advisor !== undefined && ph.type !== "agent")
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "advisor is for agent phases only",
        path: ["phases", i, "advisor"],
      });
    if (ph.advisor && ph.advisor.from !== undefined && !idSet.has(ph.advisor.from))
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `advisor.from "${ph.advisor.from}" is not an existing phase id`,
        path: ["phases", i, "advisor", "from"],
      });
    if (!ph.loop) return;
    // Re-running a parallel phase would republish its already-succeeded branches.
    for (const [key, target] of [
      ["to", ph.loop.to],
      ["then", ph.loop.then],
      ["driftTo", ph.loop.driftTo],
    ] as const) {
      if (target !== undefined && parallelIds.has(target))
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `loop.${key} "${target}" must not target a parallel phase`,
          path: ["phases", i, "loop", key],
        });
    }
    for (const [key, target] of [
      ["to", ph.loop.to],
      ["then", ph.loop.then],
    ] as const) {
      const literals = key === "then" ? ["fail", "park", "continue"] : ["fail"];
      if (!literals.includes(target) && !idSet.has(target)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `loop.${key} "${target}" is not an existing phase id`,
          path: ["phases", i, "loop", key],
        });
      }
    }
  });
  if (p.advisor?.from !== undefined && !idSet.has(p.advisor.from))
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `advisor.from "${p.advisor.from}" is not an existing phase id`,
      path: ["advisor", "from"],
    });
  // An output sink draws from a phase artifact — its `from` must be something a
  // phase actually `produces`, or it would read an empty handoff at delivery time.
  // A `folder` sink reads a run-wide folder (e.g. `book/`), not a handoff file.
  const produced = new Set(p.phases.map((ph) => ph.produces).filter(Boolean));
  p.outputs.forEach((out, i) => {
    if (out.type !== "folder" && !produced.has(out.from)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `output.from "${out.from}" is not produced by any phase`,
        path: ["outputs", i, "from"],
      });
    }
  });
}

/**
 * A workflow definition: an ordered chain of phases stored as a `.workflow.md`
 * file (frontmatter carries `phases`, the Markdown body is `instructions`). The
 * `superRefine` rejects a dangling back-edge at the contract boundary — every
 * `loop.to`/`loop.then` must name an existing phase id (or `"fail"`), phase ids
 * must be unique, and per-`type` field requirements hold.
 */
export const WorkflowSchema = WorkflowObject.superRefine(refineWorkflow);
export type Workflow = z.infer<typeof WorkflowSchema>;

/**
 * The effective advisor of `phaseId`: the workflow default merged with the phase's
 * own `advisor` field by field, filled with {@link ADVISOR_DEFAULTS}. `null` when the
 * phase sets `advisor: false`, the phase is unknown, or neither level configures one.
 */
export function resolvePhaseAdvisor(
  workflow: Pick<Workflow, "advisor" | "phases">,
  phaseId: string,
): ResolvedPhaseAdvisor | null {
  const phase = workflow.phases.find((p) => p.id === phaseId);
  if (!phase || phase.advisor === false) return null;
  if (!workflow.advisor && !phase.advisor) return null;
  return { ...ADVISOR_DEFAULTS, ...workflow.advisor, ...phase.advisor };
}

/** Body accepted by `createWorkflow` — full entity, with loop targets validated. */
export const CreateWorkflowSchema = WorkflowSchema;
export type CreateWorkflowInput = z.infer<typeof CreateWorkflowSchema>;

/**
 * Body accepted by `updateWorkflow` — every field optional (partial), id
 * excluded. `avatar: null` is the explicit "clear" signal (see the mirrored
 * comment on `UpdateAgentSchema` — `undefined` can't survive JSON transport).
 */
export const UpdateWorkflowSchema = WorkflowObject.omit({ id: true })
  .partial()
  .extend({ avatar: AvatarSchema.nullable().optional() });
export type UpdateWorkflowInput = z.infer<typeof UpdateWorkflowSchema>;
