import { z } from "zod";
import {
  type Decision,
  type GlobalGateRule,
  GlobalGateRuleSchema,
  type Resolve,
} from "../gates/gate.schema";
import {
  AUTOMATION_LEVEL_RANK,
  type AutomationLevel,
  AutomationLevelSchema,
} from "./automation-level";
import type { AutopilotLocation } from "./autopilot.schema";

/**
 * Autonomy actions (todo-32): the 22 built-in system gate rules folded into 19 actions, each set
 * per company / team / project to `manual` (deny), `semi` (ask the operator) or `auto` (allow).
 * The gate engine compiles them into the floor for the place where an intent happens. Stored in
 * `autonomy-actions.json` next to `autopilot.json`, never inside it.
 */
export const AUTONOMY_ACTION_IDS = [
  "payment",
  "operatorQuestion",
  "merge",
  "push",
  "forcePush",
  "prOpen",
  "deploy",
  "githubWrite",
  "mcpRead",
  "mcpWrite",
  "jiraIssue",
  "email",
  "channelReply",
  "delete",
  "overwrite",
  "move",
  "opaqueShell",
  "delegate",
  "newAgent",
] as const;
export type AutonomyActionId = (typeof AUTONOMY_ACTION_IDS)[number];

export const AUTONOMY_ACTION_GROUPS = ["money", "git", "integrations", "files", "agents"] as const;
export type AutonomyActionGroup = (typeof AUTONOMY_ACTION_GROUPS)[number];

export interface AutonomyActionDef {
  group: AutonomyActionGroup;
  /** The `floor-*` system rules this action decides; the ids stay stable. */
  ruleIds: string[];
  /** The built-in level when nothing is set anywhere. */
  default: AutomationLevel;
  /** A structural cap no stored value can pass (a stored `auto` is inert). */
  ceiling?: "semi";
}

export const AUTONOMY_ACTIONS: Readonly<Record<AutonomyActionId, AutonomyActionDef>> = {
  payment: {
    group: "money",
    ruleIds: ["floor-payment", "floor-purchase", "floor-spend-past-cap"],
    default: "semi",
    ceiling: "semi",
  },
  operatorQuestion: {
    group: "money",
    ruleIds: ["floor-operator.question"],
    default: "semi",
    ceiling: "semi",
  },
  merge: { group: "git", ruleIds: ["floor-pr.merge"], default: "manual" },
  push: { group: "git", ruleIds: ["floor-git.push"], default: "semi" },
  forcePush: { group: "git", ruleIds: ["floor-git.force_push"], default: "semi" },
  prOpen: { group: "git", ruleIds: ["floor-pr.open"], default: "auto" },
  deploy: { group: "git", ruleIds: ["floor-deploy"], default: "semi" },
  githubWrite: {
    group: "integrations",
    ruleIds: ["floor-gh.api_write", "floor-gh.pr_comment"],
    default: "semi",
  },
  mcpRead: { group: "integrations", ruleIds: ["floor-mcp.read"], default: "auto" },
  mcpWrite: { group: "integrations", ruleIds: ["floor-mcp.write"], default: "semi" },
  jiraIssue: { group: "integrations", ruleIds: ["floor-jira.create_issue"], default: "semi" },
  email: { group: "integrations", ruleIds: ["floor-send_email"], default: "semi" },
  channelReply: { group: "integrations", ruleIds: ["floor-channel-reply"], default: "auto" },
  delete: { group: "files", ruleIds: ["floor-delete"], default: "semi" },
  overwrite: { group: "files", ruleIds: ["floor-overwrite"], default: "auto" },
  move: { group: "files", ruleIds: ["floor-move"], default: "semi" },
  opaqueShell: { group: "files", ruleIds: ["floor-shell.opaque"], default: "semi" },
  delegate: { group: "agents", ruleIds: ["floor-agent.delegate"], default: "auto" },
  newAgent: { group: "agents", ruleIds: ["floor-agent.propose_new"], default: "semi" },
};

/** System rule id → the action that decides it. */
export const ACTION_OF_RULE: Readonly<Record<string, AutonomyActionId>> = Object.fromEntries(
  AUTONOMY_ACTION_IDS.flatMap((id) => AUTONOMY_ACTIONS[id].ruleIds.map((r) => [r, id])),
);

