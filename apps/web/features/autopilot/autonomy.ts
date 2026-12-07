import {
  AUTOMATION_KEYS,
  type AutomationKey,
  type AutomationLevel,
  type AutomationLevels,
  type AutomationOverride,
  type AutopilotAutomation,
  type Company,
  NO_AUTOMATION,
  type Project,
  type Team,
} from "@zibby/contracts";
import type { ZibbyOrbState, ZibbyStatus } from "@zibby/design-system";

export { AUTOMATION_KEYS };

/**
 * The two columns of the levels table. They add up: Poloautomat is on for `semi` and `auto`,
 * Automat only for `auto` (Automat without Poloautomat does not exist).
 */
export type Column = "semi" | "auto";
export const COLUMNS: readonly Column[] = ["semi", "auto"];

export const inColumn = (level: AutomationLevel, column: Column) =>
  column === "semi" ? level !== "manual" : level === "auto";

/** What clicking a chip does: Poloautomat off -> manual (Automat goes too), Automat on -> auto (Poloautomat comes too). */
export const toggledLevel = (level: AutomationLevel, column: Column): AutomationLevel =>
  column === "semi"
    ? inColumn(level, "semi")
      ? "manual"
      : "semi"
    : inColumn(level, "auto")
      ? "semi"
      : "auto";

/** Orb state per level on the autonomy slider (matches the pill: manual grey, semi violet, auto amber). */
export const LEVEL_ORB = { manual: "sleep", semi: "think", auto: "speak" } as const;

/** What the TopBar pill shows: ZIBBY's mode, or the pause. */
export type ZibbyPillKey = "paused" | AutomationLevel;

/** Paused wins over the mode. */
export const pillKey = (paused: boolean, mode: AutomationLevel): ZibbyPillKey =>
  paused ? "paused" : mode;

/** The DS tone of the pill (a colour, never shown as text): grey paused or manual, amber auto, else violet. */
export const pillTone = (key: ZibbyPillKey): ZibbyStatus =>
  key === "paused" || key === "manual" ? "paused" : key === "auto" ? "auto" : "run";

/** Orb state of the pill and the menu head per key (matches `LEVEL_ORB`). */
export const PILL_ORB: Record<ZibbyPillKey, ZibbyOrbState> = {
  paused: "sleep",
  manual: "sleep",
  semi: "think",
  auto: "speak",
};

/**
 * One orb + label for the topbar across all chats: waiting on the operator beats working beats the mode.
 * Only `running` counts as working (a session's `waiting` means unread, not blocked).
 */
export function deriveTopbarOrbState(input: {
  sessions: readonly { status: string }[];
  waitingOnOperator: boolean;
  modeOrb: ZibbyOrbState;
}): { orb: ZibbyOrbState; labelKey: "waiting" | "working" | null } {
  if (input.waitingOnOperator) return { orb: "needs", labelKey: "waiting" };
  if (input.sessions.some((s) => s.status === "running"))
    return { orb: "work", labelKey: "working" };
  return { orb: input.modeOrb, labelKey: null };
}

export const EMPTY_AUTOMATION: AutopilotAutomation = {
  companies: {},
  teams: {},
  projects: {},
};

/** Merge `inherited` <- `override` (an absent key inherits). */
export const applyOverride = (
  inherited: AutomationLevels,
  override: AutomationOverride | undefined,
): AutomationLevels => {
  const out = { ...inherited };
  for (const k of AUTOMATION_KEYS) out[k] = override?.[k] ?? out[k];
  return out;
};

export const hasOverride = (override: AutomationOverride | undefined) =>
  !!override && Object.keys(override).length > 0;

export type ScopeKind = "company" | "team" | "project";

export interface AutonomyScope {
  /** `company:<id>` / `team:<id>` / `project:<id>`: also the row key. */
  node: string;
  kind: ScopeKind;
  id: string;
  label: string;
  /** The node this one inherits from; `null` = the implicit all-manual root (a company, or a team/project without a known company). */
  parent: string | null;
  /** Owning company's name, for the team/project subtitle. */
  companyName?: string;
}

/**
 * Each company followed by its teams and projects, then teams and projects without a known company.
 * Companies (and orphans) inherit from the implicit all-manual root. A project inherits from its company only (not from a team).
 */
