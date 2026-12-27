import { Injectable, Logger, Optional } from "@nestjs/common";
import { ModuleRef } from "@nestjs/core";
import { ResolvedProjectService } from "../projects/resolved-project.service";
import { gitlabHostNote } from "./gitlab-host-note";
import { composeTeamKbSection } from "./team-kb-grounding";
import type { DepartmentId, IndexEntry, Note, NoteDomain } from "@zibby/contracts";
import { tokenize } from "../tasks/keyword-scorer";
import { isGoalPlanNoteId } from "../goals/goal-planner";
import { GLOBAL_REVIEW_RULES_ID, reviewRulesIdFor } from "./review-rules-note";
import { departmentShelfId } from "./department-shelf";
import { splitLessons } from "./project-lessons";
import { KbRegistryService } from "./kb-registry.service";
import { VaultService, domainOf, escapeRegExp, isMocId } from "./vault.service";
import { dataEnvelope } from "../shared/text/compose-prompt";

/**
 * Fixed id of the operator's mission note. It is one project's note, not everyone's: only a
 * run of the project that owns it is grounded on it ({@link ownsNorthStar}).
 */
export const NORTH_STAR_ID = "NORTH-STAR";

/**
 * Fixed id of the machine-generated self-knowledge note (Fáze 1 — agents,
 * workflows, gate rules, channels). It describes ZIBBY itself, so it follows the North
 * Star: grounded right after it, for the owning project only. `recall_memory` still finds it.
 */
export const SELF_KNOWLEDGE_ID = "self-knowledge";

/** Opens every block: what a run needs to know about ZIBBY, whatever it works on. */
export const GLOBAL_BRIEF = [
  "You run inside ZIBBY, a self-hosted agent system that works for one operator, in software projects and in personal matters.",
  "It prepares work and leaves the irreversible step to the operator. What needs an approval is decided by ZIBBY's gates, not by this text.",
  "Its memory is mozek, a markdown vault. Below is an excerpt chosen for this run. `recall_memory` finds more and `list_entities` lists ZIBBY's own catalogs, when you have those tools.",
].join("\n");

/** Whether `projectId` owns the North Star: its `project:`, else its `projects/<folder>/`. Pure. */
export function ownsNorthStar(
  northStar: Pick<Note, "path" | "frontmatter">,
  projectId: string,
  projectTitle: string | undefined,
): boolean {
  const owner = northStar.frontmatter.project;
  if (typeof owner === "string" && owner) return owner === projectId;
  const [root, folder, file] = northStar.path.split(/[\\/]/);
  return root === "projects" && !!file && (folder === projectId || folder === projectTitle);
}

/** Per-note body budget (chars). Conservative — the block rides argv. */
const NOTE_BUDGET = 2000;
/** Per-block budget (chars) across all grounded notes. */
const BLOCK_BUDGET = 8000;
/** How many term-matched MOCs to include beyond the North Star + project note. */
const MOC_LIMIT = 2;
/** How many 1-hop wikilink-expanded notes to include beyond the matched MOCs (F4b). */
const EXPANSION_LIMIT = 2;
/** Body budget (chars) of one model-written note inside its envelope. */
const DATA_NOTE_BUDGET = 1_500;
/** Distilled notes mix every run of a day; only the project note's newest links are read. */
const DISTILLED_PREFIX = "distilled-";
const DISTILLED_DAYS = 3;
const SECTION_LIMIT = 2;
/** Characters of the project's newest lessons that ground a run. */
const LESSONS_BUDGET = 1_000;

/** Inputs for composing a run's grounding block. */
export interface GroundingInput {
  task: string;
  projectId?: string;
  matchedTerms?: string[];
  /** The owning department (F4a) — when present, its knowledge shelf is grounded
   * right after the self-knowledge note, ahead of term-matched MOCs. Missing
   * owner or missing shelf note is silently skipped (fail-open). */
  department?: DepartmentId;
  /**
   * The run's life-domain (F8) — absent means work (the default). A
   * `"personal"` run additionally grounds the Personal shelf and is the only
   * kind of run that may ground a `domain: personal` note (see
   * {@link visibleInDomain}).
   */
  domain?: NoteDomain;
}

/**
 * Multi-project isolation (M7): the candidate notes a run in `projectId` may ground
 * on — every global note (no owner) plus only its own project's notes. A run in
 * project A can therefore never term-match into project B's vault notes, and an
 * unattributed run (no projectId) sees only global notes. Pure — exported for tests.
 */