/**
 * Starter rules dropped on migration and filtered on every read: they never fired (`gr-merge`,
 * `gr-feature-push`), duplicate a floor rule (`gr-deploy-work`), are covered by the payment
 * ceiling (`gr-big-purchase`) or became `pushBranches.main` (`gr-push-main`).
 */
export const RETIRED_RULE_IDS: ReadonlySet<string> = new Set([
  "gr-merge",
  "gr-deploy-work",
  "gr-big-purchase",
  "gr-feature-push",
  "gr-push-main",
]);

/** The shipped decision and match of each starter rule that is retired only while unedited. */
const RETIRED_STOCK: Readonly<Record<string, { decision: string; match: unknown[] }>> = {
  "gr-merge": { decision: "ask", match: [{ type: "action", action: "merge" }] },
  "gr-deploy-work": { decision: "ask", match: [{ type: "action", action: "deploy" }] },
  "gr-feature-push": { decision: "notify", match: [{ type: "scope", scope: "feature/*" }] },
  "gr-big-purchase": {
    decision: "ask",
    match: [{ type: "threshold", metric: "purchase.amount", op: "gt", value: 500 }],
  },
};

/** JSON with sorted object keys, so a parsed match compares equal to the stock one. */
const canonical = (v: unknown): string =>
  JSON.stringify(v, (_k, x: unknown) =>
    x && typeof x === "object" && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b)))
      : x,
  );

/**
 * Whether a stored rule is a retired starter rule to drop. `gr-push-main` always is (it became
 * `pushBranches`, at its own decision when it was stricter). The others only while their decision
 * and match are still the shipped ones: an operator's edit stays as an operator rule, so a
 * retirement can never loosen it.
 */
export function isRetiredRule(rule: { id: string; decision: string; match: unknown[] }): boolean {
  if (!RETIRED_RULE_IDS.has(rule.id)) return false;
  const stock = RETIRED_STOCK[rule.id];
  if (!stock) return true;
  return rule.decision === stock.decision && canonical(rule.match) === canonical(stock.match);
}

/** One node's explicit choices; an absent action inherits from the node above. */
export const AutonomyActionOverrideSchema = z
  .object(
    Object.fromEntries(AUTONOMY_ACTION_IDS.map((id) => [id, AutomationLevelSchema])) as Record<
      AutonomyActionId,
      typeof AutomationLevelSchema
    >,
  )
  .partial()
  .strict();
export type AutonomyActionOverride = z.infer<typeof AutonomyActionOverrideSchema>;

/**
 * `autonomy-actions.json`: the root row (`defaults`), the nodes keyed by company / team / project
 * id, and `pushBranches` (root only), branch → level, each compiled to a floor rule that can only
 * tighten `push` for that branch.
 */
export const AutonomyActionsSchema = z
  .object({
    defaults: AutonomyActionOverrideSchema.default({}),
    companies: z.record(z.string(), AutonomyActionOverrideSchema).default({}),
    teams: z.record(z.string(), AutonomyActionOverrideSchema).default({}),
    projects: z.record(z.string(), AutonomyActionOverrideSchema).default({}),
    pushBranches: z.record(z.string().min(1), AutomationLevelSchema).default({}),
  })
  .strict();
export type AutonomyActions = z.infer<typeof AutonomyActionsSchema>;

export const NO_ACTION_OVERRIDES: AutonomyActions = {
  defaults: {},
  companies: {},
  teams: {},
  projects: {},
  pushBranches: {},
};

const lower = (a: AutomationLevel, b: AutomationLevel): AutomationLevel =>
  AUTOMATION_LEVEL_RANK[b] < AUTOMATION_LEVEL_RANK[a] ? b : a;

function levelAt(
  actions: AutonomyActions | undefined,
  id: AutonomyActionId,
  at: AutopilotLocation,
): AutomationLevel {
  const def = AUTONOMY_ACTIONS[id];
  // `teams`/`projects` may be missing on a tree built in code rather than parsed.
  const { defaults, companies = {}, teams = {}, projects = {} } = actions ?? {};
  const chain = [
    defaults,
    at.companyId ? companies[at.companyId] : undefined,
    at.teamId ? teams[at.teamId] : undefined,
    at.projectId ? projects[at.projectId] : undefined,
  ];
  let level = def.default;
  for (const node of chain) level = node?.[id] ?? level;
  return def.ceiling ? lower(level, def.ceiling) : level;
}

