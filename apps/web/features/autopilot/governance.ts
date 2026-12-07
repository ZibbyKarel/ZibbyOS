import type {
  AutonomyActions,
  AutopilotAutomation,
  Company,
  Project,
  Team,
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
    return { p, companyId, teamId };
  });
  const projectsUnder = (companyId: string | undefined, teamId: string | undefined) =>
    placed
      .filter((x) => x.companyId === companyId && x.teamId === teamId)
      .map((x) => node("project", x.p.id, x.p.name));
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
  const bucket = ({ company: "companies", team: "teams", project: "projects" } as const)[n.kind];
  return keys(actions[bucket]?.[n.refId]) + keys(automation[bucket]?.[n.refId]);
}
