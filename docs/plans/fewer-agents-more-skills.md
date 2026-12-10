# Fewer agents, more skills + `zibby-recipes` repo

Status: in progress (2026-12-10). Breaking change, shipped with the next minor release.

## Why

52 recipe agents, ~10 really used, most are 7–8 KB role essays that differ only in
prose. An agent's whole prompt rides every run; a skill loads on demand. Rule (already
in CLAUDE.md): **agent = permission boundary** (tools, gates, engine, context
isolation), **skill = know-how**. Model/thinking live on the workflow phase.

Recipes also move out of iCloud into the private git repo `ZibbyKarel/zibby-recipes`
(the old `ZibbyKarel/skills` marketplace repo, renamed + made private) so cloud
sessions can attach it and edits ship without an app release.

## Repo layout (`zibby-recipes`)

The repo root stays a Claude Code plugin (plugin `zibby`, marketplace `zibby-skills`,
names unchanged). Claude Code scans `skills/`, `agents/`, `commands/`, `hooks/`,
`workflows/` at a plugin root, so ZibbyOS-only kinds move under `zibbyos/`:

```
.claude-plugin/marketplace.json      unchanged names
agents/<id>.md                       shared: Claude Code subagent + ZibbyOS agent
agents/_categories.json
skills/<id>/SKILL.md                 shared: Claude Code skill + ZibbyOS skill
skills/_categories.json
zibbyos/workflows/*.workflow.md      ZibbyOS only
zibbyos/{automations,commands,companies,connected-services,departments,hooks,mcp-servers,teams}/
```

`SKILL.md` frontmatter: `name` = the id (kebab, = dir name), `description` (was
`desc`), `title` = display name (was `name`), plus ZibbyOS keys (`glyph`,
`category`, `requires_approval`, `departments`…) which Claude Code ignores.
Agent frontmatter is unchanged except `department` → `departments` (list).

ZibbyOS resolution (`apps/api/src/shared/data-dir.ts`): `recipesDir("agents"|"skills", …)`
→ `<root>/agents|skills/…`; every other kind → `<root>/zibbyos/<kind>/…`.
Root: `ZIBBY_RECIPES_DIR`; isolated roots (`ZIBBY_DATA_DIR`/VITEST) keep recipes
inside their root (same split layout); else `~/AI/ZibbyOS/recipes` (a clone of
`zibby-recipes`) if it exists; else the data root. The iCloud fallback is removed
(the folder is left untouched — older app builds still read it).

## Contract changes (frozen)

| Where | Before | After |
|---|---|---|
| `WorkflowPhaseSchema` | `skill?: SkillId` | `skills?: SkillId[]` (max 8, order = injection order). `skill` removed. |
| Chat send body | `skillId?: SkillId` | `skillIds?: SkillId[]` (max 8, order = order the operator typed them). `skillId` removed. |
| `TaskTarget` agent kind | — | `skills?: SkillId[]` (max 8) — skills attached to an agent run |
| `AgentSchema` | `department?: DepartmentId` | `departments?: DepartmentId[]` |
| Skill file | `skills/<id>.md`, `name`=display, `desc` | `skills/<id>/SKILL.md`, `name`=id, `title`=display, `description` |

API field names on `Skill` stay (`name` = display, `desc`); only the file mapping changes.

One shared resolver turns `SkillId[]` into injected bodies (own + external skills,
unknown id = error, never a silent skip) and is used by the workflow runner, the
agent runner (task target skills) and chat. Chat dispatch stays prompt-governed: the
governor gets every picked skill in order plus the `@` mentions and is told to apply
them in the order the operator wrote — no sequencer.

## Agents (frozen): 52 → 8

| New agent | Tools | Departments | Absorbs (each becomes a skill of the same id) |
|---|---|---|---|
| `builder` | Read, Write, Edit, Bash, Glob, Grep, WebFetch, WebSearch | dev, rel, ops, inc, sec | fullstack-developer, rebase-resolver, test-automator, build-engineer, deployment-engineer, devops-engineer, git-workflow-manager, dependency-manager, devops-incident-responder, error-detective, sre-engineer, documentation-engineer, performance-engineer, architect, roadmap-decomposer |
| `reviewer` | Read, Write, Edit, Bash, Glob, Grep | qa, sec | code-reviewer, architect-reviewer, accessibility-auditor, qa-expert, ui-ux-tester, security-auditor, security-engineer, penetration-tester, compliance-auditor, github-commenter, book-reviewer, kids-book-qa |
| `researcher` (kept) | Read, Write, Glob, Grep, WebFetch, WebSearch | rnd, knw, fin | research-skeptic, market-scout, ux-researcher, product-manager, finance-analyst, knowledge-synthesizer, context-manager, kb-librarian |
| `writer` | Read, Write, Edit, Glob, Grep, WebFetch, WebSearch | com, pub, dist | copywriter, content-quality-editor, seo-specialist, listing-writer, marketing-strategist, sdr, account-executive, book-planner |
| `publisher` (kept) | Read, Write, Glob + every `mcp__playwright-*__*` it and social-operator had | dist | social-operator |
| `designer` | Read, Write, Edit, Glob, Grep, Bash, WebSearch | des, pub | creative-director, illustrator, model-3d-designer |
| `general-purpose` (kept) | all (no `tools` list) | dev, per | personal-assistant |
| `slack` (kept, own `engine`) | unchanged | dev | — |

Mapping rule, used everywhere (workflows, code, runtime-data migration): old agent
`X` → agent `G(X)` from the table + `skills: [X]` prepended to the phase's own skills.
For the four kept ids: `X` → `X`, no extra skill. Gates: a new agent's `gates` is the
union of its sources' `gates` (strictest wins); `requires_approval` true if any source
had it. Each old agent's body becomes `skills/X/SKILL.md`: keep its checklists, rules,
output formats and domain steps; drop the generic "You are a senior …" persona prose.

## Work packages

1. **Engine (ZibbyOS, first, alone):** the contract table, shared skill resolver,
   phase `skills[]`, task-target skills in the agent runner, chat `skillIds[]`,
   `departments[]` in storage + classifier, `SKILL.md` dir format in
   `SkillsStorageService`, recipes layout + root in `data-dir.ts`. Tests.
2. **Recipes (zibby-recipes repo, parallel with 1):** copy from iCloud, restructure,
   convert skills, write the 8 agents, 44 old agents → skills, rewrite every workflow
   phase per the mapping rule, `department` → `departments`.
3. **App (ZibbyOS, after 1):** web (phase skills multi-select, chat composer with
   several `/skill` tags, agent departments), hardcoded agent ids in code → mapping,
   one-shot boot migration of runtime data (queued scheduled tasks, quick actions,
   operator channel target ids), docs.
4. **Cross-repo check:** parse every migrated workflow/agent/skill with the new
   schemas and resolve every agent + skill id.

Out of scope: auto-pull of the recipes clone, vault (mozek) to git, the release.
