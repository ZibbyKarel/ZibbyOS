import { z } from "zod";
import { IsoDateTimeSchema } from "../common.schema";
import {
  AUTOMATION_LEVEL_RANK,
  type AutomationLevel,
  AutomationLevelSchema,
} from "./automation-level";
import { AutonomyActionsSchema } from "./autonomy-actions";

export { AUTOMATION_LEVEL_RANK, AutomationLevelSchema, type AutomationLevel };

/** Who switched it: the dashboard with the operator token, or the operator chat (pause only). */
export const AutopilotActorSchema = z.enum(["operator", "chat"]);
export type AutopilotActor = z.infer<typeof AutopilotActorSchema>;

/**
 * The covered gate/approval classes, each following one capability's `auto` level
 * ({@link AUTOPILOT_SCOPE_TOGGLE}):
 * - `reviews` — post ZIBBY's finished PR code reviews;
 * - `comments` — address review comments: push the fixes, post the thread replies;
 * - `communication` — concrete replies in channels (GitHub/GitLab/Jira questions, Slack);
 * - `ci` — push a CI fix onto the operator's own PR, re-run flaky CI jobs.
 */
export const AutopilotScopeSchema = z
  .object({
    reviews: z.boolean(),
    comments: z.boolean(),
    communication: z.boolean(),
    ci: z.boolean(),
  })
  .strict();
export type AutopilotScope = z.infer<typeof AutopilotScopeSchema>;
export type AutopilotScopeKey = keyof AutopilotScope;

/**
 * The autonomy table: what ZIBBY may do on its own per company / team / project. A cell says up to
 * which mode a capability is allowed there: `semi` = in Poloautomat (and Automat) ZIBBY prepares
 * it and the outcome waits for the operator, `auto` = in Automat it also sends it (Tier 2). There
 * is no default row: a place without a cell (inherited company -> team -> project) is `manual`.
 * `semi` and `auto` start the work (`autoReview` / `autoAddressComments` / `autoImplement` /
 * `autoFixCi`); only `auto` also lets ZIBBY approve its outcome itself (when the autonomy table allows the action). `autoCommunicate`
 * starts nothing (channel items arrive on their own). `autoDecideGoals` ("starting and deciding
 * goals") is read by the goal engine: `manual` = an enabled goal starts nothing on its own,
 * `semi` = it starts tasks and loops, outward actions wait for the operator, `auto` = it also acts
 * outward within its ceiling and budget. `initiative` is read by the Initiative engine (I1 read-only
 * watchlist): `manual` = it observes nothing, `semi` and `auto` both = observe the watchlist and
 * report findings (there is nothing to approve in I1). It has no place of its own: the engine reads
 * the highest cell anywhere in the table (mode-capped, pause wins).
 */
export const AutomationLevelsSchema = z
  .object({
    autoReview: AutomationLevelSchema,
    autoAddressComments: AutomationLevelSchema,
    autoImplement: AutomationLevelSchema,
    autoCommunicate: AutomationLevelSchema.default("manual"),
    autoFixCi: AutomationLevelSchema.default("manual"),
    autoDecideGoals: AutomationLevelSchema.default("manual"),
    initiative: AutomationLevelSchema.default("manual"),
  })
  .strict();
export type AutomationLevels = z.infer<typeof AutomationLevelsSchema>;
export type AutomationKey = keyof AutomationLevels;

/** Effective "does it start" flags per capability (a resolved cell is not `manual`, not paused). */
export type AutomationToggles = Record<AutomationKey, boolean>;

export const AUTOMATION_KEYS = Object.keys(AutomationLevelsSchema.shape) as AutomationKey[];

export const NO_AUTOMATION = Object.fromEntries(
  AUTOMATION_KEYS.map((k) => [k, "manual"]),
) as AutomationLevels;

/** The capability whose `auto` level each auto-approval class follows. */
export const AUTOPILOT_SCOPE_TOGGLE: Readonly<Record<AutopilotScopeKey, AutomationKey>> = {
  reviews: "autoReview",
  comments: "autoAddressComments",
  communication: "autoCommunicate",
  ci: "autoFixCi",
};

