import * as path from "node:path";
import {
  type KnowledgeBaseEntry,
  KnowledgeBaseRegistrySchema,
  type Note,
  type NoteDomain,
} from "@zibby/contracts";
import { isGoalPlanNoteId } from "../goals/goal-planner";
import { GLOBAL_REVIEW_RULES_ID, reviewRulesIdFor } from "./review-rules-note";
import {
  type VaultService,
  domainOf,
  escapeRegExp,
  isMocId,
  isReviewPack,
  ownerProjectOf,
} from "./vault.service";

/**
 * The wall around a run: which vault notes one run may read. Grounding and run-facing recall
 * get their notes from {@link notesForRun} and from nowhere else, so a new path through the
 * vault cannot skip the check, and a body always comes from the file that was checked.
 */

/** The operator's mission note. One project's note: only that project's runs read it. */
export const NORTH_STAR_ID = "NORTH-STAR";
export const DISTILLED_PREFIX = "distilled-";

/** What decides a run's reach. A run with a project is project work, whatever its domain. */
export interface RunScope {
  projectId?: string;
  /** Absent means work. */
  domain?: NoteDomain;
  /**
   * Take an index or shelf with no `domain:` for shared work. Only for the paths that did so
   * before this wall: term-matched indexes, the department shelf, links between those, and
   * recall without a project. Every other path needs the mark.
   */
  unmarkedMocs?: boolean;
}

/** {@link RunScope} plus what the vault itself says about the project. */
interface RunFacts extends RunScope {
  /** Title of the project's own note: a `projects/<folder>/` may carry it. */
  projectTitle?: string;
  ownsNorthStar?: boolean;
}

type Checked = Pick<Note, "id" | "path" | "frontmatter">;

const posix = (p: string): string => p.split(path.sep).join("/");

/** The two rules files, exactly where `ReviewRulesVaultService` writes them. */
export const GLOBAL_RULES_FILE = `${GLOBAL_REVIEW_RULES_ID}.md`;
export const projectRulesFile = (projectId: string): string =>
  `projects/${reviewRulesIdFor(projectId)}.md`;
/**
 * The machine-written note about ZIBBY itself, where `SelfKnowledgeService` creates it (and
 * where it was before the wiki layout). It follows the North Star.
 */
export const SELF_KNOWLEDGE_FILES = ["wiki/meta/self-knowledge.md", "knowledge/self-knowledge.md"];
/** The registry of connected knowledge bases, where `KbRegistryService` writes it. */
export const KB_REGISTRY_FILE = "wiki/meta/knowledge-bases.md";

/** True when a note sits exactly at the vault-relative `file` (POSIX). */
export function isFile(note: Pick<Note, "path">, file: string): boolean {
  return posix(note.path) === file;
}

/**
 * False in `wiki/topics/`, where a model names the pages, and in `raw/`, where captures and
 * imports bring their own names: an id proves nothing there.
 */
export function hasTrustedId(note: Pick<Note, "path">): boolean {
  return !/^(wiki\/topics|raw|_raw)\//.test(posix(note.path));
}

/** An index note, judged by its file and not by its id alone. */
export function isMoc(note: Pick<Note, "id" | "path">): boolean {
  return isMocId(note.id) && hasTrustedId(note);
}

/** A page under `wiki/topics/`. */
export function isTopic(note: Pick<Note, "path">): boolean {
  return posix(note.path).startsWith("wiki/topics/");
}

/** A nightly digest, in the folder only the distiller writes. */
export function isDistilled(note: Pick<Note, "id" | "path">): boolean {
  return note.id.startsWith(DISTILLED_PREFIX) && /^(raw\/runs|knowledge)\//.test(posix(note.path));
}

/** Explicitly `domain: work`. {@link domainOf} reads a missing mark the same way. */
function markedWork(frontmatter: Record<string, unknown>): boolean {
  const { domain } = frontmatter;
  return typeof domain === "string" && domain.trim().toLowerCase() === "work";
}

/** An index or shelf that says neither whose it is nor `domain: work`; see `unmarkedMocs`. */
export function isUnmarkedMoc(note: Checked): boolean {
  return isMoc(note) && !ownerProjectOf(note.frontmatter) && !markedWork(note.frontmatter);
}

/** Whether `projectId` owns the North Star: its `project:`, else its `projects/<folder>/`. */
export function ownsNorthStar(
  northStar: Pick<Note, "path" | "frontmatter">,
  projectId: string,
  projectTitle: string | undefined,
): boolean {
  const owner = northStar.frontmatter.project;
  if (typeof owner === "string" && owner) return owner === projectId;
  const [root, folder, file] = posix(northStar.path).split("/");
  return root === "projects" && !!file && (folder === projectId || folder === projectTitle);
}

/** True when `text` names `projectId` as a whole word (`-` and `_` are part of a word). */
export function mentionsProject(text: string, projectId: string): boolean {
  const word = "[\\p{L}\\p{N}_-]";
  return new RegExp(`(?<!${word})${escapeRegExp(projectId)}(?!${word})`, "iu").test(text);
}

/** The line a distiller puts under a section heading to say which project the section is about. */
export const SECTION_PROJECT_MARK = (projectId: string): string =>
  `<!-- zibby:project=${projectId} -->`;
const MARK_LINE = /^<!-- zibby:project=(\S+) -->$/;

/** Index of the mark line in `lines` (heading first): the first non-empty line after it. */
function markLineIndex(lines: string[]): number {
  const i = lines.findIndex((line, n) => n > 0 && line.trim() !== "");
  return i > 0 && MARK_LINE.test((lines[i] ?? "").trim()) ? i : -1;
}

