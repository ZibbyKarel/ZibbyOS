# Memory wall follow-ups (G4) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close six gaps that the G4 memory wall (`apps/api/src/memory/run-wall.ts`) lists under "Not covered" in `docs/api/memory.md`. After this: distilled sections carry an explicit project mark, the ingest cannot merge a personal source into a project's page, the KB list follows the wall, runs store their `projectId`, symlinks leading out of the vault are not read, and a lesson line in prose is never grounded bare.

**Architecture:** Every change is a small, restrictive edit to an existing memory module: `run-wall.ts` (the one rule), `claude-cli-distiller.ts` + `memory-distiller.service.ts` (which write distilled notes), `vault-ingest.service.ts`, `vault.service.ts` (the scan), `project-lessons.ts`, and the two run schemas in `libs/contracts` (contract-first) with the runners and readers that use them. No new modules, no endpoints, no UI.

**Tech Stack:** NestJS, TypeScript strict, Zod / ts-rest contracts in `libs/contracts`, vitest (`--project api` / `--project contracts`), pnpm.

**Spec:** docs/superpowers/specs/2027-01-01-todo-20.md

## Verified state (2027-01-01, main @ 08a86e177)

Each sub-item was checked against current code. None of them is done yet:

| Sub-item (Czech spec)                                  | Current code                                                                                                                                                                                                                                                           |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| distiller má značit sekce projektem                    | `MemoryDistillerService.renderSections` writes `## ${title}`. `Learning` has no `project`. `mayReachRun` admits a section only when `mentionsProject(heading, projectId)` is true, and the heading is the model's free title.                                          |
| ingest umí sloučit osobní poznámku do stránky projektu | `VaultIngestService.writePage` merges any cited raw into any existing `wiki/topics/` page. It never looks at `domain:` or `project:`.                                                                                                                                  |
| výpis KB jde mimo zeď                                  | `GroundingService.kbListSection` calls `KbRegistryService.list()`, which reads the note by id (`vault.note("knowledge-bases")`), so a same-id file anywhere would do. It renders names and descriptions bare.                                                          |
| uložit projectId na běh                                | `AgentRun` stores only the free label `project`. `WorkflowRun` stores `projectPath` (+ `unresolvedProject`). The recorder, the distiller and `projectIdForRun` re-resolve by name or path every time (`resolveProjectRef`, `resolveProjectByPath`, `byRef`, `byPath`). |
| symlinkované .md                                       | `VaultService.walk` adds every `*.md` dirent, symlinks included, and `fs.readFile` follows them out of the vault.                                                                                                                                                      |
| řádek poučení v próze se groundí holý                  | `splitLessons`'s `LIFTED` regex matches only at line start. An entry that sits mid-line or in a table row stays in `rest`, and `rest` is grounded bare.                                                                                                                |

## Global Constraints

- pnpm only. Contract-first: schema changes go in `libs/contracts` first.
- No `any`. `strict` + `noUncheckedIndexedAccess`.
- Every change is restrictive. No note may reach a run that did not reach it before, except the project-marked distilled section in Task 2, which is the point of that task.
- Inbound and model text stays data (Law 4). Anything model-written that reaches grounding is enveloped with `dataEnvelope`.
- Fail-open as before: grounding returns `""` on error, the distiller and the ingest never throw.
- Per-file validation after each edit: `pnpm exec prettier --write <file>` and `pnpm exec eslint --fix <file>`, then the related test file only: `pnpm exec vitest run <path> --project api` (or `--project contracts`). No repo-wide checks until the final task.
- Doc updates go in `docs/api/memory.md`, in the task that owns the behaviour. Each task removes its own line from the "Not covered" list under "What a run may read" and corrects the matching text elsewhere.

## Rulings