/** A node's explicit choices; an absent key inherits from the level above (or is `manual`). */
export const AutomationOverrideSchema = z
  .object({
    autoReview: AutomationLevelSchema,
    autoAddressComments: AutomationLevelSchema,
    autoImplement: AutomationLevelSchema,
    autoCommunicate: AutomationLevelSchema,
    autoFixCi: AutomationLevelSchema,
    autoDecideGoals: AutomationLevelSchema,
    initiative: AutomationLevelSchema,
  })
  .partial()
  .strict();
export type AutomationOverride = z.infer<typeof AutomationOverrideSchema>;

/** `companies` / `teams` / `projects` are keyed by company id / team id / project id. */
export const AutopilotAutomationSchema = z
  .object({
    companies: z.record(z.string(), AutomationOverrideSchema).default({}),
    teams: z.record(z.string(), AutomationOverrideSchema).default({}),
    projects: z.record(z.string(), AutomationOverrideSchema).default({}),
  })
  .strict();
export type AutopilotAutomation = z.infer<typeof AutopilotAutomationSchema>;

/**
 * ZIBBY's mode, the TopBar switch: `manual` (ZIBBY does nothing on its own), `semi` (Poloautomat)
 * or `auto` (Automat). A capability acts at a place at the lower of the mode and its table cell.
 */
export const AutopilotModeSchema = AutomationLevelSchema;
export type AutopilotMode = AutomationLevel;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** The lowest level of a node's values (unknown values ignored); `manual` when none. */
function lowestLevel(node: unknown): AutomationLevel {
  if (!isRecord(node)) return "manual";
  const levels = Object.values(node).filter(
    (v): v is AutomationLevel => typeof v === "string" && v in AUTOMATION_LEVEL_RANK,
  );
  if (!levels.length) return "manual";
  return levels.reduce((a, b) => (AUTOMATION_LEVEL_RANK[b] < AUTOMATION_LEVEL_RANK[a] ? b : a));
}

/**
 * Read a pre-redesign `autopilot.json` (`level: off|full` + boolean toggles) as the new shape,
 * keeping behaviour: false -> manual; true -> auto when the level was `full`, else semi (an `off`
 * toggle started the work and waited for approval). A tree written before `autoCommunicate`
 * takes it from the stored `scope.communication`. A legacy state without a tree starts nothing.
 */
export function migrateLegacyAutopilotState(raw: unknown): unknown {
  if (!isRecord(raw) || !("level" in raw) || "paused" in raw) return raw;
  const full = raw.level === "full";
  const level = (v: unknown) =>
    typeof v === "boolean" ? (v ? (full ? "auto" : "semi") : "manual") : v;
  const node = (n: unknown) =>
    isRecord(n) ? Object.fromEntries(Object.entries(n).map(([k, v]) => [k, level(v)])) : n;
  const out: Record<string, unknown> = { paused: false };
  if (typeof raw.since === "string") out.since = raw.since;
  if (typeof raw.by === "string") out.by = raw.by;
  const tree = raw.automation;
  if (isRecord(tree)) {
    const global = node(tree.global);
    const scope = raw.scope;
    if (
      isRecord(global) &&
      global.autoCommunicate === undefined &&
      isRecord(scope) &&
      typeof scope.communication === "boolean"
    ) {
      global.autoCommunicate = level(scope.communication);
    }
    const map = (m: unknown) =>
      isRecord(m) ? Object.fromEntries(Object.entries(m).map(([k, v]) => [k, node(v)])) : m;
    out.automation = {
      global,
      companies: map(tree.companies),
      teams: map(tree.teams),
      projects: {},
    };
  }
  return out;
}

/**
 * Read a state written while the table had a default (`global`) row, which the TopBar rewrote as
 * a whole: the row becomes the `mode` (a uniform row is that level, a mixed one its lowest, so
 * nothing gains autonomy) and is dropped. A state that already has a `mode` only drops the row.
 */
export function migrateGlobalRowAutopilotState(raw: unknown): unknown {
  if (!isRecord(raw) || !isRecord(raw.automation) || !("global" in raw.automation)) return raw;
  const { global, ...tree } = raw.automation;
  return { ...raw, mode: raw.mode ?? lowestLevel(global), automation: tree };
}

/** `autopilot.json` — the on-disk state. Absent / garbage reads as `{ paused: false }` (all manual). */
export const AutopilotStateSchema = z.preprocess(
  (raw) => migrateGlobalRowAutopilotState(migrateLegacyAutopilotState(raw)),
  z
    .object({
      paused: z.boolean(),
      mode: AutopilotModeSchema.default("manual"),
      since: IsoDateTimeSchema.optional(),
      by: AutopilotActorSchema.optional(),
      automation: AutopilotAutomationSchema.optional(),
    })
    .strict(),
);
export type AutopilotState = z.infer<typeof AutopilotStateSchema>;

