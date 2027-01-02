/**
 * Maps each `apps/api/src/<module>` directory to the doc file that owns it.
 * `null` means the module is intentionally undocumented as its own concept
 * (cross-cutting infra, not a feature) — everything else must resolve to a
 * real path under docs/.
 *
 * This is the enforcement layer for check.mjs's `--scope=staged` mode (git
 * pre-commit): a module directory with no entry here, or whose mapped doc
 * file doesn't exist on disk, blocks the commit. Adding a brand-new
 * apps/api/src/<x> module means adding a row here (and creating the doc, or
 * folding it into an existing one) in the same commit.
 */
export const API_MODULE_DOC_MAP = {
  "activity-view": "docs/api/activity.md",
  activity: "docs/api/activity.md",
  "agent-factory": "docs/api/agent-factory.md",
  agents: "docs/api/agents-runs.md",
  approvals: "docs/api/approvals.md",
  artifacts: "docs/api/artifacts.md",
  automations: "docs/api/automations.md",
  briefing: "docs/api/briefing.md",
  canvas: "docs/api/canvas.md",
  broker: "docs/api/broker.md",
  budget: "docs/api/budget.md",
  channels: "docs/api/channels.md",
  chat: "docs/api/chat.md",
  process: "docs/api/chat.md",
  files: "docs/api/chat.md",
  commands: "docs/api/extensibility.md",
  companies: "docs/api/companies.md",
  "browser-live": "docs/api/browser-live.md",
  "connected-services": "docs/api/connected-services.md",
  blackboard: "docs/api/blackboard.md",
  downloads: "docs/api/downloads.md",
  events: "docs/api/events.md",
  gaps: "docs/api/gaps.md",
  "gate-rules": "docs/api/gates.md",
  gates: "docs/api/gates.md",
  goals: "docs/api/goals.md",
  loops: "docs/api/loops.md",
  health: "docs/api/health.md",
  "instance-auth": "docs/api/instance-auth.md",
  comms: "docs/api/departments.md",
  hooks: "docs/api/extensibility.md",
  integrations: "docs/api/integrations.md",
  "git-host": "docs/api/integrations.md",
  kb: "docs/api/teams.md",
  "limits-resume": "docs/api/limits.md",
  limits: "docs/api/limits.md",
  "operator-channel": "docs/api/operator-channel.md",
  "web-push": "docs/api/web-push.md",
  autonomy: "docs/api/autonomy.md",
  "ai-providers": "docs/api/ai-providers.md",
  arch: "docs/api/departments.md",
  inbox: "docs/api/inbox.md",
  initiative: "docs/api/initiative.md",
  machine: "docs/api/machine.md",
  registries: "docs/api/extensibility.md",
  release: "docs/api/departments.md",
  mandate: "docs/api/mandate.md",
  mcp: "docs/api/extensibility.md",
  memory: "docs/api/memory.md",
  monitors: "docs/api/monitors.md",
  patterns: "docs/api/patterns.md",
  notes: "docs/api/notes.md",
  pins: "docs/api/pins.md",
  "project-health": "docs/api/project-health.md",
  "project-ci": "docs/api/project-ci.md",
  inventory: "docs/api/inventory.md",
  proposals: "docs/api/proposals.md",
  "quick-actions": "docs/api/quick-actions.md",
  marketplaces: "docs/api/marketplaces.md",
  todo: "docs/api/todo.md",
  workflows: "docs/api/workflows.md",
  projects: "docs/api/projects.md",
  "review-learning": "docs/api/review-learning.md",
  roadmap: "docs/api/roadmap.md",
  runner: "docs/api/runner.md",
  "self-knowledge": "docs/api/self-knowledge.md",
  self: "docs/api/self.md",
  security: "docs/api/departments.md",
  // cross-cutting infra (logging, storage base classes, text sanitization,
  // config bootstrapping) — not a feature, no dedicated doc expected.
  shared: null,
  "external-skills": "docs/api/extensibility.md",
  skills: "docs/api/extensibility.md",
  "slack-digest": "docs/api/memory.md",
  speech: "docs/api/speech.md",
  departments: "docs/api/departments.md",
  "run-slots": "docs/api/tasks.md",
  "ai-engine-switch": "docs/api/system.md",
  "recipes-sync": "docs/api/overview.md",
  system: "docs/api/system.md",
  tasks: "docs/api/tasks.md",
  teams: "docs/api/teams.md",
  workspace: "docs/api/workspace.md",
};

/**
 * Softer, advisory-only checks: a directory here should be *mentioned* by
 * name somewhere in the target doc's prose. Never blocks a commit (fuzzy —
 * a folder existing doesn't always warrant its own paragraph) — surfaced
 * only as a warning in both `--scope=staged` and `--scope=worktree` modes.
 */
export const MENTION_CHECKS = [
  {
    label: "apps/web/features",
    dirsGlob: "apps/web/features",
    doc: "docs/web/overview.md",
  },
  {
    label: "libs/contracts/src",
    dirsGlob: "libs/contracts/src",
    doc: "docs/libs/contracts.md",
  },
];