/**
 * The project a section of a distilled note is marked with. `section` is the text after
 * `## `, so its first line is the heading; only the first non-empty line below it counts,
 * and only when it is exactly a mark. Pure.
 */
export function sectionProject(section: string): string | undefined {
  const lines = section.split("\n");
  const i = markLineIndex(lines);
  return i < 0 ? undefined : MARK_LINE.exec((lines[i] ?? "").trim())?.[1];
}

/** `section` without its mark line (the model never needs to see it). */
function withoutMark(section: string): string {
  const lines = section.split("\n");
  const i = markLineIndex(lines);
  return i < 0 ? section : lines.filter((_, n) => n !== i).join("\n");
}

/**
 * THE rule. Deny by default: a note reaches a run only through a line below that says why.
 * `section` is the text of one `## ` section of a distilled note (heading first): such a note
 * mixes projects and has no owner, so each section is judged on its own. Its project mark
 * decides; with no mark, the heading must name the project. Pure.
 */
export function mayReachRun(note: Checked, run: RunFacts, section?: string): boolean {
  const { frontmatter } = note;
  // Rule packs have their own route (the `reviewPacks` phase); a goal plan is model output
  // shaped by untrusted facts (Law 4).
  if (isReviewPack(frontmatter) || isGoalPlanNoteId(note.id)) return false;
  // An owner nobody can read is not "no owner".
  const { project } = frontmatter;
  if (project !== undefined && project !== null && typeof project !== "string") return false;
  const owner = ownerProjectOf(frontmatter);
  const personal = domainOf(frontmatter) === "personal";
  // Asked only once the note is known to be neither owned nor personal.
  const sharedMoc = isMoc(note) && (run.unmarkedMocs === true || markedWork(frontmatter));

  if (run.projectId) {
    if (personal || (owner && owner !== run.projectId)) return false;
    if (isDistilled(note)) {
      if (section === undefined) return false;
      const mark = sectionProject(section);
      if (mark !== undefined) return mark === run.projectId;
      return mentionsProject(section.split("\n", 1)[0] ?? "", run.projectId);
    }
    if (owner) return true;
    if (note.id === NORTH_STAR_ID) return ownsNorthStar(note, run.projectId, run.projectTitle);
    if (SELF_KNOWLEDGE_FILES.some((f) => isFile(note, f))) return run.ownsNorthStar === true;
    return isFile(note, GLOBAL_RULES_FILE) || sharedMoc;
  }
  if (owner) return false;
  // Nothing personal is hidden from a personal run, but it still gets index notes only.
  if (run.domain === "personal") return isMoc(note);
  if (personal) return false;
  return isFile(note, GLOBAL_RULES_FILE) || sharedMoc;
}

/** A note known by its place or its owner, so another file with the same id cannot replace it. */
function isPinned(note: Checked, run: RunFacts): boolean {
  return (
    (hasTrustedId(note) && (note.id === NORTH_STAR_ID || note.id === run.projectId)) ||
    SELF_KNOWLEDGE_FILES.some((f) => isFile(note, f)) ||
    isFile(note, GLOBAL_RULES_FILE) ||
    (!!run.projectId && isFile(note, projectRulesFile(run.projectId)))
  );
}

/** The one scan the wall reads from; pass it on to read the vault once for both readers. */
export const scanVault = (vault: VaultService): Promise<Note[]> =>
  vault.allNotes({ backlinks: false });

/**
 * Every note `run` may read, bodies included, from one scan. A distilled note comes back with
 * only the sections the run may read. An id held by more than one file is left out (a link to
 * it could mean either), except the pinned notes. `projects/` comes first, so it wins an id.
 */
export async function notesForRun(
  vault: VaultService,
  scope: RunScope,
  scan: Promise<Note[]> = scanVault(vault),
): Promise<Note[]> {
  const all = [...(await scan)];
  const inProjects = (n: Note): number => (posix(n.path).startsWith("projects/") ? 0 : 1);
  all.sort((a, b) => inProjects(a) - inProjects(b));
  const run: RunFacts = { ...scope };
  if (run.projectId) {
    const fixed = all.filter(hasTrustedId);
    run.projectTitle = fixed.find((n) => n.id === run.projectId && mayReachRun(n, run))?.title;
    run.ownsNorthStar = fixed.some((n) => n.id === NORTH_STAR_ID && mayReachRun(n, run));
  }
  const files = new Map<string, number>();
  for (const n of all) files.set(n.id, (files.get(n.id) ?? 0) + 1);

  return all.flatMap((note) => {
    if (files.get(note.id) !== 1 && !isPinned(note, run)) return [];
    if (!isDistilled(note)) return mayReachRun(note, run) ? [note] : [];
    const sections = (note.body ?? "")
      .split(/^## /m)
      .slice(1)
      .filter((s) => mayReachRun(note, run, s));
    return sections.length > 0
      ? [{ ...note, body: sections.map((s) => `## ${withoutMark(s)}`).join("") }]
      : [];
  });
}

/**
 * The knowledge bases a run is told about: the personal ones for a personal run without a
 * project, else the work ones. Read from the registry's own file, never by its id, so another
 * file cannot stand in for it. A missing or invalid registry lists nothing.
 */
export async function kbsForRun(
  vault: VaultService,
  scope: RunScope,
  scan: Promise<Note[]> = scanVault(vault),
): Promise<KnowledgeBaseEntry[]> {
  const note = (await scan).find((n) => isFile(n, KB_REGISTRY_FILE));
  const parsed = KnowledgeBaseRegistrySchema.safeParse(note?.frontmatter);
  if (!parsed.success) return [];
  const domain = !scope.projectId && scope.domain === "personal" ? "personal" : "work";
  return parsed.data.kbs.filter((k) => k.domain === domain);
}
