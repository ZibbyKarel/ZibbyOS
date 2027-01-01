import { type SelfApiClient, isPlainObject } from "./self-api.current";

/** Which field names point at an entity of a router, and which task-target kind does. */
const REFERENCE: Record<string, { keys: readonly string[]; targetKind?: string }> = {
  agents: { keys: ["agent", "agentId", "agents"], targetKind: "agent" },
  workflows: { keys: ["workflow", "workflowId", "workflows"], targetKind: "workflow" },
  skills: { keys: ["skill", "skills"] },
  automations: { keys: ["automationId"] },
  goals: { keys: ["goalId", "goal", "goals"], targetKind: "goal" },
  teams: { keys: ["teamId"] },
  companies: { keys: ["companyId"] },
};

/** Where a reference can be stored: list routes, called directly on the loopback client. */
const SOURCES: ReadonlyArray<readonly [router: string, route: string, label: string]> = [
  ["workflows", "listWorkflows", "workflow"],
  ["agents", "listAgents", "agent"],
  ["automations", "listAutomations", "automatizace"],
  ["goals", "listGoals", "cíl"],
  ["projects", "listProjects", "projekt"],
  ["teams", "listTeams", "tým"],
  ["companies", "listCompanies", "firma"],
  ["departments", "getDepartments", "oddělení"],
  ["loops", "listLoops", "smyčka"],
];

function refersTo(value: unknown, id: string, router: string): boolean {
  if (Array.isArray(value)) return value.some((item) => refersTo(item, id, router));
  if (!isPlainObject(value)) return false;
  const rule = REFERENCE[router];
  if (!rule) return false;
  if (rule.targetKind && value.kind === rule.targetKind && value.id === id) return true;
  return Object.entries(value).some(([key, v]) => {
    if (rule.keys.includes(key)) {
      const named = (x: unknown) => x === id || (isPlainObject(x) && x.id === id);
      if (named(v) || (Array.isArray(v) && v.some(named))) return true;
    }
    return refersTo(v, id, router);
  });
}

/**
 * What still refers to an entity, one Czech line per referrer. Informational: a source that
 * cannot be read is named as unchecked. Roadmap items and past tasks are not searched.
 */
export async function findReferrers(
  client: SelfApiClient,
  router: string,
  id: string,
): Promise<string[]> {
  const found: string[] = [];
  for (const [source, route, label] of SOURCES) {
    let body: unknown;
    try {
      const res = await client(source, route)?.({});
      if (!res || res.status < 200 || res.status >= 300) throw new Error("unreadable");
      body = res.body;
    } catch {
      found.push(`(neověřeno: ${label} se nepodařilo načíst)`);
      continue;
    }
    const items = Array.isArray(body)
      ? body
      : ((isPlainObject(body) ? Object.values(body).find(Array.isArray) : undefined) ?? [body]);
    for (const item of items) {
      if (!isPlainObject(item) || (source === router && item.id === id)) continue;
      if (refersTo(item, id, router)) found.push(`${label} „${String(item.id ?? item.name)}"`);
    }
  }
  if (router === "goals") found.push(...(await goalRoadmapItems(client, id)));
  return found;
}

/** The roadmap items the goal owns, project by project. */
async function goalRoadmapItems(client: SelfApiClient, goalId: string): Promise<string[]> {
  const unread = "(neověřeno: roadmapy se nepodařilo načíst)";
  const list = async (router: string, route: string, params?: Record<string, string>) => {
    const res = await client(router, route)?.(params ? { params } : {});
    if (!res || res.status !== 200 || !Array.isArray(res.body)) throw new Error("unreadable");
    return res.body.filter(isPlainObject);
  };
  const found: string[] = [];
  try {
    for (const project of await list("projects", "listProjects")) {
      const projectId = String(project.id);
      try {
        for (const item of await list("roadmap", "listRoadmapItems", { projectId })) {
          if (item.goalId === goalId) {
            found.push(`položka roadmapy „${String(item.id)}" (projekt ${projectId})`);
          }
        }
      } catch {
        found.push(`(neověřeno: roadmapu projektu ${projectId} se nepodařilo načíst)`);
      }
    }
  } catch {
    found.push(unread);
  }
  return found;
}
