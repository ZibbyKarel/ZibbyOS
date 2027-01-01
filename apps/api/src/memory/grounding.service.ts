import { Injectable, Logger, Optional } from "@nestjs/common";
import { ModuleRef } from "@nestjs/core";
import { ResolvedProjectService } from "../projects/resolved-project.service";
import { gitlabHostNote } from "./gitlab-host-note";
import { composeTeamKbSection } from "./team-kb-grounding";
import type { DepartmentId, IndexEntry, Note, NoteDomain } from "@zibby/contracts";
import { tokenize } from "../tasks/keyword-scorer";
import { PERSONAL_DEPARTMENT, departmentShelfId } from "./department-shelf";
import { splitLessons } from "./project-lessons";
import {
  DISTILLED_PREFIX,
  GLOBAL_RULES_FILE,
  NORTH_STAR_ID,
  SELF_KNOWLEDGE_FILES,
  hasTrustedId,
  isDistilled,
  isFile,
  isMoc,
  isTopic,
  isUnmarkedMoc,
  kbsForRun,
  notesForRun,
  projectRulesFile,
  scanVault,
} from "./run-wall";
import { VaultService, aliasesOf } from "./vault.service";
import { dataEnvelope } from "../shared/text/compose-prompt";

/** Opens every block: what a run needs to know about ZIBBY, whatever it works on. */
export const GLOBAL_BRIEF = [
  "You run inside ZIBBY, a self-hosted agent system that works for one operator, in software projects and in personal matters.",
  "It prepares work and leaves the irreversible step to the operator. What needs an approval is decided by ZIBBY's gates, not by this text.",
  "Its memory is mozek, a markdown vault. Below is an excerpt chosen for this run. `recall_memory` finds more and `list_entities` lists ZIBBY's own catalogs, when you have those tools.",
].join("\n");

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
   * kind of run that may ground a `domain: personal` note (`run-wall.ts`).
   */
  domain?: NoteDomain;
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
 * The at most two `## ` sections that share most words with the task. Which sections a run
 * may read is settled before this (`run-wall.ts`). Text before the first heading is dropped;
 * ties keep the given order. Pure — exported for tests.
 */
