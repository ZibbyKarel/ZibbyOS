import { Injectable } from "@nestjs/common";
import { AgentsStorageService } from "../agents/agents.storage.service";
import { LoopsStorageService } from "../loops/loops.storage.service";
import { SkillsStorageService } from "../skills/skills.storage.service";
import { WorkflowsStorageService } from "../workflows/workflows.storage.service";

/** One catalog row: what a goal planner / director may name. */
export interface GoalCatalogEntry {
  id: string;
  name: string;
  /** One line (collapsed whitespace), may be empty. */
  description: string;
}

export interface GoalCatalog {
  agents: GoalCatalogEntry[];
  workflows: GoalCatalogEntry[];
  skills: GoalCatalogEntry[];
  loops: GoalCatalogEntry[];
}

/** At most this many catalog lines go into a prompt. */
export const GOAL_CATALOG_MAX_ENTRIES = 80;
/** Every catalog line is cut to this many characters. */
export const GOAL_CATALOG_LINE_MAX = 160;

const oneLine = (text: string | undefined): string => (text ?? "").replace(/\s+/g, " ").trim();

function entry(item: {
  id: string;
  name?: string;
  desc?: string;
  description?: string;
}): GoalCatalogEntry {
  return {
    id: item.id,
    name: oneLine(item.name) || item.id,
    description: oneLine(item.description ?? item.desc),
  };
}

/**
 * The stored roster as compact entries (agents without the `proposed` ones, workflows, skills,
 * loops). Read on demand, never cached: the operator edits the library at any time. Reused by
 * the goal planner prompt and the director's `catalog_list`.
 */
@Injectable()
export class GoalCatalogService {
  constructor(
    private readonly agents: AgentsStorageService,
    private readonly workflows: WorkflowsStorageService,
    private readonly skills: SkillsStorageService,
    private readonly loops: LoopsStorageService,
  ) {}

  async list(): Promise<GoalCatalog> {
    // A broken store must not stop planning: that kind is simply empty.
    const [agents, workflows, skills, loops] = await Promise.all([
      this.agents.listActive().catch(() => []),
      this.workflows.list().catch(() => []),
      this.skills.list().catch(() => []),
      this.loops.list().catch(() => []),
    ]);
    const byId = (a: GoalCatalogEntry, b: GoalCatalogEntry) => a.id.localeCompare(b.id);
    return {
      agents: agents.map(entry).sort(byId),
      workflows: workflows.map(entry).sort(byId),
      skills: skills.map(entry).sort(byId),
      loops: loops.map(entry).sort(byId),
    };
  }
}

const KINDS = [
  ["agents", "agent"],
  ["workflows", "workflow"],
  ["loops", "loop"],
  ["skills", "skill"],
] as const;

/** `- kind id — name: description`, cut to {@link GOAL_CATALOG_LINE_MAX}. */
function line(kind: string, e: GoalCatalogEntry): string {
  const head = `- ${kind} ${e.id}`;
  const name = e.name !== e.id ? ` — ${e.name}` : "";
  const text = `${head}${name}${e.description ? `: ${e.description}` : ""}`;
  return text.length > GOAL_CATALOG_LINE_MAX
    ? `${text.slice(0, GOAL_CATALOG_LINE_MAX - 1)}…`
    : text;
}

/**
 * The catalog as prompt lines, at most `max` of them. Each kind first gets an equal share, the
 * rest goes to the kinds in the order agents, workflows, loops, skills (agents and workflows
 * are the valid `targetId`s), so a huge skill library cannot crowd out the agents. A final line
 * says how many entries did not fit. The caller fences the text as untrusted data.
 */
export function buildGoalCatalogSection(
  catalog: GoalCatalog,
  max: number = GOAL_CATALOG_MAX_ENTRIES,
): string {
  const share = Math.floor(max / KINDS.length);
  const taken = new Map<string, number>(KINDS.map(([key]) => [key, 0]));
  let left = max;
  for (const pass of [share, max]) {
    for (const [key] of KINDS) {
      const used = taken.get(key) ?? 0;
      const grant = Math.min(catalog[key].length - used, Math.min(pass - used, left));
      if (grant <= 0) continue;
      taken.set(key, used + grant);
      left -= grant;
    }
  }
  const lines: string[] = [];
  let total = 0;
  for (const [key, kind] of KINDS) {
    total += catalog[key].length;
    for (const e of catalog[key].slice(0, taken.get(key) ?? 0)) lines.push(line(kind, e));
  }
  if (!lines.length) return "(the catalog is empty)";
  if (total > lines.length) lines.push(`(+${total - lines.length} more not listed)`);
  return lines.join("\n");
}