export function visibleToProject(
  entries: IndexEntry[],
  projectId: string | undefined,
): IndexEntry[] {
  return entries.filter((e) => !e.project || e.project === projectId);
}

/**
 * Domain isolation (F8): a work run (domain absent) never sees a personal
 * note; a personal run sees personal + global notes (project notes are
 * already excluded upstream because a personal run carries no projectId).
 * Personal life and project work never cross-ground — the same wall projects
 * have between each other. Pure — exported for tests.
 */
export function visibleInDomain(
  entries: IndexEntry[],
  domain: NoteDomain | undefined,
): IndexEntry[] {
  if (domain === "personal") return entries;
  return entries.filter((e) => e.domain !== "personal");
}

/**
 * Goal plan notes are model output shaped by untrusted facts (PR and channel text), so
 * they never ground any run: not term-matched, not reached by 1-hop expansion (Law 4).
 * The planner reads its own note back as a fenced data section instead. Pure — exported for tests.
 */
export function withoutGoalPlans(entries: IndexEntry[]): IndexEntry[] {
  return entries.filter((e) => !isGoalPlanNoteId(e.id));
}

/** True when `text` names `projectId` as a whole word (`-` and `_` are part of a word). */
export function mentionsProject(text: string, projectId: string): boolean {
  const word = "[\\p{L}\\p{N}_-]";
  return new RegExp(`(?<!${word})${escapeRegExp(projectId)}(?!${word})`, "iu").test(text);
}

/**
 * Fail closed: a page reaches a project's run only when its frontmatter says it belongs
 * to that project. A title or body mention does not count (an id like `web` admits
 * anything), so an unmarked page never grounds. Pure — exported for tests.
 */
export function namesProject(entry: IndexEntry, projectId: string | undefined): boolean {
  return !!projectId && entry.project === projectId;
}

/**
 * Score one index entry against `wanted` terms: 1 point per term found (as a
 * whole token) in the entry's id/title, PLUS 2 points per term found in its
 * curated `tags`/`aliases` — curated frontmatter outweighs an incidental title
 * word (F4b: "scored above raw substring"). Pure, exported for tests.
 */
export function scoreEntry(entry: IndexEntry, wanted: ReadonlySet<string>): number {
  const titleTokens = new Set([...tokenize(entry.id), ...tokenize(entry.title)]);
  const curatedTokens = new Set([
    ...(entry.tags ?? []).flatMap((t) => [...tokenize(t)]),
    ...(entry.aliases ?? []).flatMap((t) => [...tokenize(t)]),
  ]);
  let score = 0;
  for (const term of wanted) {
    if (titleTokens.has(term)) score += 1;
    if (curatedTokens.has(term)) score += 2;
  }
  return score;
}

/**
 * Score index entries by term overlap ({@link scoreEntry}), then return the top
 * `MOC_LIMIT`. Pure + deterministic (ties broken by id) so it is unit-testable
 * without a vault. Entries with no overlap are dropped — grounding stays
 * relevant, not exhaustive.
 */
export function selectIndexes(terms: string[], entries: IndexEntry[]): IndexEntry[] {
  const wanted = new Set(terms.map((t) => t.toLowerCase()));
  if (wanted.size === 0) return [];
  return entries
    .map((entry) => ({ entry, score: scoreEntry(entry, wanted) }))
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score || a.entry.id.localeCompare(b.entry.id))
    .slice(0, MOC_LIMIT)
    .map((s) => s.entry);
}

/**
 * The at most two `## ` sections that share most words with the task and name `projectId`
 * in their heading line (fail closed: distilled notes mix projects and carry no owner,
 * and a mention in the body proves nothing). Text before the first heading is dropped; ties keep the given order.
 * Pure — exported for tests.
 */