export function relevantSections(bodies: string[], terms: string[]): string {
  const all = [...new Set(terms.map((t) => t.toLowerCase()))];
  const long = all.filter((t) => t.length >= 5);
  const used = long.length > 0 ? long : all;
  if (used.length === 0) return "";
  const need = Math.min(2, used.length);
  return bodies
    .flatMap((body) => body.split(/^## /m).slice(1))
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
 * union every note they link to, keep only ids present in `visible` (what the run
 * may read, see `run-wall.ts`) and not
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
 * own project only) and the top term-matched MOCs. Every note comes from `notesForRun`, the
 * one wall. The operator's fixed notes stand bare under a fixed `### ` heading; everything
 * else, and every title, is enveloped as data. Fail-open by design: a missing note is skipped (an empty vault yields the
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
  ) {}

  async compose(input: GroundingInput): Promise<string> {
    try {
      const terms = input.matchedTerms?.length ? input.matchedTerms : tokenize(input.task);
      const sections: Array<{ title: string; body: string; raw?: boolean }> = [];
      const seen = new Set<string>();
      // The only way to a note's text in this method. (The knowledge base list below goes
      // through `kbsForRun`, the wall's other reader.)
      const scan = scanVault(this.vault);
      const notes = await notesForRun(
        this.vault,
        { projectId: input.projectId, domain: input.domain, unmarkedMocs: true },
        scan,
      ).catch((): Note[] => []);
      const byId = (id: string): Note | undefined => notes.find((n) => n.id === id);
      /** A note that stands bare for its id: never one from a folder where ids prove nothing. */
      const fixedById = (id: string): Note | undefined =>
        notes.find((n) => n.id === id && hasTrustedId(n));
      const byFile = (file: string): Note | undefined => notes.find((n) => isFile(n, file));

      /** A fixed note of the operator's (or one he approved): bare, under a heading of ours. */
      const addBare = (title: string, note: Note | undefined, body = note?.body ?? ""): void => {
        if (!note || seen.has(note.id)) return;
        seen.add(note.id);
        sections.push({ title, body });
      };
      /** Push a section that must not be cut (an envelope): only when the whole block still fits. */
      const pushWhole = (s: { title: string; body: string }): boolean => {
        const next = { ...s, raw: true };
        if (this.renderUntruncated([...sections, next]).length > BLOCK_BUDGET) return false;
        sections.push(next);
        return true;
      };
      /** Any other note: enveloped, its title too. Null when it was not added. */
      const addData = (title: string, note: Note | undefined): Note | null => {
        if (!note || seen.has(note.id) || !note.body?.trim()) return null;
        const body = dataEnvelope({
          label: title.toLowerCase(),
          text: `Title: ${note.title.replace(/\s+/g, " ")}\n\n${note.body}`,
          maxChars: DATA_NOTE_BUDGET,
        });
        if (!pushWhole({ title, body })) return null;
        seen.add(note.id);
        return note;
      };

      sections.push({ title: "ZIBBY", body: GLOBAL_BRIEF });
      // Learned review rules are grounded UNCONDITIONALLY, not term-matched: a rule
      // exists precisely because the operator already had to say it twice, so it
      // must reach the run whether or not the task text happens to mention it. They come
      // first because `render` drops the tail: when the char budget binds, the speculative
      // material added later is what should be cut, never a learned rule. F8: a personal
      // run stays out of work memory.
      if (input.domain !== "personal") addBare("Review rules", byFile(GLOBAL_RULES_FILE));
      if (input.projectId) {
        addBare("Review rules of this project", byFile(projectRulesFile(input.projectId)));
      }
      // Before the shelf and the MOCs: its links are followed, and it outranks them.
      const projectNote = input.projectId ? fixedById(input.projectId) : undefined;
      if (projectNote) {
        // The lessons are model output: lifted out of the note and grounded enveloped.
        const { rest, entries: lessons } = splitLessons(projectNote.body ?? "");
        addBare("Project note", projectNote, rest);
        const newest: string[] = [];
        for (const line of [...lessons].reverse()) {
          if ([...newest, line].join("\n").length > LESSONS_BUDGET) break;
          newest.push(line);
        }
        if (newest.length > 0) {
          pushWhole({
            title: "Decisions and lessons",
            body: dataEnvelope({ label: "earlier runs of this project", text: newest.join("\n") }),
          });
        }
      }
      if (input.projectId) {
        addBare("North Star", fixedById(NORTH_STAR_ID));
        addBare("Self-Knowledge", SELF_KNOWLEDGE_FILES.map(byFile).find(Boolean));
      }
      const mocs: Note[] = [];
      const shelves = [input.department, input.domain === "personal" ? PERSONAL_DEPARTMENT : null];
      for (const id of shelves) {
        const shelf = id ? addData("Department shelf", byId(departmentShelfId(id))) : null;
        if (shelf) mocs.push(shelf);
      }
      const entry = (n: Note): IndexEntry => ({
        id: n.id,
        title: n.title,
        tier: n.tier,
        tags: n.tags,
        aliases: aliasesOf(n.frontmatter),
      });
      const addMatch = (note: Note | undefined): Note | null =>
        note ? addData(isMoc(note) ? "Index" : "Topic page", note) : null;
      const direct = notes.filter((n) => isMoc(n) || isTopic(n)).filter((n) => !seen.has(n.id));
      for (const { id } of selectIndexes(terms, direct.map(entry))) {
        const note = byId(id);
        if (addMatch(note) && note && isMoc(note)) mocs.push(note);
      }
      // F4b: 1-hop wikilink expansion over the notes just grounded and the project
      // note (index-first — no vectors). Imports and digests under raw/ stay out.
      // A link in the project note reaches an index only when that is marked `domain: work`.
      const linkable = notes
        .filter((n) => n.tier !== "daily" && !/^_?raw[\\/]/.test(n.path))
        .filter((n) => !isUnmarkedMoc(n) || mocs.some((m) => m.links.includes(n.id)));
      const linkedFrom = projectNote ? [...mocs, projectNote] : mocs;
      for (const id of selectLinkedNotes(terms, linkedFrom, linkable.map(entry), seen)) {
        addMatch(byId(id));
      }
      // Distilled notes are reached from the run's own project note and nowhere else.
      if (projectNote) {
        const bodies = notes
          .filter((n) => isDistilled(n) && projectNote.links.includes(n.id))
          .sort((a, b) => b.id.localeCompare(a.id))
          .slice(0, DISTILLED_DAYS)
          .map((n) => n.body ?? "");
        const text = relevantSections(bodies, terms);
        if (text) {
          pushWhole({
            title: "Earlier notes on this project",
            body: dataEnvelope({ label: "distilled memory", text, maxChars: DATA_NOTE_BUDGET }),
          });
        }
      }
      const kbList = await this.kbListSection(input, scan);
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

  /** `### Mozek → knowledge bases`: the registry entries this run may see, enveloped. */
  private async kbListSection(
    input: GroundingInput,
    scan: Promise<Note[]>,
  ): Promise<{ title: string; body: string } | null> {
    const kbs = await kbsForRun(
      this.vault,
      { projectId: input.projectId, domain: input.domain },
      scan,
    );
    if (kbs.length === 0) return null;
    const text = kbs
      .map((k) => `- ${k.name} (${k.id}) — ${k.description} · root: ${k.root}`)
      .join("\n");
    return {
      title: "Mozek → knowledge bases",
      body: dataEnvelope({ label: "knowledge bases", text }),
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
