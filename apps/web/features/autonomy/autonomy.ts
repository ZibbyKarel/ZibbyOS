import {
  type AutomationOverride,
  type AutonomyAutomation,
  type Company,
  type Project,
  type Team,
} from "@zibby/contracts";
import type { ZibbyOrbState, ZibbyStatus } from "@zibby/design-system";

/** What the TopBar pill shows: on duty, or off duty (paused). */
export type ZibbyPillKey = "paused" | "on";

export const pillKey = (paused: boolean): ZibbyPillKey => (paused ? "paused" : "on");

/** The DS tone of the pill (a colour, never shown as text): grey off duty, amber on duty. */
export const pillTone = (key: ZibbyPillKey): ZibbyStatus => (key === "paused" ? "paused" : "auto");

/** Orb state of the pill and the menu head per key. */
export const PILL_ORB: Record<ZibbyPillKey, ZibbyOrbState> = { paused: "sleep", on: "speak" };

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

export const EMPTY_AUTOMATION: AutonomyAutomation = {
  companies: {},
  teams: {},
  projects: {},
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
  automation: AutonomyAutomation,
  scope: AutonomyScope,
): AutomationOverride | undefined {
  if (scope.kind === "company") return automation.companies[scope.id];
  if (scope.kind === "team") return automation.teams[scope.id];
  return automation.projects[scope.id];
}

/** Companies/teams/projects that override something (the header menu and the levels page list them). */
export const exceptionsOf = (automation: AutonomyAutomation, scopes: AutonomyScope[]) =>
  scopes.filter((scope) => hasOverride(overrideOf(automation, scope)));