export function relevantSections(bodies: string[], terms: string[], projectId: string): string {
  const all = [...new Set(terms.map((t) => t.toLowerCase()))];
  const long = all.filter((t) => t.length >= 5);
  const used = long.length > 0 ? long : all;
  if (used.length === 0) return "";
  const need = Math.min(2, used.length);
  return bodies
    .flatMap((body) => body.split(/^## /m).slice(1))
    .filter((section) => mentionsProject(section.split("\n", 1)[0] ?? "", projectId))
    .map((section) => {
      const words = new Set(tokenize(section));
      return { section, score: used.filter((t) => words.has(t)).length };
    })
    .filter((s) => s.score >= need)
    .sort((a, b) => b.score - a.score)
    .slice(0, SECTION_LIMIT)
    .map((s) => `## ${s.section.trim()}`)
    .join("\n\n");
}

/**
 * 1-hop wikilink expansion (F4b, index-first — no vectors): from the notes
 * already grounded (`mocs` — the shelf + term-matched MOCs actually loaded),
 * union every note they link to, keep only ids present in `visible` (M7 project
 * isolation already applied there — a global shelf's links pass through) and not
 * already in `alreadySeen`, score the survivors the same way `selectIndexes`
 * does, and return the top `EXPANSION_LIMIT` ids (deterministic, ties broken by
 * id). Pure — exported for tests.
 */
export function selectLinkedNotes(
  terms: string[],
  mocs: Note[],
  visible: IndexEntry[],
  alreadySeen: ReadonlySet<string>,
): string[] {
  const wanted = new Set(terms.map((t) => t.toLowerCase()));
  if (wanted.size === 0) return [];
  const visibleById = new Map(visible.map((e) => [e.id, e]));
  const linked = new Set(mocs.flatMap((m) => m.links));
  return [...linked]
    .filter((id) => !alreadySeen.has(id) && visibleById.has(id) && !id.startsWith(DISTILLED_PREFIX))
    .map((id) => {
      const entry = visibleById.get(id);
      // Non-null: filtered above by `visibleById.has(id)`.
      return { id, score: scoreEntry(entry as IndexEntry, wanted) };
    })
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
    .slice(0, EXPANSION_LIMIT)
    .map((s) => s.id);
}

/** Truncate `text` to `max` chars, appending a marker line when it was cut. */
function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max).trimEnd()}\n…(truncated)`;
}

/**
 * Composes the `## Grounding (mozek)` block prepended to a run's system prompt
 * (Phase 4): the global brief, the learned rules, the project note, the North Star (its
 * own project only) and the top term-matched MOCs — each as `### <title>` + a budgeted
 * body excerpt. Fail-open by design: a missing note is skipped (an empty vault yields the
 * brief alone) and any unexpected error yields `""`, so memory never blocks a run.
 */
@Injectable()
export class GroundingService {
  private readonly logger = new Logger(GroundingService.name);

  /**
   * `ModuleRef` (not a ResolvedProjectService injection) avoids the
   * projects <-> memory module cycle: the service is looked up lazily, globally.
   */
  constructor(
    private readonly vault: VaultService,
    @Optional() private readonly moduleRef?: ModuleRef,
    @Optional() private readonly kbRegistry?: KbRegistryService,
  ) {}