- Ruling: the project mark on a distilled section is an HTML comment on the first non-empty line under the heading, `<!-- zibby:project=<id> -->`. When the mark is present, it alone decides (`id === run.projectId`). When it is absent, the legacy heading match stays — why: this is exact and cannot be triggered by a title that happens to name another project, and existing digests keep working — cost if wrong: an old unmarked digest still goes by its heading, which is today's behaviour.
- Ruling: the model proposes `project` per learning. Code keeps it only when it equals one of the batch's resolved candidate `projectId`s, and drops it otherwise — why: the model sees untrusted excerpts and must not invent an owner — cost if wrong: a learning loses its mark and falls back to the heading rule.
- Ruling: the distiller defangs `<!--` in a learning's title and body (to `‹!--`) and flattens line breaks in the title — why: model text could otherwise forge a mark or a `## ` section — cost if wrong: a literal `<!--` in a learning renders as `‹!--`.
- Ruling: ingest fit rule. A source fits an existing page owned by project P when it is not personal and has no owner or owner P. It fits a `domain: personal` page when it has no owner. It fits an unowned work page always, because such a page reaches no run. A new page with any personal source gets `domain: personal` — why: this is the smallest rule that stops a personal note from entering a page a project owns — cost if wrong: an ingest page proposed with only unfit sources is skipped, and its raws are still stamped `ingested` (raws stay on disk).
- Ruling: the KB list moves into `run-wall.ts` as `kbsForRun(vault, scope)`. It reads the registry by file (`wiki/meta/knowledge-bases.md`) from the same scan, and grounding envelopes the list. An entry with no explicit `domain:` still counts as work, matching unmarked MOCs — why: "through the wall" means same module, same scan, same file pinning. Changing the default would silently drop hand-edited KBs from work runs — cost if wrong: a hand-edited personal KB without `domain:` still shows to work runs, the same as today's documented behaviour.
- Ruling: a stored `projectId` on a run wins over any re-resolution, even when the project was later deleted or renamed. Legacy runs without it fall back to today's resolution — why: the point is that a re-registered name or path can no longer move a run — cost if wrong: lessons of a deleted project's run are written to that project's note id.
- Ruling: a symlinked `.md` is read only when its real path is inside the vault's real path. Symlinked directories stay skipped, as they are now — why: Obsidian users do link notes inside a vault, and the vault root itself may be a symlink — cost if wrong: an operator's outside-linked note disappears from ZIBBY's view.
- Ruling: any body line that contains the entry pattern `\d{4}-\d{2}-\d{2} · \S+ · ` anywhere is lifted whole into the enveloped lessons — why: the recorder's entry signature (date · runId · text with middle dots) is distinctive, so lifting a whole prose or table line costs little — cost if wrong: an operator line that uses that exact pattern is grounded enveloped, not bare.

## Review Focus

1. The vault root is itself a symlink (e.g. `~/Documents/AI/Vault` → iCloud). Notes inside it must still be read, so compare against `realpath(vaultDir)` and not `vaultDir` (test in Task 6).
2. A distilled section whose body (not its mark line) contains a forged `<!-- zibby:project=acme -->` must not reach project acme. Only the first non-empty line counts, and the distiller defangs `<!--` (tests in Tasks 1 and 2).
3. A digest appended to the same day (`DuplicateNoteError` / `SimilarNoteError` path) must carry marks too. `renderSections` is the single place that renders them (test in Task 2).
4. An old run sidecar without `projectId` must still parse and resolve as before (schema optional; test in Task 5).
5. A table row `| 2026-12-01 · run-1 · text |` in a project note is not grounded bare (test in Task 7).

---

### Task 1: The wall reads a section's project mark

**Files:**

- Modify: `apps/api/src/memory/run-wall.ts` (`mayReachRun`, `notesForRun`, new exports)
- Test: `apps/api/src/memory/run-wall.test.ts`
- Docs: `docs/api/memory.md` (table row "section of a `distilled-*` note")

**Interfaces:**

