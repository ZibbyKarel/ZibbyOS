import { z } from "zod";
import { IsoDateTimeSchema } from "../common.schema";
import { AgentIdSchema } from "../agents/agent.schema";
import { AiEngineSchema } from "../ai-providers/ai-providers.schema";
import { DepartmentIdSchema } from "../departments/department.schema";
import { SignalSeveritySchema } from "./signal.schema";
import { TaskOutputSchema, TaskTargetSchema } from "../tasks/task.schema";

/**
 * The closed catalog of named events an automation can listen for. A closed set (not
 * free text) so the operator picks from known signals instead of guessing a string —
 * the UI renders it as a multi-select. (No event bus auto-fires these yet; an event
 * automation fires via the manual trigger path. Extend this list as real emitters land.)
 */
export const AUTOMATION_EVENTS = [
  "file.created",
  "file.changed",
  "git.push",
  "pr.opened",
  "pr.merged",
  "run.completed",
  "run.failed",
  "email.received",
  "slack.message",
] as const;
export const AutomationEventSchema = z.enum(AUTOMATION_EVENTS);
export type AutomationEvent = z.infer<typeof AutomationEventSchema>;

/**
 * A cron trigger (5-field expr, evaluated in Europe/Prague) or one-or-more named
 * events — the automation fires when *any* listed event arrives.
 */
export const TriggerSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("cron"), expr: z.string().min(1) }),
  z.object({ type: z.literal("event"), events: z.array(AutomationEventSchema).min(1) }),
  /**
   * A signal emitted by a department on the signal bus (`SignalBusService`): `kind`
   * matches exactly, or `"*"` for any kind; `from` (when set) must be the emitting
   * department; `minSeverity` gates severity-bearing signals (a signal without a
   * severity passes). Dedupes per (automation, signal fingerprint).
   */
  z.object({
    type: z.literal("signal"),
    kind: z.string().min(1),
    from: DepartmentIdSchema.optional(),
    minSeverity: SignalSeveritySchema.optional(),
  }),
]);
export type Trigger = z.infer<typeof TriggerSchema>;

/**
 * What an automation runs when it fires. A skill can't be a target: it isn't an
 * autonomous executable — only agents and workflows are real runners. The
 * `briefing` target (Phase 6.2) is deterministic assembly, not a claude run:
 * routing it through a runner would burn tokens to produce worse output, so the
 * scheduler dispatches it straight to the briefing service.
 */