  async compose(input: GroundingInput): Promise<string> {
    try {
      const terms = input.matchedTerms?.length ? input.matchedTerms : tokenize(input.task);
      const sections: Array<{ title: string; body: string; raw?: boolean }> = [];
      const seen = new Set<string>();

      /** `from` is the already filtered file; without it the note is looked up by id. */
      const add = async (id: string, from?: Note): Promise<Note | null> => {
        if (seen.has(id)) return null;
        // Missing note (e.g. no NORTH-STAR note) — skip, never throw.
        const note = from ?? (await this.vault.note(id).catch(() => null));
        if (!note) return null;
        // F8: a personal MOC or shelf is never grounded for a work run, on any path.
        if (isMocId(id) && input.domain !== "personal" && domainOf(note.frontmatter)) return null;
        seen.add(id);
        sections.push({ title: note.title, body: note.body ?? "" });
        return note;
      };

      /** Push a section that must not be cut (an envelope): only when the whole block still fits. */
      const pushWhole = (s: { title: string; body: string }): boolean => {
        const next = { ...s, raw: true };
        if (this.renderUntruncated([...sections, next]).length > BLOCK_BUDGET) return false;
        sections.push(next);
        return true;
      };
      /** A model-written note: enveloped, its title too. */
      const addData = (note: Note): void => {
        if (seen.has(note.id) || !note.body?.trim()) return;
        const body = dataEnvelope({
          label: "topic page",
          text: `Title: ${note.title.replace(/\s+/g, " ")}\n\n${note.body}`,
          maxChars: DATA_NOTE_BUDGET,
        });
        if (pushWhole({ title: "Topic page", body })) seen.add(note.id);
      };

      sections.push({ title: "ZIBBY", body: GLOBAL_BRIEF });
      // Learned review rules are grounded UNCONDITIONALLY, not term-matched: a rule
      // exists precisely because the operator already had to say it twice, so it
      // must reach the run whether or not the task text happens to mention it. F8:
      // a personal run stays out of work memory.
      if (input.domain !== "personal") await add(GLOBAL_REVIEW_RULES_ID);
      // Grouped with the global rules note, ahead of the project note, the department
      // shelf and the term-matched/1-hop-expanded MOCs. Operator-approved learned rules are
      // high-value and bounded (`MAX_RENDERED_RULES`); MOC matches and wikilink
      // expansion are speculative context. `render`'s whole-block truncation drops
      // the tail, so when the char budget binds, the speculative material — added
      // later in this function — is what should be cut, never a learned rule.
      // No F8 domain guard here (unlike the global note above): this mirrors
      // `add(input.projectId)`'s own established scoping below, which has never
      // been domain-gated either — a project's learned rules follow the same rule
      // as the project note itself. A deliberate choice, not an oversight.
      if (input.projectId) await add(reviewRulesIdFor(input.projectId));
      // Before the shelf and the MOCs: its links are followed, and it outranks them.
      const own = input.projectId
        ? await this.vault.projectNote(input.projectId).catch(() => null)
        : null;
      const usable = own && (input.domain === "personal" || !domainOf(own.frontmatter));
      // The lessons are model output: lifted out of the note and grounded enveloped.
      const { rest, entries: lessons } = splitLessons(own?.body ?? "");
      const projectNote = usable ? await add(own.id, { ...own, body: rest }) : null;
      if (projectNote && lessons.length > 0) {
        const newest: string[] = [];
        for (const line of [...lessons].reverse()) {
          if ([...newest, line].join("\n").length > LESSONS_BUDGET) break;
          newest.push(line);
        }
        pushWhole({
          title: "Decisions and lessons",
          body: dataEnvelope({ label: "earlier runs of this project", text: newest.join("\n") }),
        });
      }
      if (input.projectId && input.domain !== "personal") {
        const star = await this.vault.note(NORTH_STAR_ID).catch(() => null);
        if (star && ownsNorthStar(star, input.projectId, own?.title)) {
          await add(NORTH_STAR_ID, star);
          await add(SELF_KNOWLEDGE_ID);
        }
      }
      const mocs: Note[] = [];
      const shelf = input.department ? await add(departmentShelfId(input.department)) : null;
      if (shelf) mocs.push(shelf);
      // F8 — a personal run also grounds the Personal shelf (fail-open: a missing
      // shelf note is skipped by `add`'s own catch, same as any other note).
      if (input.domain === "personal") {
        const personalShelf = await add(departmentShelfId("per"));
        if (personalShelf) mocs.push(personalShelf);
      }
      const entries = await this.vault.groundingEntries().catch(() => ({
        direct: [] as IndexEntry[],
        all: [] as IndexEntry[],
        read: (): Note | undefined => undefined,
      }));
      // M7 isolation: restrict the candidate set to this run's project before
      // term-matching, so a run can never ground on another project's notes.
      // F8: then domain isolation — a work run never sees a personal note.
      // Anything but a MOC must also name the run's project (fail closed).
      const visible = (list: IndexEntry[]): IndexEntry[] =>
        withoutGoalPlans(visibleInDomain(visibleToProject(list, input.projectId), input.domain));
      const candidates = (list: IndexEntry[]): IndexEntry[] =>
        list.filter((e) => isMocId(e.id) || namesProject(e, input.projectId));
      const direct = candidates(visible(entries.direct)).filter(
        (e) => !e.id.startsWith(DISTILLED_PREFIX),
      );
      const reachable = visible(entries.all);
      for (const entry of selectIndexes(terms, direct)) {
        const note = entries.read(entry.id);
        if (!note) continue;
        if (!isMocId(entry.id)) {
          addData(note);
          continue;
        }
        const moc = await add(entry.id, note);
        if (moc) mocs.push(moc);
      }
      // F4b: 1-hop wikilink expansion over the notes just grounded and the project
      // note (index-first — no vectors, reuses the same scan cache).
      const linkedFrom = projectNote ? [...mocs, projectNote] : mocs;
      // A MOC the project note links to is owner-checked like any page.
      const linkable = reachable.filter(
        (e) =>
          namesProject(e, input.projectId) || (isMocId(e.id) && !projectNote?.links.includes(e.id)),
      );
      for (const id of selectLinkedNotes(terms, linkedFrom, linkable, seen)) {
        const note = entries.read(id);
        if (!note) continue;
        if (isMocId(id)) await add(id, note);
        else addData(note);
      }
      // Distilled notes are reached from the run's own project note and nowhere else.
      if (input.projectId && projectNote) {
        const days = [...new Set(projectNote.links)]
          .filter((id) => id.startsWith(DISTILLED_PREFIX) && reachable.some((e) => e.id === id))
          .sort()
          .reverse()
          .slice(0, DISTILLED_DAYS);
        const bodies: string[] = [];
        for (const id of days) {
          const note = entries.read(id);
          if (note?.body) bodies.push(note.body);
        }
        const text = relevantSections(bodies, terms, input.projectId);
        if (text) {
          pushWhole({
            title: "Earlier notes on this project",
            body: dataEnvelope({ label: "distilled memory", text, maxChars: DATA_NOTE_BUDGET }),
          });
        }
      }
      const kbList = await this.kbListSection(input.domain);
      if (kbList) pushWhole(kbList);
      // Last, and only when it fits whole: a tail-truncated KB section would cut its
      // untrusted-data envelope open (Law 4). North-star etc. keep priority.
      const kb = await this.teamKbSection(input);
      if (kb) pushWhole(kb);

      // Outside the block budget: a tail cut must never drop the host note.
      const hostNote = await this.gitHostNote(input);
      const grounded = this.render(sections);
      return hostNote ? `${grounded}\n\n${hostNote}` : grounded;
    } catch (error) {
      this.logger.warn(`grounding compose failed, continuing without it: ${String(error)}`);
      return "";
    }
  }