/**
 * The effective level of an action at a place: the nearest explicit value on built-in default ←
 * `defaults` ← company ← team ← project wins, then the ceiling caps it. An empty place is the
 * root; several places give the strictest.
 */
export function resolveActionLevel(
  actions: AutonomyActions | undefined,
  id: AutonomyActionId,
  at: AutopilotLocation | readonly AutopilotLocation[],
): AutomationLevel {
  const places: readonly AutopilotLocation[] = Array.isArray(at)
    ? at.length
      ? at
      : [{}]
    : [at as AutopilotLocation];
  return places.map((p) => levelAt(actions, id, p)).reduce(lower);
}

/** The gate decision of a level: manual → deny, semi → ask a human, auto → allow. */
export function actionDecision(level: AutomationLevel): { decision: Decision; resolve?: Resolve } {
  if (level === "manual") return { decision: "deny" };
  if (level === "semi") return { decision: "ask", resolve: { type: "human" } };
  return { decision: "allow" };
}

const LEVEL_OF_DECISION: Readonly<Record<string, AutomationLevel>> = {
  deny: "manual",
  ask: "semi",
  notify: "auto",
  allow: "auto",
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * A system rule's stock matcher: `[{ action: <id without floor-> }]`, any branch, untagged. A
 * department-tagged copy only loads for that department's runs, so it never sets the global level.
 */
function isStockMatch(rule: GlobalGateRule): boolean {
  const [m, ...rest] = rule.match;
  return (
    rule.department === undefined &&
    !rest.length &&
    m?.type === "action" &&
    `floor-${m.action}` === rule.id &&
    (m.branch === undefined || m.branch === "*")
  );
}

/**
 * One-shot migration from the raw `gate-rules.json` array; it never loosens what today's engine
 * decides. Each action takes the strictest of its system rules. A missing or schema-invalid rule
 * counts as the built-in default (today's reader drops it and back-fills the built-in), a
 * duplicated id takes its strictest copy, and a rule whose `match` was edited away from the stock
 * matcher may only tighten (actions it no longer matches fell to the built-in). The value is kept
 * in `defaults` only when it differs from the built-in. `gr-push-main` becomes
 * `pushBranches[<its branch>]` (`main` when its match is unusable). Anything else (retired
 * starters, custom rules, garbage) is ignored here.
 */
export function actionsFromGateRules(raw: unknown): AutonomyActions {
  const out: AutonomyActions = {
    defaults: {},
    companies: {},
    teams: {},
    projects: {},
    pushBranches: {},
  };
  if (!Array.isArray(raw)) return out;
  const levelOf = new Map<string, AutomationLevel>();
  const note = (ruleId: string, level: AutomationLevel) => {
    const prev = levelOf.get(ruleId);
    levelOf.set(ruleId, prev ? lower(prev, level) : level);
  };
  for (const item of raw) {
    if (!isRecord(item) || typeof item.id !== "string") continue;
    if (item.id === "gr-push-main") {
      // A branch entry can only tighten push, so a schema-invalid one still maps to `main` at semi.
      const parsed = GlobalGateRuleSchema.safeParse(item);
      const level = (parsed.success && LEVEL_OF_DECISION[parsed.data.decision]) || "semi";
      const branches = (parsed.success ? parsed.data.match : []).flatMap((m) =>
        m.type === "action" && m.action === "git.push" && m.branch ? [m.branch] : [],
      );
      for (const b of branches.length ? branches : ["main"]) {
        out.pushBranches[b] = out.pushBranches[b] ? lower(out.pushBranches[b], level) : level;
      }
      continue;
    }
    const action = ACTION_OF_RULE[item.id];
    if (!action) continue;
    const def = AUTONOMY_ACTIONS[action];
    const parsed = GlobalGateRuleSchema.safeParse(item);
    if (!parsed.success) {
      note(item.id, def.default);
      continue;
    }
    const level = LEVEL_OF_DECISION[parsed.data.decision] ?? def.default;
    note(item.id, isStockMatch(parsed.data) ? level : lower(level, def.default));
  }
  for (const id of AUTONOMY_ACTION_IDS) {
    const def = AUTONOMY_ACTIONS[id];
    if (!def.ruleIds.some((r) => levelOf.has(r))) continue;
    let level = def.ruleIds.map((r) => levelOf.get(r) ?? def.default).reduce(lower);
    if (def.ceiling) level = lower(level, def.ceiling);
    if (level !== def.default) out.defaults[id] = level;
  }
  return out;
}