- Produces: `export const SECTION_PROJECT_MARK = (projectId: string): string => \`<!-- zibby:project=${projectId} -->\``, and `export function sectionProject(section: string): string | undefined`. `section`is the text after`## `, so its first line is the heading. The function returns the id from the first non-empty line after the heading when that line is exactly a mark, else `undefined`.
- Changes: the third parameter of `mayReachRun` becomes `section?: string`, the whole section text. Its heading is `section.split("\n", 1)[0]`. For a distilled note the rule becomes: `mark = sectionProject(section)`. If `mark !== undefined`, return `mark === run.projectId`. Otherwise use the legacy `mentionsProject(heading, run.projectId)`.
- `notesForRun` passes the whole section and strips the mark line from the returned body.

- [ ] **Step 1: Write failing tests** in `run-wall.test.ts`, next to the existing "admits a distilled section only when its heading names the project…" test:
  - `it("admits a marked section to its project only, whatever the heading says")`: a section `"Lesson about beta\n\n<!-- zibby:project=acme -->\n\nbody"`. Assert `mayReachRun(distilled, { projectId: "acme" }, s) === true` and `mayReachRun(distilled, { projectId: "beta" }, s) === false`.
  - `it("ignores a mark that is not the first line under the heading")`: `"acme notes\n\nintro\n<!-- zibby:project=beta -->"` → false for `beta`, true for `acme` (legacy heading).
  - `it("strips the mark line from a section it returns")`: through `notesForRun` with a vault holding `raw/runs/distilled-2026-12-30.md` with one marked section for acme → the returned body contains `## ` and the body text, and `not.toContain("zibby:project")`.
  - `sectionProject` unit cases: `"h\n<!-- zibby:project=a-b -->\nx"` → `"a-b"`; `"h\n\n  <!-- zibby:project=a -->"` → `"a"` (trimmed); `"h\nx\n<!-- zibby:project=a -->"` → `undefined`; `"h"` → `undefined`.
- [ ] **Step 2: Run** `pnpm exec vitest run apps/api/src/memory/run-wall.test.ts --project api`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement** as in Interfaces. Mark regex: `/^<!-- zibby:project=(\S+) -->$/`, applied to the trimmed line.
- [ ] **Step 4: Run the same command.** Expected: all PASS, including the old heading tests.
- [ ] **Step 5: Docs.** Change the table row to "when its project mark (or, with no mark, its heading) names the project id". Add a sentence under the table describing the mark.
- [ ] **Step 6: Commit** `feat(api): let a distilled section's project mark decide which run reads it`

### Task 2: The distiller marks each section with its project

**Files:**

- Modify: `apps/api/src/memory/claude-cli-distiller.ts` (`Learning`, `LearningSchema`, `DISTILLER_SYSTEM_PROMPT`)
- Modify: `apps/api/src/memory/memory-distiller.service.ts` (`fileDigest`, `render`, `renderSections`)
- Test: `apps/api/src/memory/memory-distiller.service.test.ts`, `apps/api/src/memory/claude-cli-distiller.test.ts`

**Interfaces:**

- Consumes: `SECTION_PROJECT_MARK` from Task 1.
- Produces: `Learning.project?: string`. In `LearningSchema`: `project: z.string().min(1).optional().catch(undefined)`. The JSON shape line in the prompt gains `"project":string|null`. Add this prompt line: "Set `project` to the run's project id when a learning comes only from runs of that one project; otherwise omit it."
- `renderSections(learnings: Learning[], projectIds: ReadonlySet<string>): string`. For each learning it renders `## ${safeTitle}\n\n${mark}${safeBody}`. `mark` is `SECTION_PROJECT_MARK(l.project) + "\n\n"` only when `l.project` is in `projectIds`. `safeTitle` has its whitespace runs collapsed to one space. Both title and body get `<!--` replaced by `‹!--`. `render` and both append paths pass the same set, which is built from the `candidates` `projectId`s already computed in `fileDigest` (move that computation up).