  /**
   * The "this project is on GitLab, use glab" note — recipes (outside the repo) say `gh`.
   * Both engines get it: grounding rides the system prompt of either. `null` (so the prompt
   * stays byte-identical) for no project, a personal run, GitHub, or no remote; fail-open.
   */
  private async gitHostNote(input: GroundingInput): Promise<string | null> {
    if (!input.projectId || input.domain === "personal" || !this.moduleRef) return null;
    try {
      const resolved = this.moduleRef.get(ResolvedProjectService, { strict: false });
      const link = await resolved.gitlabLinkFor(input.projectId);
      return link ? gitlabHostNote(link) : null;
    } catch {
      return null;
    }
  }

  /** `### Mozek → knowledge bases`: registry KBs in the run's domain (personal sees only personal). */
  private async kbListSection(
    domain: NoteDomain | undefined,
  ): Promise<{ title: string; body: string } | null> {
    if (!this.kbRegistry) return null;
    const want = domain === "personal" ? "personal" : "work";
    const kbs = (await this.kbRegistry.list()).filter((k) => k.domain === want);
    if (kbs.length === 0) return null;
    return {
      title: "Mozek → knowledge bases",
      body: kbs.map((k) => `- ${k.name} (${k.id}) — ${k.description} · root: ${k.root}`).join("\n"),
    };
  }

  /** Team KB section for a work run on a team-linked project; fail-open `null`. */
  private async teamKbSection(
    input: GroundingInput,
  ): Promise<{ title: string; body: string } | null> {
    if (!input.projectId || input.domain === "personal" || !this.moduleRef) return null;
    try {
      const resolved = this.moduleRef.get(ResolvedProjectService, { strict: false });
      const source = await resolved.knowledgeBaseFor(input.projectId);
      return source ? await composeTeamKbSection(source) : null;
    } catch {
      return null;
    }
  }

  private renderUntruncated(
    sections: Array<{ title: string; body: string; raw?: boolean }>,
  ): string {
    const parts = ["## Grounding (mozek)", ""];
    for (const s of sections) {
      parts.push(
        `### ${s.title}`,
        s.raw ? s.body.trim() : truncate(s.body.trim(), NOTE_BUDGET),
        "",
      );
    }
    return parts.join("\n").trimEnd();
  }

  private render(sections: Array<{ title: string; body: string; raw?: boolean }>): string {
    return truncate(this.renderUntruncated(sections), BLOCK_BUDGET);
  }
}
