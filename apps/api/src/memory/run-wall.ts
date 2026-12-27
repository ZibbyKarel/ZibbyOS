import * as path from "node:path";
import type { Note, NoteDomain } from "@zibby/contracts";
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

/**
 * THE rule. Deny by default: a note reaches a run only through a line below that says why.
 * `heading` is the `## ` line of one section of a distilled note: such a note mixes projects
 * and has no owner, so each section is judged on its own. Pure.
 */
export function mayReachRun(note: Checked, run: RunFacts, heading?: string): boolean {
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
    if (isDistilled(note)) return heading !== undefined && mentionsProject(heading, run.projectId);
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

/**
 * Every note `run` may read, bodies included, from one scan. A distilled note comes back with
 * only the sections the run may read. An id held by more than one file is left out (a link to
 * it could mean either), except the pinned notes. `projects/` comes first, so it wins an id.
 */
export async function notesForRun(vault: VaultService, scope: RunScope): Promise<Note[]> {
  const all = await vault.allNotes({ backlinks: false });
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
      .filter((s) => mayReachRun(note, run, s.split("\n", 1)[0] ?? ""));
    return sections.length > 0 ? [{ ...note, body: sections.map((s) => `## ${s}`).join("") }] : [];
  });
}