export function buildScopes(
  companies: Company[],
  teams: Team[],
  projects: Project[] = [],
): AutonomyScope[] {
  const companyIds = new Set(companies.map((c) => c.id));
  const team = (tm: Team, parent: string | null, companyName?: string): AutonomyScope => ({
    node: `team:${tm.id}`,
    kind: "team",
    id: tm.id,
    label: tm.name,
    parent,
    ...(companyName ? { companyName } : {}),
  });
  const project = (p: Project, parent: string | null, companyName?: string): AutonomyScope => ({
    node: `project:${p.id}`,
    kind: "project",
    id: p.id,
    label: p.name,
    parent,
    ...(companyName ? { companyName } : {}),
  });
  const known = (companyId?: string | null) => !!companyId && companyIds.has(companyId);
  return [
    ...companies.flatMap((c): AutonomyScope[] => [
      { node: `company:${c.id}`, kind: "company", id: c.id, label: c.name, parent: null },
      ...teams
        .filter((tm) => tm.companyId === c.id)
        .map((tm) => team(tm, `company:${c.id}`, c.name)),
      ...projects
        .filter((p) => p.companyId === c.id)
        .map((p) => project(p, `company:${c.id}`, c.name)),
    ]),
    ...teams.filter((tm) => !known(tm.companyId)).map((tm) => team(tm, null)),
    ...projects.filter((p) => !known(p.companyId)).map((p) => project(p, null)),
  ];
}

/** The scope's own (possibly absent) override.  */
export function overrideOf(
  automation: AutopilotAutomation,
  scope: AutonomyScope,
): AutomationOverride | undefined {
  if (scope.kind === "company") return automation.companies[scope.id];
  if (scope.kind === "team") return automation.teams[scope.id];
  return automation.projects[scope.id];
}

/** The stored cells of every scope (the mode is never applied), resolved top-down from all-manual. */
export function effectiveByNode(
  automation: AutopilotAutomation,
  scopes: AutonomyScope[],
): Record<string, AutomationLevels> {
  const out: Record<string, AutomationLevels> = {};
  for (const scope of scopes) {
    out[scope.node] = applyOverride(
      (scope.parent ? out[scope.parent] : undefined) ?? NO_AUTOMATION,
      overrideOf(automation, scope),
    );
  }
  return out;
}

/** A row of the levels table; `path` = its ancestors, `viaDiff` = shown only because it differs. */
export interface VisibleScope {
  scope: AutonomyScope;
  path: AutonomyScope[];
  viaDiff: boolean;
}

/**
 * The rows to render. Top-level rows always show; a nested row shows when every ancestor
 * is open, or (even under collapsed ancestors) when its effective levels differ from its parent's:
 * "show what differs, hide what's the same". Works for any depth.
 */
export function visibleScopes(
  scopes: AutonomyScope[],
  eff: Record<string, AutomationLevels>,
  open: Record<string, boolean>,
): VisibleScope[] {
  const byNode = new Map(scopes.map((s) => [s.node, s]));
  return scopes.flatMap((scope): VisibleScope[] => {
    const path: AutonomyScope[] = [];
    for (let p = scope.parent ? byNode.get(scope.parent) : undefined; p; ) {
      path.unshift(p);
      p = p.parent ? byNode.get(p.parent) : undefined;
    }
    if (path.every((a) => open[a.node])) return [{ scope, path, viaDiff: false }];
    const mine = eff[scope.node];
    const parent = (scope.parent ? eff[scope.parent] : undefined) ?? NO_AUTOMATION;
    const differs = !!mine && AUTOMATION_KEYS.some((k) => mine[k] !== parent[k]);
    return differs ? [{ scope, path, viaDiff: true }] : [];
  });
}

const bucket = (scope: AutonomyScope) =>
  scope.kind === "company" ? "companies" : scope.kind === "project" ? "projects" : "teams";

/** Replace one company/team/project override (an empty one removes it). */
function withOverride(
  automation: AutopilotAutomation,
  scope: AutonomyScope,
  next: AutomationOverride,
): AutopilotAutomation {
  const key = bucket(scope);
  const rest = { ...automation[key] };
  delete rest[scope.id];
  return { ...automation, [key]: hasOverride(next) ? { ...rest, [scope.id]: next } : rest };
}

/**
 * Set one capability of a scope. A level equal to the parent's effective one (all-manual for a
 * top-level row) removes the override (the scope inherits again).
 */
export function setLevel(
  automation: AutopilotAutomation,
  scope: AutonomyScope,
  parentEffective: AutomationLevels,
  key: AutomationKey,
  level: AutomationLevel,
): AutopilotAutomation {
  const next: AutomationOverride = { ...overrideOf(automation, scope) };
  if (level === parentEffective[key]) delete next[key];
  else next[key] = level;
  return withOverride(automation, scope, next);
}

export const inheritAll = (automation: AutopilotAutomation, scope: AutonomyScope) =>
  withOverride(automation, scope, {});

/** Companies/teams/projects that override something (the header menu and the levels page list them). */
export const exceptionsOf = (automation: AutopilotAutomation, scopes: AutonomyScope[]) =>
  scopes.filter((scope) => hasOverride(overrideOf(automation, scope)));

/** The capabilities that resolve to `manual` (nothing is started, the operator does it). */
export const manualKeys = (levels: AutomationLevels): AutomationKey[] =>
  AUTOMATION_KEYS.filter((k) => levels[k] === "manual");
