import {
  AUTOMATION_LEVEL_RANK,
  AUTONOMY_ACTIONS,
  type AutomationKey,
  type AutomationLevel,
  type AutonomyActionId,
  type AutonomyActions,
  type AutopilotAutomation,
  type Company,
  type Project,
  type Team,
} from "@zibby/contracts";

export type GovKind = "root" | "company" | "team" | "project";

/** One node of the autonomy tree: root „Výchozí“ › company › team › project. */
export interface GovNode {
  /** `root`, `company:<id>`, `team:<id>` or `project:<id>`. */
  id: string;
  kind: GovKind;
  /** The entity id (empty for the root). */
  refId: string;
  /** The entity name; the root's label is translated by the screen. */
  label: string;
  /** Absent on a leaf (the DS tree draws any `children` array as a branch). */
  children?: GovNode[];
  /**
   * A project's own team when the tree does not nest it there (the team is in another company).
   * Actions still resolve through it, as the engine's place carries `project.teamId`.
   */
  team?: GovNode;
}

const node = (kind: GovKind, refId: string, label: string, children: GovNode[] = []): GovNode => ({
  id: kind === "root" ? "root" : `${kind}:${refId}`,
  kind,
  refId,
  label,
  ...(children.length ? { children } : {}),
});

/**
 * The tree the action engine resolves along. A project's company is its own `companyId`, else
 * its team's (as `AutopilotService.actionAt`). A project sits under its team when the team is in
 * that same company, else directly under the company. Teams and projects without a known company
 * hang under the root.
 *
 * The engine is stricter in two rare cases the tree cannot show: a project with a dangling `teamId`
 * and no `companyId` resolves at the strictest place anywhere (`allActionPlaces`), and a dangling
 * `companyId` still keys any stale overrides stored under it.
 */
export function buildGovernanceTree(
  companies: Company[],
  teams: Team[],
  projects: Project[],
): GovNode[] {
  const companyIds = new Set(companies.map((c) => c.id));
  const known = (id?: string | null) => (id && companyIds.has(id) ? id : undefined);
  const teamById = new Map(teams.map((tm) => [tm.id, tm]));
  const placed = projects.map((p) => {
    const team = p.teamId ? teamById.get(p.teamId) : undefined;
    const companyId = known(p.companyId ?? team?.companyId);
    const teamId = team && known(team.companyId) === companyId ? team.id : undefined;
    const otherTeam = team && !teamId ? node("team", team.id, team.name) : undefined;
    return { p, companyId, teamId, otherTeam };
  });
  const projectsUnder = (companyId: string | undefined, teamId: string | undefined) =>
    placed
      .filter((x) => x.companyId === companyId && x.teamId === teamId)
      .map((x) => ({
        ...node("project", x.p.id, x.p.name),
        ...(x.otherTeam ? { team: x.otherTeam } : {}),
      }));
  const teamNodes = (companyId: string | undefined) =>
    teams
      .filter((tm) => known(tm.companyId) === companyId)
      .map((tm) => node("team", tm.id, tm.name, projectsUnder(companyId, tm.id)));
  return [
    node("root", "", "", [
      ...companies.map((c) =>
        node("company", c.id, c.name, [...teamNodes(c.id), ...projectsUnder(c.id, undefined)]),
      ),
      ...teamNodes(undefined),
      ...projectsUnder(undefined, undefined),
    ]),
  ];
}

/** The path from the root to the node (inclusive); empty when the id is not in the tree. */
export function chainOf(tree: GovNode[], nodeId: string): GovNode[] {
  for (const n of tree) {
    if (n.id === nodeId) return [n];
    const rest = chainOf(n.children ?? [], nodeId);
    if (rest.length) return [n, ...rest];
  }
  return [];
}

const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();

/**
 * Ids of the nodes whose label contains `query` (case and diacritics ignored), plus their
 * ancestors (the path to them) and descendants (a matched company shows its teams and projects).
 */
export function matchIds(tree: GovNode[], query: string): Set<string> {
  const q = fold(query.trim());
  const out = new Set<string>();
  const all = (n: GovNode): string[] => [n.id, ...(n.children ?? []).flatMap(all)];
  const walk = (n: GovNode, path: string[]) => {
    if (q && fold(n.label).includes(q)) for (const id of [...path, ...all(n)]) out.add(id);
    for (const c of n.children ?? []) walk(c, [...path, n.id]);
  };
  for (const n of tree) walk(n, []);
  return out;
}

const keys = (o: object | undefined) =>
  o ? Object.values(o).filter((v) => v !== undefined).length : 0;

/** How many actions and capabilities the node sets itself (the root has no capabilities). */
export function overrideCount(
  n: GovNode,
  actions: AutonomyActions,
  automation: AutopilotAutomation,
): number {
  if (n.kind === "root") return keys(actions.defaults);
  const bucket = BUCKET[n.kind];
  return keys(actions[bucket]?.[n.refId]) + keys(automation[bucket]?.[n.refId]);
}