- [ ] **Step 1: Write failing tests** in `memory-distiller.service.test.ts`, using the existing `learnings` override and a workflow candidate resolved to project `acme` (reuse the fixture the "links the digest from each project MOC" style tests use):
  - `it("marks a learning's section with its project when that project is in the batch")` → the filed `distilled-<day>` body contains `"## T\n\n<!-- zibby:project=acme -->\n\n"`.
  - `it("drops a project the batch did not contain")`: learning `project: "other"` → the body `not.toContain("zibby:project")`.
  - `it("defangs a forged mark and a multi-line title")`: body `"<!-- zibby:project=acme -->\nx"`, no project, title `"a\n## b"` → body contains `‹!-- zibby:project=acme` and the heading line `## a ## b`.
  - `it("marks sections appended the same day")`: run `distill` twice the same day (`DuplicateNoteError` path). The second section carries its mark.
  - In `claude-cli-distiller.test.ts`: `it("DISTILLER_SYSTEM_PROMPT asks for a project per learning")` → the built prompt contains `"project"`.
- [ ] **Step 2: Run** `pnpm exec vitest run apps/api/src/memory/memory-distiller.service.test.ts apps/api/src/memory/claude-cli-distiller.test.ts --project api`. Expected: FAIL.
- [ ] **Step 3: Implement** per Interfaces.
- [ ] **Step 4: Run the same command.** Expected: PASS.
- [ ] **Step 5: Docs.** Describe the mark where `docs/api/memory.md` describes the distiller's digest note.
- [ ] **Step 6: Commit** `feat(api): mark each distilled section with the project it came from`

### Task 3: The ingest cannot merge a personal source into a project's page

**Files:**

- Modify: `apps/api/src/memory/vault-ingest.service.ts` (`writePage`, new export)
- Test: `apps/api/src/memory/vault-ingest.service.test.ts`
- Docs: `docs/api/memory.md` (drop "The nightly ingest can merge personal raw notes…"; describe the rule where the ingest is documented)

**Interfaces:**

- Produces: `export function sourceFits(source: Pick<Note, "frontmatter">, page: Pick<Note, "frontmatter"> | undefined): boolean`, which implements the fit rule in Rulings using `ownerProjectOf` and `domainOf` from `vault.service.ts`. `writePage` ignores a cited source that does not fit (it adds no Sources line for it). When no fitting source is left, it returns false. A new page gets `frontmatter.domain = "personal"` when any of its fitting cited sources is personal.

- [ ] **Step 1: Write failing tests**. The fixtures write an existing topic page `wiki/topics/deploy.md` with frontmatter `project: acme`, and a raw report `raw/reports/diary-2026-11-02.md` with `domain: personal`:
  - `it("does not merge a personal source into a page a project owns")`: the model returns `page({ sources: [{ note: "diary-2026-11-02" }] })`. After `run()` the page body is unchanged (`not.toContain("[[diary-2026-11-02]]")`).
  - `it("merges the fitting sources and drops the rest")`: sources are the slack note plus the diary → the page contains `[[slack-2026-11-01]]` and not the diary.
  - `it("does not merge another project's source into an owned page")`: a raw with `project: beta` → not merged.
  - `it("marks a new page personal when a personal source made it")`: new id `journal` → `(await vault.note("journal")).frontmatter.domain === "personal"`.
  - `sourceFits` table test: (personal, owned page) false; (owner acme, page acme) true; (owner beta, page acme) false; (owner acme, personal page) false; (personal, personal page) true; (personal, unowned page) true; (anything, undefined) true.
- [ ] **Step 2: Run** `pnpm exec vitest run apps/api/src/memory/vault-ingest.service.test.ts --project api`. Expected: FAIL.
- [ ] **Step 3: Implement** per Interfaces.
- [ ] **Step 4: Run the same command.** Expected: PASS, the old tests included.
- [ ] **Step 5: Commit** `fix(api): keep personal and other projects' notes out of an owned topic page`

### Task 4: The KB list goes through the wall

**Files:**