export const TargetSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("workflow"), workflowId: AgentIdSchema }),
  z.object({ type: z.literal("agent"), agentId: AgentIdSchema }),
  z.object({ type: z.literal("briefing") }),
  // Memory distillation: nightly sweep of terminal workflow/agent/loop runs, a cheap
  // model (haiku) extracts durable learnings into the vault. Agents stay memory-blind;
  // learning is a SYSTEM capability — this is the canonical system automation. The
  // scheduler dispatches it straight to the memory-distiller service.
  z.object({ type: z.literal("memory-distill") }),
  // Pattern extraction (M4): scans 30 days of approval-decision activity, finds
  // repeated action+outcome pairs, and drafts rule proposals into the vault for the
  // morning briefing to surface. Deterministic; no LLM call.
  z.object({ type: z.literal("pattern-extract") }),
  // Gap detection (M5): scan recurring `task-created` activity for manual work that
  // could be automated, drafting "automate it?" suggestions into the vault for the
  // briefing. Deterministic; proposes ≠ acts (never creates an automation itself).
  z.object({ type: z.literal("gap-detect") }),
  // Self-knowledge refresh (F4c): a nightly deterministic re-compose + AUTO-block
  // merge write of the self-knowledge vault note (agents/workflows/gate rules/
  // channels) — not a claude run. The scheduler dispatches it straight to
  // `SelfKnowledgeService`, same non-runner posture as `briefing`/`memory-distill`.
  z.object({ type: z.literal("self-knowledge") }),
  // Vault lint: nightly report-only pass over the vault (broken links, orphans,
  // stale notes, tag bloat) written to `knowledge/vault-lint.md`. Deterministic.
  z.object({ type: z.literal("vault-lint") }),
  // Vault ingest: nightly read-only `claude -p` turn distils new raw notes (Slack digests,
  // distilled runs, reports, briefings) into `wiki/topics/` pages that keep source links.
  // ref = `vault-ingest:<pages>/<notes>|empty|error`.
  z.object({ type: z.literal("vault-ingest") }),
  // Vault prune: monthly deterministic deletion of old, already-ingested raw notes. Pointers
  // to the original sources are appended to the `source-ledger` note first. No model call.
  z.object({ type: z.literal("vault-prune") }),
  // Slack digest: every evening one headless, READ-ONLY `claude -p` turn reads the
  // operator's Slack for the day through the claude.ai Slack connector and the digest
  // is stored in the vault as `slack-<date>`. ref = `slack-digest:<note id|empty|error>`.
  z.object({ type: z.literal("slack-digest") }),
  // Agent Factory (Phase 4b): scan recurring `orchestrator-fallback` activity for a
  // missing specialist, draft a deterministic candidate agent `.md`, and park it
  // behind an `agent-proposal` approval. Deterministic; proposes ≠ activates (only
  // an approval flips a candidate to `status: active`).
  z.object({ type: z.literal("agent-factory") }),
  // NS2 F5a — Security's scheduled security watch: per project repo, open
  // Dependabot alerts (GitHub REST) + a bounded secret-pattern scan over the
  // local clone. Deterministic; proposes ≠ acts (findings → a vault note +
  // Security's shelf); a CRITICAL CVE additionally dispatches a gated fix task
  // through the ordinary scheduler (ends at the PR gate). ref = `security:<count>`.
  z.object({ type: z.literal("security-scan") }),
  // NS2 F5c — Arch's nightly quality audit: graphify god-node/community deltas +
  // madge circular-dep check over ZIBBY itself. Deterministic; proposes ≠ acts
  // (new findings → a vault note + Arch's shelf + briefing; the operator turns a
  // line into work). knip deferred (not installed). ref = `arch:<count>`.
  z.object({ type: z.literal("arch-audit") }),
  // PR review learning v1: nightly ingest of review comments on PRs ZIBBY opened,
  // distilled into candidate rules; a rule's 2nd occurrence parks a `review-rule`
  // approval. Proposes ≠ activates. ref = `review-rules:<new observations>`.
  z.object({ type: z.literal("review-learn") }),
  // External skills: weekly check of every installed GitHub skill; a changed folder is
  // NOT replaced, only reported as `skill-update-available`. ref = `external-skills:<updated>` (0).
  z.object({ type: z.literal("external-skills-sync") }),
  /**
   * Phase 116b — the "prompt automation" shape: a full task spec that fires through
   * the EXISTING task workflow (`TaskSchedulerService.createTask`) exactly like the
   * New Task dialog — reusing classification, the orchestrator fallback, project
   * attribution, the budget/limit/concurrency guard, the approval gate, attachment
   * feeding and `toolGrants`. This replaces the retired `discovery`/`research-digest`/
   * `app-ideas` targets (Phase 116a): instead of a bespoke deterministic service, the
   * operator points a `task` automation at whatever workflow/agent it should drive.
   */
  z.object({
    type: z.literal("task"),
    /** The typed prompt — forwarded as the task's free-text (`CreateTaskInput.text`). */
    text: z.string().min(1),
    /**
     * Optional @-mentioned run target (agent/workflow/department/loop/…).
     * Absent = the task classifier/orchestrator-fallback decides at fire time,
     * exactly like an unrouted task from the dialog.
     */
    target: TaskTargetSchema.optional(),
    /**
     * Files uploaded into the automation's context (a tasks attachment-set id, see
     * `AttachmentSchema`). Fed to the run for agent/orchestrator/loop targets;
     * workflow/department targets cannot carry attachments yet (pre-existing
     * runner gap — same limitation an ordinary task has today).
     */
    attachmentSetId: z.string().optional(),
    /** The chosen terminal output (PR / file / void) for this automation's runs. */
    output: TaskOutputSchema.optional(),
    /** The operator's confirmed tool-grant set, threaded into dispatch like a task's. */
    toolGrants: z.array(z.string()).optional(),
  }),
]);
export type Target = z.infer<typeof TargetSchema>;

