#!/usr/bin/env node
/**
 * Cross-repo check: is a `zibby-recipes` clone consistent with the app's schemas?
 *
 *   node tools/check-recipes.mjs [recipesDir]      (pnpm check:recipes [recipesDir])
 *
 * recipesDir defaults to $ZIBBY_RECIPES_DIR, then ~/Documents/AI/ZibbyOS/recipes (legacy fallback ~/AI/ZibbyOS/recipes). Layout
 * (apps/api/src/shared/data-dir.ts): agents/<id>.md and skills/<id>/SKILL.md at the
 * root, everything else under zibbyos/<kind>/ (workflows = *.workflow.md).
 *
 * Runs under plain node: @zibby/contracts is TypeScript-only, so it is loaded through
 * the ts-node already installed for apps/api (`ts-node` transpile-only), the same
 * toolchain `self-knowledge:generate` uses. Frontmatter is parsed with the apps/api
 * `gray-matter`, and the field mapping mirrors the *.storage.service.ts
 * `fromFrontmatter` of agents / skills / workflows. Unlike the app (which silently
 * skips a broken file), every problem is listed. Exit 1 on problems, 0 otherwise.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const apiRequire = createRequire(path.join(repo, "apps/api/package.json"));
process.env.TS_NODE_PROJECT = path.join(repo, "apps/api/tsconfig.json");
apiRequire("ts-node").register({ transpileOnly: true });
const matter = apiRequire("gray-matter");
const C = apiRequire("@zibby/contracts");

const defaultRecipes = path.join(homedir(), "Documents", "AI", "ZibbyOS", "recipes");
const legacyRecipes = path.join(homedir(), "AI", "ZibbyOS", "recipes");
const root = path.resolve(
  process.argv[2] ??
    process.env.ZIBBY_RECIPES_DIR ??
    (existsSync(defaultRecipes) ? defaultRecipes : legacyRecipes),
);
const problems = [];
const warnings = [];
const warn = (where, msg) => warnings.push(`${path.relative(root, where) || where}: ${msg}`);
const bad = (where, msg) => problems.push(`${path.relative(root, where) || where}: ${msg}`);
const issues = (r) =>
  r.error.issues.map((i) => `${i.path.join(".") || "(root)"} ${i.message}`).join("; ");
const pick = (obj, keys) =>
  Object.fromEntries(keys.filter((k) => obj[k] !== undefined).map((k) => [k, obj[k]]));

const ls = (dir) => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : []);
const readMd = (file) => {
  try {
    const m = matter(readFileSync(file, "utf8"));
    return { data: m.data ?? {}, body: m.content.trim() };
  } catch (e) {
    bad(file, `unreadable frontmatter: ${e.message.split("\n")[0]}`);
    return null;
  }
};
const readJson = (file) => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    bad(file, `invalid JSON: ${e.message}`);
    return null;
  }
};
const jsonFiles = (kind) =>
  ls(path.join(root, "zibbyos", kind)).filter(
    (e) => e.isFile() && e.name.endsWith(".json") && !e.name.startsWith("_"),
  );

if (!existsSync(root)) {
  console.error(`recipes dir not found: ${root}`);
  process.exit(1);
}

// departments
const departments = new Set();
for (const e of jsonFiles("departments")) {
  const file = path.join(root, "zibbyos/departments", e.name);
  const j = readJson(file);
  if (!j) continue;
  const r = C.DepartmentSchema.safeParse(j);
  if (!r.success) bad(file, `DepartmentSchema: ${issues(r)}`);
  departments.add(j.id ?? e.name.slice(0, -5));
}

// agents
const agents = new Map();
for (const e of ls(path.join(root, "agents"))) {
  if (!e.isFile() || !e.name.endsWith(".md") || e.name.startsWith("_")) continue;
  const file = path.join(root, "agents", e.name);
  const id = e.name.slice(0, -3);
  const md = readMd(file);
  if (!md) continue;
  const { data: d, body } = md;
  // Strict variant of AgentsStorageService.fromFrontmatter: bad values are reported, not dropped.
  const cand = {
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
  if ("department" in d) bad(file, 'legacy frontmatter key "department" (now "departments": [..])');
  const r = C.AgentSchema.safeParse(cand);
  if (!r.success) bad(file, `AgentSchema: ${issues(r)}`);
  agents.set(id, d);
  for (const dep of Array.isArray(d.departments) ? d.departments : [])
    if (!departments.has(dep)) bad(file, `departments: "${dep}" not in zibbyos/departments/`);
}

// installed external (GitHub) skills: phase skills may legitimately point at these
const externalSkills = new Set();
try {
  const f = path.join(
    homedir(),
    "Library",
    "Application Support",
    "ZibbyOS",
    "data",
    "external-skills.json",
  );
  if (existsSync(f)) for (const r of JSON.parse(readFileSync(f, "utf8"))) externalSkills.add(r.id);
} catch {
  // unreadable registry: external ids simply stay unknown (warnings below)
}

// skills
const skills = new Set();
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
        if (b.agent && !agents.has(b.agent)) bad(file, `${bat}: agent "${b.agent}" not in agents/`);
        for (const s of b.skills ?? [])
          if (!skills.has(s) && !externalSkills.has(s))
            warn(file, `${bat}: skill "${s}" not in skills/ and not an installed external skill`);
      } else if (!workflows.has(b.workflow)) {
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
{
  const forbid = (file, value, keys) => {
    for (const key of keys)
      if (value?.[key] !== undefined) bad(file, `"${key}" is a machine setting, remove it`);
  };
  const load = (kind, name) => {
    const file = path.join(root, "zibbyos", kind, name);
    return [file, existsSync(file) ? readJson(file) : null];
  };
  for (const e of jsonFiles("automations"))
    forbid(...load("automations", e.name), ["enabled", "lastFiredAt"]);
  for (const e of jsonFiles("mcp-servers")) {
    const [file, server] = load("mcp-servers", e.name);
    forbid(file, server, ["enabled"]);
    const home = JSON.stringify(server ?? {}).match(/\/(Users|home)\/[^/"\\\s]+/);
    if (home) bad(file, `absolute user home path "${home[0]}", use $HOME`);
  }
  const [file, companies] = load("companies", "_companies.json");
  for (const c of Array.isArray(companies) ? companies : []) forbid(file, c, ["roadmapDefaults"]);
}

console.log(
  `recipes: ${root}\n${agents.size} agents, ${skills.size} skills, ${workflows.size} workflows, ${departments.size} departments, ${automationCount} automations`,
);
if (warnings.length)
  console.warn(`\n${warnings.length} warning(s):\n` + warnings.map((w) => `  - ${w}`).join("\n"));
if (problems.length) {
  console.error(`\n${problems.length} problem(s):\n` + problems.map((p) => `  - ${p}`).join("\n"));
  process.exit(1);
}
console.log("OK: no problems");