- Modify: `apps/api/src/memory/run-wall.ts` (new export)
- Modify: `apps/api/src/memory/grounding.service.ts` (`kbListSection`, constructor)
- Test: `apps/api/src/memory/run-wall.test.ts`, `apps/api/src/memory/grounding.service.test.ts` (rewrite the `"GroundingService — Mozek → knowledge bases"` describe)
- Docs: `docs/api/memory.md` ("Outside this rule" bullet: drop the KB list; drop the "The knowledge base list reads … bare" line; the grounding step list says the list is enveloped)

**Interfaces:**

- Produces: `export const KB_REGISTRY_FILE = "wiki/meta/knowledge-bases.md"` and `export async function kbsForRun(vault: VaultService, scope: RunScope): Promise<KnowledgeBaseEntry[]>`. It takes the one note at `KB_REGISTRY_FILE` (`isFile`) from `vault.allNotes({ backlinks: false })`. It parses `KnowledgeBaseRegistrySchema` from that note's frontmatter; an invalid or missing registry gives `[]`. It keeps `domain === "personal"` entries for `scope.domain === "personal"` with no `projectId`, else `domain === "work"` entries. Keep the `KB_REGISTRY_ID` import consistent: `KB_REGISTRY_ID` stays in `kb-registry.service.ts`.
- `GroundingService` drops its third constructor parameter (`kbRegistry`). `kbListSection(scope)` calls `kbsForRun(this.vault, {projectId, domain})` and returns `{ title: "Mozek → knowledge bases", body: dataEnvelope({ label: "knowledge bases", text: <the same "- name (id) — description · root: root" lines> }) }`. It is still added with `pushWhole`. Update every `new GroundingService(vault, x, registry)` call site in tests. Nest DI is unaffected because the parameter was `@Optional()`; check that `memory.module.ts` needs no change.

- [ ] **Step 1: Write failing tests**:
  - `run-wall.test.ts` `it("reads the KB registry by its file, not its id")`: a valid registry at `wiki/topics/knowledge-bases.md` only → `kbsForRun(...)` returns `[]`. The same frontmatter at `wiki/meta/knowledge-bases.md` → one entry.
  - `it("gives a personal run personal KBs and a project run work KBs")`: entries `devrel` (work) and `diary` (personal); `{ domain: "personal" }` → `["diary"]`; `{ projectId: "p", domain: "personal" }` → `["devrel"]`; `{}` → `["devrel"]`.
  - grounding: rewrite the two existing tests to write the registry note into the temp vault (frontmatter `kbs: [...]`, file `wiki/meta/knowledge-bases.md`) and assert `### Mozek → knowledge bases` plus `KB devrel (devrel)`, and now also `toContain("<<<zibby-data-")` in that section.
- [ ] **Step 2: Run** `pnpm exec vitest run apps/api/src/memory/run-wall.test.ts apps/api/src/memory/grounding.service.test.ts --project api`. Expected: FAIL.
- [ ] **Step 3: Implement** per Interfaces.
- [ ] **Step 4: Run the same command.** Expected: PASS.
- [ ] **Step 5: Commit** `fix(api): read the knowledge base list through the run wall, enveloped`

### Task 5: Store the resolved projectId on a run

**Files:**

- Modify: `libs/contracts/src/agents/agent-run.schema.ts` (`AgentRunSchema`), `libs/contracts/src/workflows/workflow-run.schema.ts` (`WorkflowRunSchema`, next to `projectPath`)
- Modify: `apps/api/src/agents/agent-run.record.ts` (`agentStrategy.assemble`), `apps/api/src/agents/agent-runner.service.ts` (`extra` in `start`: `projectId: resolved?.id`)
- Modify: `apps/api/src/workflows/workflow-runner.service.ts` (the `run: WorkflowRun` literal near line 625: `...(project ? { projectId: project.id } : {})`, plus `projectForRun`: prefer `run.projectId` via `this.projects.get` before the path match)
- Modify: `apps/api/src/memory/run-recorder.service.ts` (`recordAgent`, `projectOfWorkflow`, `projectIdForRun`), `apps/api/src/memory/memory-distiller.service.ts` (`gather`)
- Test: `apps/api/src/memory/run-recorder.service.test.ts`, `apps/api/src/memory/memory-distiller.service.test.ts`, `apps/api/src/agents/agent-runner.service.test.ts`, `apps/api/src/workflows/workflow-runner.service.test.ts`
- Docs: `docs/api/memory.md` (drop "A re-registered project name or path can resolve a run to a different project."; the recorder section and the recall paragraph say the stored id comes first)

