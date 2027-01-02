import { z } from "zod";
import type { ActivityKind } from "./activity.schema";

/**
 * The activity log's display **groups** (Phase: RightRail live log). The ~30 raw
 * {@link ActivityKind}s are too fine-grained to toggle one by one, so each kind
 * belongs to exactly one operator-facing group; the RightRail's visibility/grouping
 * config is expressed per group. A closed vocabulary, like the kinds themselves —
 * a new group is added here on purpose, never smuggled.
 */
export const ActivityGroupSchema = z.enum([
  "tasks",
  "runs",
  "workflows",
  "loops",
  "goals",
  "approvals",
  "channels",
  "integrations",
  "briefing",
  "errors",
]);
export type ActivityGroup = z.infer<typeof ActivityGroupSchema>;

/** Every {@link ActivityGroup}, in display order (the Settings section iterates this). */
export const ACTIVITY_GROUPS = ActivityGroupSchema.options;

/**
 * The total map from kind → group. Typed as a full `Record` so adding an
 * {@link ActivityKind} without classifying it fails the compile — the live log can
 * never silently drop an unmapped kind into a default bucket.
 */
export const ACTIVITY_GROUP_OF: Record<ActivityKind, ActivityGroup> = {
  "task-created": "tasks",
  "task-dispatched": "tasks",
  "task-outcome": "tasks",
  "task-held": "tasks",
  "task-queued": "tasks",
  "task-deferred-limit": "tasks",
  "task-dead-lettered": "tasks",
  // Phase 4a (Agent Factory telemetry): the classifier's own escape to the
  // orchestrator — reads with the other task-routing entries.
  "orchestrator-fallback": "tasks",
  "run-started": "runs",
  "run-finished": "runs",
  "run-paused-limit": "runs",
  "run-resumed-limit": "runs",
  "workflow-started": "workflows",
  "workflow-finished": "workflows",
  "workflow-parked": "workflows",
  "stage-verdict": "workflows",
  "stage-skipped": "workflows",
  "loop-dispatched": "loops",
  "loop-verdict": "loops",
  "loop-parked": "loops",
  "goal-started": "goals",
  "goal-woke": "goals",
  "goal-acted": "goals",
  "goal-parked": "goals",
  "goal-done": "goals",
  "goal-merged": "goals",
  "approval-requested": "approvals",
  "approval-approved": "approvals",
  "approval-rejected": "approvals",
  "approval-revised": "approvals",
  "gate-decision": "approvals",
  "channel-item": "channels",
  "channel-triage": "channels",
  "channel-reply": "channels",
  "channel-approval": "channels",
  "channel-ignored": "channels",
  "channel-noted": "channels",
  "channel-needs-attention": "channels",
  "integration-retry-exhausted": "integrations",
  // Self-API config writes read with the operator-dispatched work.
  "self-api-write": "tasks",
  "self-api-write-failed": "tasks",
  // N3: a monitor alert rides the integration that watches the source (same PAT/config).
  "monitor-alert": "integrations",
  // TODO 11: a project health transition reads with the other watcher discoveries.
  "project-health-down": "integrations",
  "project-health-recovered": "integrations",
  // TODO 13: a skill installed into the operator's Claude Code.
  "skill-installed": "integrations",
  // An external skill auto-updated from its GitHub repo.
  "skill-updated": "integrations",
  "skill-update-available": "integrations",
  // NS2 F5a/F5c: Security/Arch's scheduled-scan finding — reads with the other
  // watcher discoveries (monitor-alert) rather than a new group for one kind.
  "department-scan": "integrations",
  "machine-action": "approvals",
  "download-batch": "approvals",
  // TODO 14: the operator's review decision on an automation proposal — reads with
  // the other operator decisions.
  "proposal-decided": "approvals",
  "briefing-generated": "briefing",
  // NS2 F7b-2: a merged PR — reads with the other watcher discoveries
  // (monitor-alert/department-scan). `post-merge-outcome` is legacy (historic entries only).
  "merge-completed": "integrations",
  "pr-closed": "integrations",
  "pr-draft-changed": "integrations",
  "post-merge-outcome": "integrations",
  // A signal-triggered automation's dispatch report (and the legacy handoff kind) —
  // reads with the other watcher discoveries rather than a new group.
  handoff: "integrations",
  "automation-dispatched": "integrations",
  // Phase 125e: the roadmap gate's own dispatch/outcome entries — reads with the
  // other task-lifecycle entries (task-dispatched/task-outcome) rather than a new
  // group for two kinds.
  "roadmap-item-dispatched": "tasks",
  "roadmap-item-outcome": "tasks",
  "ticket-held": "tasks",
  "run-restarted-stuck": "runs",
  "run-stuck": "runs",
  // ZB-10 / O-08: a warn-threshold crossing on the budget guard — reads with the
  // other dispatch-time run signals (run-paused-limit/run-resumed-limit).
  "budget-warn": "runs",
  // The operator's release of a budget-held task reads with the task lifecycle (task-held).
  "task-released": "tasks",
  // todo-16: a heartbeat-started PR review / address-comments run — reads with the other
  // watcher-initiated dispatches and PR events (automation-dispatched/merge-completed).
  "pr-automation-started": "integrations",
  "pr-review-skipped": "integrations",
  "pr-ci-autofix-parked": "integrations",
  // Phase 4: autonomy's let-through decisions and its on/off switch read with the
  // other gate decisions.
  "autopilot-action": "approvals",
  "autopilot-changed": "approvals",
  // Initiative engine I1: findings and the budget stop read with the other watcher discoveries.
  "initiative-finding": "integrations",
  "initiative-budget-exhausted": "integrations",
  // A 5xx API failure — its own group so the operator can hide/group it.
  "api-error": "errors",
};

/**
 * How a group renders in the live log:
 * - `visible` — every entry as its own line.
 * - `grouped` — consecutive entries of the group collapse into one counted line.
 * - `hidden` — never shown in the rail (still recorded; still on `/runs`).
 */
export const ActivityViewModeSchema = z.enum(["visible", "grouped", "hidden"]);
export type ActivityViewMode = z.infer<typeof ActivityViewModeSchema>;

/**
 * The operator-owned RightRail display config — one mode per group, `.strict()`
 * (Law 4 hygiene: an inbound payload can't smuggle an unknown group key). There is
 * exactly one document; no id, no list (the mandate posture).
 */
export const ActivityViewSchema = z
  .object({
    tasks: ActivityViewModeSchema,
    runs: ActivityViewModeSchema,
    workflows: ActivityViewModeSchema,
    loops: ActivityViewModeSchema.default("visible"),
    goals: ActivityViewModeSchema.default("visible"),
    approvals: ActivityViewModeSchema,
    channels: ActivityViewModeSchema,
    integrations: ActivityViewModeSchema,
    briefing: ActivityViewModeSchema,
    // `.default` so views saved before this group existed still parse (not wiped to DEFAULT).
    errors: ActivityViewModeSchema.default("visible"),
  })
  .strict();
export type ActivityView = z.infer<typeof ActivityViewSchema>;

/**
 * The seeded default: the operator-actionable groups stay `visible`; the noisier,
 * digest-like ones (`channels`, `briefing`) start `grouped` so the log reads as a
 * clean timeline out of the box. Nothing hidden by default.
 */
export const DEFAULT_ACTIVITY_VIEW: ActivityView = {
  tasks: "visible",
  runs: "visible",
  workflows: "visible",
  loops: "visible",
  goals: "visible",
  approvals: "visible",
  channels: "grouped",
  integrations: "visible",
  briefing: "grouped",
  errors: "visible",
};