/**
 * Targets whose run consumes free text — the automation's `prompt` and the operator's
 * one-off `prompt` on a manual trigger (`TriggerAutomationSchema`). The other targets are
 * deterministic and ignore it, so the UI offers the field only for these.
 */
export const AUTOMATION_PROMPT_TARGETS = [
  "agent",
  "workflow",
  "briefing",
  "task",
  "slack-digest",
] as const satisfies readonly Target["type"][];

export function automationTakesPrompt(target: Target): boolean {
  return (AUTOMATION_PROMPT_TARGETS as readonly string[]).includes(target.type);
}

/** Manual-trigger body: an optional one-off prompt appended to this fire only. */
export const TRIGGER_PROMPT_MAX = 2000;
export const TriggerAutomationSchema = z
  .object({ prompt: z.string().trim().max(TRIGGER_PROMPT_MAX).optional() })
  .optional();
export type TriggerAutomation = z.infer<typeof TriggerAutomationSchema>;

/**
 * A scheduled/triggered run. The daemon fires these without prompting — autonomy
 * of *planning*, not of destructive action: any external-effect action a triggered
 * run takes still queues through the approval gate (Phase 3/3.5).
 */
export const AutomationSchema = z.object({
  id: AgentIdSchema,
  name: z.string().min(1).optional(),
  /**
   * One or two sentences on what the automation does, shown on its card. Server-owned
   * (seeded + re-asserted on boot, like `name`) for a system automation.
   */
  description: z.string().min(1).optional(),
  trigger: TriggerSchema,
  target: TargetSchema,
  /**
   * Free-text steering passed as input to whatever the automation runs — the agent's
   * prompt, the research focus ("what to research"), or the briefing voice ("how to
   * write the morning briefing"). Top-level (not per-target) so it always applies and
   * is always forwarded, whatever the target. Optional.
   */
  prompt: z.string().optional(),
  enabled: z.boolean(),
  /**
   * Owning company (multi-company instances, phase 1): a machine whose `companies` list
   * omits it does not arm this automation. Absent = not company-owned, always armed.
   */
  companyId: z.string().min(1).optional(),
  /**
   * Per-automation run engine override: wins over the target agent's own `engine`
   * (automation ?? agent ?? global). Absent = the agent's / global engine. Applies to
   * agent targets only (workflow stages keep their own phase/agent engines).
   */
  engine: AiEngineSchema.optional(),
  /** opencode `provider/model` for this automation; ignored unless `engine` is set / on claude. */
  engineModel: z.string().min(1).optional(),
  /**
   * Tier 3 gate for a `signal`-triggered automation: `"ask"` parks an
   * `automation-dispatch` approval and only dispatches once the operator approves.
   * Absent or `"auto"` = dispatch immediately (Tier 2, act then report). `"auto"` exists so
   * a partial update can switch the gate off again (an omitted field cannot clear one).
   */
  approval: z.enum(["ask", "auto"]).optional(),
  /**
   * Server-owned: a system automation is seeded by ZIBBY and cannot be deleted; only
   * its schedule (`trigger`) and `enabled` state may be edited. It is never settable
   * through create/update (omitted from both input schemas) — the storage layer is
   * the sole authority.
   */
  system: z.boolean().default(false),
  /** ISO timestamp of the last fire, for idempotence + display. */
  lastFiredAt: IsoDateTimeSchema.optional(),
});
export type Automation = z.infer<typeof AutomationSchema>;

export const CreateAutomationSchema = AutomationSchema.omit({ lastFiredAt: true, system: true });
export type CreateAutomationInput = z.infer<typeof CreateAutomationSchema>;

export const UpdateAutomationSchema = AutomationSchema.omit({
  id: true,
  lastFiredAt: true,
  system: true,
})
  // An update may send `""` to clear the description (an omitted field can't);
  // the storage layer drops the empty value.
  .extend({
    description: z.string().optional(),
    // `null` clears the engine override (an omitted field can't).
    engine: AiEngineSchema.nullable().optional(),
    engineModel: z.string().min(1).nullable().optional(),
  })
  .partial();
export type UpdateAutomationInput = z.infer<typeof UpdateAutomationSchema>;
