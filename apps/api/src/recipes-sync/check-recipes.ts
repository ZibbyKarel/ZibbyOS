/**
 * Cross-repo check: is a `zibby-recipes` clone consistent with the app's schemas? Runs in
 * the API before a recipes push; `tools/check-recipes.mjs` is the CLI over it.
 *
 * Layout (shared/data-dir.ts): agents/<id>.md and skills/<id>/SKILL.md at the root,
 * everything else under zibbyos/<kind>/ (workflows = *.workflow.md). The field mapping
 * mirrors the *.storage.service.ts `fromFrontmatter` of agents / skills / workflows.
 * Unlike the app (which silently skips a broken file), every problem is listed.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import * as C from "@zibby/contracts";
import matter from "gray-matter";

export interface RecipesCheck {
  problems: string[];
  warnings: string[];
  /** One line of counts for the CLI. */
  summary: string;
}

type Data = Record<string, unknown>;

export function checkRecipes(
  root: string,
  externalSkillsFile: string = path.join(
    homedir(),
    "Library",
    "Application Support",
    "ZibbyOS",
    "data",
    "external-skills.json",
  ),
): RecipesCheck {
  const problems: string[] = [];
  const warnings: string[] = [];
  const warn = (where: string, msg: string) =>
    warnings.push(`${path.relative(root, where) || where}: ${msg}`);
  const bad = (where: string, msg: string) =>
    problems.push(`${path.relative(root, where) || where}: ${msg}`);
  const issues = (r: { error: { issues: { path: PropertyKey[]; message: string }[] } }) =>
    r.error.issues.map((i) => `${i.path.join(".") || "(root)"} ${i.message}`).join("; ");
  const pick = (obj: Data, keys: string[]) =>
    Object.fromEntries(keys.filter((k) => obj[k] !== undefined).map((k) => [k, obj[k]]));

  const ls = (dir: string) => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : []);
  const readMd = (file: string): { data: Data; body: string } | null => {
    try {
      const m = matter(readFileSync(file, "utf8"));
      return { data: m.data ?? {}, body: m.content.trim() };
    } catch (e) {
      bad(file, `unreadable frontmatter: ${String((e as Error).message).split("\n")[0]}`);
      return null;
    }
  };
  const readJson = (file: string) => {
    try {
      return JSON.parse(readFileSync(file, "utf8"));
    } catch (e) {
      bad(file, `invalid JSON: ${(e as Error).message}`);
      return null;
    }
  };
  const jsonFiles = (kind: string) =>
    ls(path.join(root, "zibbyos", kind)).filter(
      (e) => e.isFile() && e.name.endsWith(".json") && !e.name.startsWith("_"),
    );

  if (!existsSync(root))
    return { problems: [`recipes dir not found: ${root}`], warnings: [], summary: "" };

  // departments
  const departments = new Set<string>();
  for (const e of jsonFiles("departments")) {
    const file = path.join(root, "zibbyos/departments", e.name);
    const j = readJson(file);
    if (!j) continue;
    const r = C.DepartmentSchema.safeParse(j);
    if (!r.success) bad(file, `DepartmentSchema: ${issues(r)}`);
    departments.add(j.id ?? e.name.slice(0, -5));
  }

  // agents
  const agents = new Map<string, Data>();
  for (const e of ls(path.join(root, "agents"))) {
    if (!e.isFile() || !e.name.endsWith(".md") || e.name.startsWith("_")) continue;
    const file = path.join(root, "agents", e.name);
    const id = e.name.slice(0, -3);
    const md = readMd(file);
    if (!md) continue;
    const { data: d, body } = md;
    // Strict variant of AgentsStorageService.fromFrontmatter: bad values are reported, not dropped.
    const cand: Data = {
      id,
      instructions: body,
      ...pick(d, [
        "name",
        "description",
        "glyph",
        "avatar",
        "category",
        "tools",
        "plugins",
        "model",
        "thinking",
        "engine",
        "engineModel",
        "requires_approval",
        "risk",
        "gates",
        "status",
        "departments",
      ]),
    };
    if (typeof d.tools === "string") cand.tools = d.tools.split(/[,\s]+/).filter(Boolean);
    if ("department" in d)
      bad(file, 'legacy frontmatter key "department" (now "departments": [..])');
    const r = C.AgentSchema.safeParse(cand);
    if (!r.success) bad(file, `AgentSchema: ${issues(r)}`);
    agents.set(id, d);
    for (const dep of Array.isArray(d.departments) ? d.departments : [])
      if (!departments.has(dep)) bad(file, `departments: "${dep}" not in zibbyos/departments/`);
  }

  // installed external (GitHub) skills: phase skills may legitimately point at these
  const externalSkills = new Set<string>();
  try {
    if (existsSync(externalSkillsFile))
      for (const r of JSON.parse(readFileSync(externalSkillsFile, "utf8")))
        externalSkills.add(r.id);
  } catch {
    // unreadable registry: external ids simply stay unknown (warnings below)
  }

  // skills
  const skills = new Set<string>();
  for (const e of ls(path.join(root, "skills"))) {
    if (!e.isDirectory()) continue;
    const file = path.join(root, "skills", e.name, "SKILL.md");
    if (!existsSync(file)) {
      bad(path.join(root, "skills", e.name), "directory has no SKILL.md");
      continue;
    }
    skills.add(e.name);
    const md = readMd(file);
    if (!md) continue;
    const { data: d, body } = md;
    if (d.name !== e.name)
      bad(file, `frontmatter name "${d.name}" must equal the directory name "${e.name}"`);
    if (typeof d.description !== "string" || !d.description) bad(file, 'missing "description"');
    const r = C.SkillSchema.safeParse({
      id: e.name,
      instructions: body,
      name: d.title,
      desc: d.description,
      ...pick(d, ["glyph", "category", "requires_approval", "risk"]),
    });
    if (!r.success) bad(file, `SkillSchema: ${issues(r)}`);
  }

  // workflows (collect ids first: sub-workflow / branch references may point forward)
  const wfDir = path.join(root, "zibbyos/workflows");
  const EXT = ".workflow.md";
  const wfFiles = ls(wfDir).filter((e) => e.isFile() && e.name.endsWith(EXT));
  const workflows = new Set(wfFiles.map((e) => e.name.slice(0, -EXT.length)));
  for (const e of wfFiles) {
    const file = path.join(wfDir, e.name);
    const id = e.name.slice(0, -EXT.length);
    const md = readMd(file);
    if (!md) continue;
    const { data: d, body } = md;
    // WorkflowPhaseSchema strips unknown keys, so the legacy `skill:` must be caught here.
    (Array.isArray(d.phases) ? d.phases : []).forEach((p, i) => {
      if (p && typeof p === "object" && "skill" in p)
        bad(file, `phases[${i}] (${p.id}): legacy "skill:" key, use "skills: [..]"`);
    });
    // A bare `assets/<file>` avatar is valid on disk (AvatarAssetStore) but the schema only
    // accepts the inlined form, so check the file here and hide it from the schema.
    let avatar = d.avatar;
    if (typeof avatar === "string" && avatar.startsWith("assets/")) {
      if (!existsSync(path.join(wfDir, avatar)))
        warn(file, `avatar "${avatar}" file not found in zibbyos/workflows/`);
      avatar = undefined;
    }
    const r = C.WorkflowSchema.safeParse({
      id,
      instructions: body,
      phases: d.phases,
      avatar,
      ...pick(d, [
        "name",
        "desc",
        "outputs",
        "department",
        "complexity",
        "budget",
        "project",
        "requires",
        "advisor",
      ]),
    });
    if (!r.success) {
      bad(file, `WorkflowSchema: ${issues(r)}`);
      continue;
    }
    if (r.data.department && !departments.has(r.data.department))
      bad(file, `department "${r.data.department}" not in zibbyos/departments/`);
    for (const p of r.data.phases) {
      const at = `phase "${p.id}"`;
      if (p.agent && !agents.has(p.agent)) bad(file, `${at}: agent "${p.agent}" not in agents/`);
      for (const s of p.skills ?? [])
        if (!skills.has(s) && !externalSkills.has(s))
          warn(file, `${at}: skill "${s}" not in skills/ and not an installed external skill`);
      if (p.workflow && !workflows.has(p.workflow))
        bad(file, `${at}: sub-workflow "${p.workflow}" not found`);
      for (const b of p.branches ?? []) {
        const bat = `${at}: branch "${b.id}"`;
        if (b.type === "agent" || b.type === "tool") {
          // Inline step: check its agent and skills like a phase's.
          if (b.agent && !agents.has(b.agent))
            bad(file, `${bat}: agent "${b.agent}" not in agents/`);
          for (const s of b.skills ?? [])
            if (!skills.has(s) && !externalSkills.has(s))
              warn(file, `${bat}: skill "${s}" not in skills/ and not an installed external skill`);
        } else if (!workflows.has(b.workflow ?? "")) {
          bad(file, `${bat}: workflow "${b.workflow}" not found`);
        }
      }
    }
  }

  // automations: target.agentId / workflowId / task target {kind, id}
  let automationCount = 0;
  for (const e of jsonFiles("automations")) {
    const file = path.join(root, "zibbyos/automations", e.name);
    const j = readJson(file);
    if (!j) continue;
    automationCount++;
    // `enabled` is per machine (rejected below), so the definition is parsed without it.
    const r = C.AutomationSchema.safeParse({ ...j, enabled: false });
    if (!r.success) bad(file, `AutomationSchema: ${issues(r)}`);
    const t = j.target ?? {};
    if (t.type === "agent" && !agents.has(t.agentId))
      bad(file, `target agent "${t.agentId}" not in agents/`);
    if (t.type === "workflow" && !workflows.has(t.workflowId))
      bad(file, `target workflow "${t.workflowId}" not found`);
    const tt = t.target;
    if (tt?.kind === "agent" && !agents.has(tt.id))
      bad(file, `task target agent "${tt.id}" not in agents/`);
    if (tt?.kind === "workflow" && !workflows.has(tt.id))
      bad(file, `task target workflow "${tt.id}" not found`);
    if (tt?.kind === "department" && !departments.has(tt.id))
      bad(file, `task target department "${tt.id}" not in zibbyos/departments/`);
  }

  // teams / commands: no agent-id field exists today; checked only if a file ever carries one.
  for (const kind of ["teams", "commands"]) {
    for (const e of ls(path.join(root, "zibbyos", kind)).filter((x) => x.isFile())) {
      const file = path.join(root, "zibbyos", kind, e.name);
      let data;
      if (e.name.endsWith(".json")) data = readJson(file);
      else if (e.name.endsWith(".md")) data = readMd(file)?.data;
      for (const item of Array.isArray(data) ? data : [data])
        for (const key of ["agent", "agentId"])
          if (typeof item?.[key] === "string" && !agents.has(item[key]))
            bad(file, `${key} "${item[key]}" not in agents/`);
    }
  }

  // Machine settings live in the app's data dir, never in recipes (they are shared between
  // machines): what is switched on, and user home paths (write `$HOME` instead).
  const forbid = (file: string, value: Record<string, unknown> | null, keys: string[]) => {
    for (const key of keys)
      if (value?.[key] !== undefined) bad(file, `"${key}" is a machine setting, remove it`);
  };
  for (const e of jsonFiles("automations")) {
    const file = path.join(root, "zibbyos/automations", e.name);
    forbid(file, readJson(file), ["enabled", "lastFiredAt"]);
  }
  for (const e of jsonFiles("mcp-servers")) {
    const file = path.join(root, "zibbyos/mcp-servers", e.name);
    const server = readJson(file);
    forbid(file, server, ["enabled"]);
    const home = JSON.stringify(server ?? {}).match(/\/(Users|home)\/[^/"\\\s]+/);
    if (home) bad(file, `absolute user home path "${home[0]}", use $HOME`);
  }
  const companiesFile = path.join(root, "zibbyos/companies/_companies.json");
  const companies: unknown = existsSync(companiesFile) ? readJson(companiesFile) : null;
  for (const c of Array.isArray(companies) ? companies : [])
    forbid(companiesFile, c, ["roadmapDefaults"]);

  return {
    problems,
    warnings,
    summary: `${agents.size} agents, ${skills.size} skills, ${workflows.size} workflows, ${departments.size} departments, ${automationCount} automations`,
  };
}