/**
 * Where an action happens in the automation tree; empty = no company/team/project (all manual).
 * A project place carries its company (and, for a PR, the team) so the levels merge
 * company -> team -> project. Task stamps (`autopilotAt`) written before `projectId` resolve as before.
 */
export const AutopilotLocationSchema = z
  .object({
    companyId: z.string().min(1).optional(),
    teamId: z.string().min(1).optional(),
    projectId: z.string().min(1).optional(),
  })
  .strict();
export type AutopilotLocation = z.infer<typeof AutopilotLocationSchema>;

/** The table cells at a place, mode not applied: manual <- company <- team <- project. */
export function resolveAutopilotCells(
  state: Pick<AutopilotState, "automation">,
  at: AutopilotLocation,
): AutomationLevels {
  const out = { ...NO_AUTOMATION };
  if (!state.automation) return out;
  // `projects` may be missing on a tree built in code rather than parsed.
  const { companies = {}, teams = {}, projects = {} } = state.automation;
  const company = at.companyId ? companies[at.companyId] : undefined;
  const team = at.teamId ? teams[at.teamId] : undefined;
  const project = at.projectId ? projects[at.projectId] : undefined;
  for (const node of [company, team, project]) {
    if (!node) continue;
    for (const k of AUTOMATION_KEYS) {
      const v = node[k];
      if (v !== undefined) out[k] = v;
    }
  }
  return out;
}

/**
 * The effective level of every capability at a place: the lower of ZIBBY's mode and the table
 * cell. Mode `manual` (or absent) is the master off; the cells stay stored and apply again once
 * the mode is raised. Pause is not applied here (check `paused`).
 */
export function resolveAutopilotLevels(
  state: Pick<AutopilotState, "automation"> & { mode?: AutopilotMode },
  at: AutopilotLocation,
): AutomationLevels {
  const cells = resolveAutopilotCells(state, at);
  const cap = AUTOMATION_LEVEL_RANK[state.mode ?? "manual"];
  const out = { ...cells };
  for (const k of AUTOMATION_KEYS) {
    if (AUTOMATION_LEVEL_RANK[cells[k]] > cap) out[k] = state.mode ?? "manual";
  }
  return out;
}

/** Which capabilities start work at a place: the effective level is `semi` or `auto`, not paused. */
export function resolveAutopilotAutomation(
  state: Pick<AutopilotState, "paused" | "automation"> & { mode?: AutopilotMode },
  at: AutopilotLocation,
): AutomationToggles {
  const levels = resolveAutopilotLevels(state, at);
  const out = {} as AutomationToggles;
  for (const k of AUTOMATION_KEYS) out[k] = !state.paused && levels[k] !== "manual";
  return out;
}

/** `GET/PUT /api/autopilot` — the state plus how many approvals are still pending (never auto-decided). */
export const AutopilotStatusSchema = z.object({
  paused: z.boolean(),
  mode: AutopilotModeSchema,
  since: IsoDateTimeSchema.optional(),
  by: AutopilotActorSchema.optional(),
  automation: AutopilotAutomationSchema.optional(),
  /** The action modes (`autonomy-actions.json`), compiled into the gate floor per place. */
  actions: AutonomyActionsSchema.optional(),
  pendingApprovals: z.number().int().min(0),
});
export type AutopilotStatus = z.infer<typeof AutopilotStatusSchema>;

export const SetAutopilotInputSchema = z
  .object({
    /** Omitted = keep. Pausing never needs the token; resuming does. */
    paused: z.boolean().optional(),
    /** Omitted = keep. Raising the mode needs the operator token; lowering never does. */
    mode: AutopilotModeSchema.optional(),
    /** Omitted = keep the stored tree. Raising any cell needs the operator token. */
    automation: AutopilotAutomationSchema.optional(),
    /**
     * Omitted = keep; present = replaces the whole tree (send it complete, never a partial one).
     * Raising any action (a removed push branch counts as `auto`) needs the token.
     */
    actions: AutonomyActionsSchema.optional(),
  })
  .strict();
export type SetAutopilotInput = z.infer<typeof SetAutopilotInputSchema>;