type Bucket = "companies" | "teams" | "projects";
const BUCKET = {
  company: "companies",
  team: "teams",
  project: "projects",
} as const satisfies Record<Exclude<GovKind, "root">, Bucket>;

const lower = (a: AutomationLevel, b: AutomationLevel): AutomationLevel =>
  AUTOMATION_LEVEL_RANK[b] < AUTOMATION_LEVEL_RANK[a] ? b : a;

/** Where an inherited value comes from: a node id, or `builtin` (the catalog's default). */
export interface Effective {
  level: AutomationLevel;
  from: string;
}

/**
 * The nodes an action resolves along, like the engine's place `{ companyId, teamId, projectId }`:
 * a project uses its own team (`team`, possibly another company's), never a tree-only one.
 */
function actionPath(chain: GovNode[]): GovNode[] {
  const last = chain.at(-1);
  if (last?.kind !== "project") return chain;
  const rest = chain.slice(0, -1).filter((n) => n.kind !== "team");
  const team = last.team ?? chain.find((n) => n.kind === "team");
  return [...rest, ...(team ? [team] : []), last];
}

/** The node's own action value (root = `defaults`). */
export const ownAction = (actions: AutonomyActions, n: GovNode, id: AutonomyActionId) =>
  n.kind === "root" ? actions.defaults[id] : actions[BUCKET[n.kind]][n.refId]?.[id];

/** Mirrors `resolveActionLevel`: the nearest explicit value wins, then the ceiling caps it. */
export function effectiveAction(
  actions: AutonomyActions,
  chain: GovNode[],
  id: AutonomyActionId,
): Effective {
  const def = AUTONOMY_ACTIONS[id];
  let out: Effective = { level: def.default, from: "builtin" };
  for (const n of actionPath(chain)) {
    const v = ownAction(actions, n, id);
    if (v) out = { level: v, from: n.id };
  }
  return def.ceiling ? { ...out, level: lower(out.level, def.ceiling) } : out;
}

/** The node's own capability value (the root has none). */
export const ownCapability = (automation: AutopilotAutomation, n: GovNode, key: AutomationKey) =>
  n.kind === "root" ? undefined : automation[BUCKET[n.kind]]?.[n.refId]?.[key];

/**
 * A capability's level: manual (the implicit root) ← company ← team ← project, nearest wins. A
 * project skips the team (`docs/api/autopilot.md`: `Project.teamId` never picks the team level).
 */
export function effectiveCapability(
  automation: AutopilotAutomation,
  chain: GovNode[],
  key: AutomationKey,
): Effective {
  const project = chain.at(-1)?.kind === "project";
  let out: Effective = { level: "manual", from: "root" };
  for (const n of chain) {
    if (project && n.kind === "team") continue;
    const v = ownCapability(automation, n, key);
    if (v) out = { level: v, from: n.id };
  }
  return out;
}

/** Replace one key of one node's record; an empty record is dropped. */
function withKey<T extends string>(
  record: Partial<Record<T, AutomationLevel>> | undefined,
  key: T,
  level: AutomationLevel | undefined,
): Partial<Record<T, AutomationLevel>> {
  const next: Partial<Record<T, AutomationLevel>> = { ...record };
  if (level === undefined) delete next[key];
  else next[key] = level;
  return next;
}

function inBucket<V extends object>(
  records: Record<string, V>,
  refId: string,
  next: V,
): Record<string, V> {
  const rest = { ...records };
  delete rest[refId];
  return Object.keys(next).length ? { ...rest, [refId]: next } : rest;
}

/**
 * Set (or with `undefined`, clear = Dědit) one action on a node. On the root a value equal to the
 * built-in default is cleared, so the root never counts a no-op as an override.
 */
export function setAction(
  actions: AutonomyActions,
  n: GovNode,
  id: AutonomyActionId,
  level: AutomationLevel | undefined,
): AutonomyActions {
  if (n.kind === "root") {
    const v = level === AUTONOMY_ACTIONS[id].default ? undefined : level;
    return { ...actions, defaults: withKey(actions.defaults, id, v) };
  }
  const b = BUCKET[n.kind];
  return {
    ...actions,
    [b]: inBucket(actions[b], n.refId, withKey(actions[b][n.refId], id, level)),
  };
}

/** Set (or clear) one capability on a company, team or project; the root has none. */
export function setCapability(
  automation: AutopilotAutomation,
  n: GovNode,
  key: AutomationKey,
  level: AutomationLevel | undefined,
): AutopilotAutomation {
  if (n.kind === "root") return automation;
  const b = BUCKET[n.kind];
  const records = automation[b] ?? {};
  return { ...automation, [b]: inBucket(records, n.refId, withKey(records[n.refId], key, level)) };
}