**Interfaces:**

- Produces: `projectId: z.string().min(1).optional()` on both schemas, with a JSDoc comment saying it is the registry id resolved at start, that it wins over `project`/`projectPath` for memory, and that it is absent on older runs.
- Precedence everywhere in memory: `run.projectId ?? <today's resolution>`. In the recorder: `recordAgent` uses `run.projectId ?? resolveProjectRef(run.project)`. `projectOfWorkflow` uses `run.projectId ?? task id ?? path`. In the distiller, `gather` does the same for agent and workflow runs (loops are untouched).
- `projectForRun` in the workflow runner: when `run.projectId` is set and `projects.get` succeeds, return that project. Otherwise keep today's path logic (unchanged synthetic `unregistered`).

- [ ] **Step 1: Write failing tests**:
  - recorder: `it("records an agent run under its stored projectId even after the name moved to another project")`: run `{ project: "Shop", projectId: "acme" }`, projects registry where name "Shop" → `beta`. The daily line contains `[[acme]]` and `appendLessons` is called with `"acme"`.
  - recorder: `it("projectIdForRun prefers a workflow run's stored projectId over its path")`: `projectPath` matches `beta`, `projectId: "acme"` → `"acme"`.
  - recorder: `it("falls back to today's resolution for a run without projectId")`: the existing fixtures with no `projectId` give unchanged results (an existing test may already cover this; if so, reference it).
  - distiller: `it("uses a run's stored projectId for its digest")` → the candidate digest `project === "acme"` (assert through `onDistill`).
  - agent runner: the started run's record has `projectId` equal to the resolved project's id, and has none when the label did not resolve.
  - workflow runner: `startRun` with a resolvable project persists `projectId`. A sidecar without `projectId` parses (`WorkflowRunSchema.parse` of an older fixture).
- [ ] **Step 2: Run** `pnpm exec vitest run apps/api/src/memory/run-recorder.service.test.ts apps/api/src/memory/memory-distiller.service.test.ts apps/api/src/agents/agent-runner.service.test.ts apps/api/src/workflows/workflow-runner.service.test.ts --project api`. Expected: FAIL on the new cases.
- [ ] **Step 3: Implement** the contracts first, then the runners, then the readers.
- [ ] **Step 4: Run the same command, plus** `pnpm exec vitest run libs/contracts --project contracts`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(contracts,api): store the resolved projectId on agent and workflow runs`

### Task 6: A symlink out of the vault is not read

**Files:**

- Modify: `apps/api/src/memory/vault.service.ts` (`walk`, plus a memoised vault real path)
- Test: `apps/api/src/memory/vault.service.test.ts`
- Docs: `docs/api/memory.md` (drop "A symlinked `.md` file is read even when it points outside the vault."; add one line where the vault scan is described)

**Interfaces:**

- `walk(dir)` handles `entry.isSymbolicLink() && entry.name.endsWith(".md")` as follows. It resolves `fs.realpath(full)` and keeps the path only when it is a file (`fs.stat`) and the real path starts with `${await this.realDir()}${path.sep}`. A broken link is skipped. Symlinked directories stay skipped. Add `private realDir(): Promise<string>` (memoised `fs.realpath(this.dir)`; reset in `invalidate()`).

- [ ] **Step 1: Write failing tests**:
  - `it("skips a symlinked .md that points outside the vault")`: an outside temp file `secret.md` and a link `wiki/topics/secret.md` → `allNotes()` has no id `secret`.
  - `it("reads a symlinked .md that points inside the vault")`: link `wiki/topics/alias.md` → `wiki/meta/real.md` → `allNotes()` contains id `alias`.
  - `it("still reads notes when the vault root itself is a symlink")`: `new VaultService(<symlink to temp dir>)` plus one plain note and one in-vault link → both ids are present.
  - `it("skips a broken symlink")`.
- [ ] **Step 2: Run** `pnpm exec vitest run apps/api/src/memory/vault.service.test.ts --project api`. Expected: the first test FAILs (the others may already pass).
- [ ] **Step 3: Implement** per Interfaces.
- [ ] **Step 4: Run the same command.** Expected: PASS.
- [ ] **Step 5: Commit** `fix(api): do not read vault symlinks that lead out of the vault`

### Task 7: A lesson line in prose or a table is grounded enveloped

**Files:**

- Modify: `apps/api/src/memory/project-lessons.ts` (`LIFTED`, `splitLessons` doc comment)
- Test: `apps/api/src/memory/project-lessons.test.ts`, `apps/api/src/memory/grounding.service.test.ts`
- Docs: `docs/api/memory.md` (drop "A lesson line the operator merges into prose or a table grounds bare."; the "Decisions and lessons" section says any line carrying an entry is lifted whole)

**Interfaces:**

- `LIFTED` becomes `/\d{4}-\d{2}-\d{2} · \S+ · /` (anywhere in the line). `splitLessons` keeps its signature. The entries list keeps the trimmed whole line.

- [ ] **Step 1: Write failing tests** in `describe("splitLessons")`:
  - `it("lifts an entry the operator merged into a prose line")`: body `"Intro.\nAs we found, 2026-12-01 · run-1 · use pnpm.\nOutro.\n"` → `rest === "Intro.\nOutro.\n"`, `entries === ["As we found, 2026-12-01 · run-1 · use pnpm."]`.
  - `it("lifts a table row holding an entry")`: `"| when | what |\n| --- | --- |\n| 2026-12-01 · run-1 · x | y |\n"` → rest keeps the two header lines, and the row is in entries.
  - The existing "lifts the heading and entries, leaving operator prose and links" test must still pass.
  - grounding: `it("grounds a lesson merged into a table row enveloped, not bare")`: a project note body with that table row → the output's `### Project note` section does not contain `run-1 · x`, and the `### Decisions and lessons` section does.
- [ ] **Step 2: Run** `pnpm exec vitest run apps/api/src/memory/project-lessons.test.ts apps/api/src/memory/grounding.service.test.ts --project api`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the same command.** Expected: PASS.
- [ ] **Step 5: Commit** `fix(api): lift a lesson line out of prose or a table before grounding`

### Task 8: Hand-off checks

- [ ] **Step 1:** `pnpm exec vitest run apps/api/src/memory --project api`. Expected: PASS.
- [ ] **Step 2:** `pnpm check:types` and `pnpm check:lint`. Expected: no errors (this is the hand-off tier).
- [ ] **Step 3:** Re-read the "Not covered" list in `docs/api/memory.md`. What remains: "Unmarked MOCs and shelves are treated as work…" and "Recall does not know a personal run's domain…". Both are out of scope here.
- [ ] **Step 4:** `graphify update .`, then commit any doc leftovers: `docs(api): memory wall follow-ups`.

## Out of scope

- **Operator action, not code:** "Operátor: označit indexy ve vaultu domain: work / personal". Marking the MOCs in the operator's vault (e.g. `spending-index` as `domain: personal`) is a manual edit of the user's vault. No task edits the vault. Until it is done, an unmarked personal MOC keeps reaching runs as it did before (the `unmarkedMocs` rule stays as it is).
- Recall does not know a personal run's domain (listed in the docs' "Not covered", but not part of this item).
- Filtering the KB list by the project's team or company (`teamId` / `companyId`).
- Reading symlinked directories inside the vault.
- Backfilling `projectId` into existing run sidecars.
