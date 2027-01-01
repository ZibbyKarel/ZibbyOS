import { promises as fs } from "node:fs";
import * as path from "node:path";
import { Inject, Injectable, Logger, type OnModuleInit } from "@nestjs/common";
import {
  type CreateNoteInput,
  type DepartmentId,
  DepartmentIdSchema,
  type IndexEntry,
  type MemoryGraph,
  type MemoryTier,
  type Note,
  type NoteDomain,
  type NoteType,
  NoteTypeSchema,
  type SearchHit,
  type UpdateNoteInput,
} from "@zibby/contracts";
import matter from "gray-matter";
import {
  replaceIfUnchanged,
  resolveSafeFile,
  writeFileAtomic,
} from "../shared/file-storage/file-utils";
import { withPathLock } from "../shared/file-storage/file-lock";
import { DAILY_DIR, INBOX_DIR, isInboxPath, placementFor, tierOfPath } from "./vault-layout";
import { spliceLessons } from "./project-lessons";

/** DI token carrying the absolute path of the Obsidian vault directory. */
export const VAULT_DIR = "VAULT_DIR";

/** Raised when a note id does not resolve to a file in the vault. */
export class NoteNotFoundError extends Error {
  constructor(public readonly id: string) {
    super(`Note "${id}" not found`);
    this.name = "NoteNotFoundError";
  }
}

/** Raised when a write-path id fails the basename/containment guard (→ 422). */
export class InvalidNoteIdError extends Error {
  constructor(public readonly id: string) {
    super(`Invalid note id "${id}"`);
    this.name = "InvalidNoteIdError";
  }
}

/** Raised when creating a note whose id already exists in any tier (→ 409). */
export class DuplicateNoteError extends Error {
  constructor(public readonly id: string) {
    super(`Note "${id}" already exists`);
    this.name = "DuplicateNoteError";
  }
}

/**
 * Raised by an opt-in (`dedupe: true`) `createNote` call when `findSimilar` finds
 * an existing same-tier note scoring at/above {@link SIMILARITY_THRESHOLD}
 * (→ 409-style; the caller should merge into `existingId` instead of writing).
 */
export class SimilarNoteError extends Error {
  constructor(public readonly existingId: string) {
    super(`A similar note already exists: "${existingId}"`);
    this.name = "SimilarNoteError";
  }
}

const WIKILINK = /\[\[([^\]]+)\]\]/g;
/** Legacy vault-root folder of unsorted ("halda") notes; still read until the layout migration runs. */
const LEGACY_RAW_DIR = "_raw";

/**
 * Dedupe heuristic threshold (Fáze 3) — a candidate scoring at/above this against
 * an existing same-tier note is a near-duplicate. Pure heuristic (title exact
 * match + tag/body Jaccard overlap), no ML/embeddings — index-first memory stays
 * index-first (Zjištění 5).
 */
export const SIMILARITY_THRESHOLD = 0.75;

/** Jaccard similarity of two sets: |intersection| / |union|, 0 when both are empty. */
function jaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  let intersection = 0;
  for (const x of a) if (b.has(x)) intersection++;
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

/** Lowercase, whitespace-tokenize free text into a set (body-overlap heuristic). */
function tokenize(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/\s+/)
      .map((t) => t.trim())
      .filter(Boolean),
  );
}

/** A frontmatter `tags` value, filtered down to actual strings (tolerant of foreign data). */
function tagsOf(frontmatter: Record<string, unknown>): string[] {
  const raw = frontmatter.tags;
  return Array.isArray(raw) ? raw.filter((t): t is string => typeof t === "string") : [];
}

/**
 * A frontmatter `aliases` value, filtered down to actual strings (F4b retrieval
 * keywords — same tolerance posture as {@link tagsOf}).
 */
export function aliasesOf(frontmatter: Record<string, unknown>): string[] {
  const raw = frontmatter.aliases;
  return Array.isArray(raw) ? raw.filter((t): t is string => typeof t === "string") : [];
}

/**
 * Parse the optional typed `type`/`tags`/`raw`/`department` frontmatter fields back
 * into top-level `Note` fields (Fáze 3 / Fáze 107 / F4b). Tolerant of malformed/
 * foreign frontmatter — an invalid `type`, non-string-array `tags`, non-boolean
 * `raw`, or invalid `department` is simply omitted rather than surfaced.
 */
function typedFieldsOf(frontmatter: Record<string, unknown>): {
  type?: NoteType;
  tags?: string[];
  raw?: boolean;
  department?: DepartmentId;
  domain?: NoteDomain;
} {
  const out: {
    type?: NoteType;
    tags?: string[];
    raw?: boolean;
    department?: DepartmentId;
    domain?: NoteDomain;
  } = {};
  const parsedType = NoteTypeSchema.safeParse(frontmatter.type);
  if (parsedType.success) out.type = parsedType.data;
  if (Array.isArray(frontmatter.tags)) out.tags = tagsOf(frontmatter);
  if (typeof frontmatter.raw === "boolean") out.raw = frontmatter.raw;
  const department = ownerDepartmentOf(frontmatter);
  if (department !== undefined) out.department = department;
  const domain = domainOf(frontmatter);
  if (domain !== undefined) out.domain = domain;
  return out;
}

/**
 * The project a note belongs to (M7 multi-project isolation), or undefined if it is
 * global. A note is project-owned when its frontmatter carries an explicit
 * `project: <id>` tag, or when it is a `type: project` profile note (whose `id`
 * frontmatter is the project it describes). Pure — exported for unit testing.
 */
export function ownerProjectOf(frontmatter: Record<string, unknown>): string | undefined {
  const explicit = frontmatter.project;
  if (typeof explicit === "string" && explicit.length > 0) return explicit;
  if (
    frontmatter.type === "project" &&
    typeof frontmatter.id === "string" &&
    frontmatter.id.length > 0
  ) {
    return frontmatter.id;
  }
  return undefined;
}

/**
 * A hand-curated review rule pack (`type: review-pack`). Packs are scoped by
 * `company:`/`project:` and reach a run only through the workflow stage that stages
 * the matching ones; a company-only pack carries no `project`, so the index and search
 * leave every pack out — otherwise it would ground or recall into other companies' runs.
 */
export function isReviewPack(frontmatter: Record<string, unknown>): boolean {
  return frontmatter.type === "review-pack";
}

/**
 * The department a note belongs to (F4a shelves), or undefined if it carries no
 * (valid) `department:` frontmatter. Mirrors {@link ownerProjectOf}'s derivation
 * shape — pure, exported for unit testing.
 */
export function ownerDepartmentOf(frontmatter: Record<string, unknown>): DepartmentId | undefined {
  const parsed = DepartmentIdSchema.safeParse(frontmatter.department);
  return parsed.success ? parsed.data : undefined;
}

/**
 * The life-domain a note belongs to (NS2 F8): undefined is work (no `domain:`, or
 * `work`). Any other value is `personal` — fail closed, so a `Personal` or `private`
 * mark never leaks into a work run. Pure — exported for unit testing.
 */
export function domainOf(frontmatter: Record<string, unknown>): NoteDomain | undefined {
  const value = frontmatter.domain;
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "string" && value.trim().toLowerCase() === "work") return undefined;
  return "personal";
}

/**
 * The same shape as `NoteIdSchema` in the contract: a filesystem-safe basename
 * (no separators, no leading dot). Mirrored here so `resolveSafeFile`'s guard
 * matches the contract's accept-set without importing zod into the service.
 */
const NOTE_ID = /^[a-zA-Z0-9][a-zA-Z0-9._ -]{0,119}$/;

/** An index/MOC note — the vault's explicit entry points. */
export function isMocId(id: string): boolean {
  return /(^|[-_ ])(index|moc)$/i.test(id);
}

/** Escape a string for safe interpolation into a `RegExp`. */
export function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Turn an id (`zibby-index`) into a readable title (`Zibby Index`). */
function humanizeId(id: string): string {
  return id
    .replace(/[-_]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * `projects/index.md` (the projects MOC) and `projects/<id>/TODO.md` (per-project
 * backlogs) live in the vault but are not notes: a `TODO` id would collide across
 * projects. Reading a project's note works for both `projects/<id>/<id>.md` and the
 * legacy flat `projects/<id>.md` (ids are basenames, the walk is recursive).
 */
function isProjectsNonNote(rel: string): boolean {
  const parts = rel.split(path.sep);
  return (
    parts[0] === "projects" &&
    (rel === path.join("projects", "index.md") || parts.at(-1) === "TODO.md")
  );
}

/** Note ids whose own writes are never logged (the log itself and the lint report). */
const UNLOGGED_IDS = new Set(["vault-log", "vault-lint"]);
const VAULT_LOG_ID = "vault-log";
/** Regenerated machine notes — logging them would churn the log on every refresh/commit. */
const NOT_LOGGED_IDS = new Set([...UNLOGGED_IDS, "self-knowledge"]);

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** Local `YYYY-MM-DD` for `d`. */
export function localDate(d = new Date()): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

type VaultOp = "create" | "update" | "append" | "index";

interface RawNote {
  id: string;
  path: string;
  tier: MemoryTier;
  title: string;
  frontmatter: Record<string, unknown>;
  links: string[];
  body: string;
}

/**
 * Read access to the Obsidian vault. Index-first retrieval (explicit search, not
 * vector embeddings — more reliable and token-efficient, the Karpathy approach).
 * Reads are free; the only write is the safe `daily/` append. A small cache keyed
 * on the most recent scan keeps repeated graph/search calls cheap on a big vault.
 */
@Injectable()
export class VaultService implements OnModuleInit {
  private readonly dir: string;
  private cache: { at: number; notes: RawNote[] } | null = null;
  private logFile: string | null = null;
  private real: Promise<string> | null = null;
  private static readonly CACHE_MS = 5000;

  constructor(@Inject(VAULT_DIR) dir: string) {
    this.dir = path.resolve(dir);
  }

  /** The vault's absolute root — for a caller that reads a fixed folder (review packs). */
  get root(): string {
    return this.dir;
  }

  async onModuleInit(): Promise<void> {
    await fs.mkdir(this.dir, { recursive: true });
  }

  async index(): Promise<IndexEntry[]> {
    const notes = (await this.scan()).filter((n) => !isReviewPack(n.frontmatter));
    // Prefer explicit index/MOC notes as entry points; fall back to everything.
    const entryPoints = notes.filter((n) => isMocId(n.id));
    return (entryPoints.length > 0 ? entryPoints : notes).map((n) => this.toEntry(n));
  }

  /** The note `projectId` itself owns under its own id (the project vault's folder first). */
  async projectNote(projectId: string): Promise<Note | null> {
    const notes = await this.scan();
    const own = notes.filter(
      (n) => n.id === projectId && ownerProjectOf(n.frontmatter) === projectId,
    );
    const found = own.find((n) => n.path.split(path.sep)[0] === "projects") ?? own[0];
    return found ? this.toNote(found, notes) : null;
  }

  private toEntry(n: RawNote): IndexEntry {
    const project = ownerProjectOf(n.frontmatter);
    const department = ownerDepartmentOf(n.frontmatter);
    const domain = domainOf(n.frontmatter);
    const tags = tagsOf(n.frontmatter);
    const aliases = aliasesOf(n.frontmatter);
    return {
      id: n.id,
      title: n.title,
      tier: n.tier,
      ...(project ? { project } : {}),
      ...(department ? { department } : {}),
      ...(domain ? { domain } : {}),
      ...(tags.length > 0 ? { tags } : {}),
      ...(aliases.length > 0 ? { aliases } : {}),
    };
  }

  async note(id: string): Promise<Note> {
    const notes = await this.scan();
    const found = notes.find((n) => n.id === id);
    if (!found) throw new NoteNotFoundError(id);
    return this.toNote(found, notes);
  }

  private toNote(found: RawNote, notes: RawNote[]): Note {
    const backlinks = notes.filter((n) => n.links.includes(found.id)).map((n) => n.id);
    return {
      id: found.id,
      path: found.path,
      tier: found.tier,
      title: found.title,
      frontmatter: found.frontmatter,
      links: found.links,
      backlinks,
      body: found.body,
      ...typedFieldsOf(found.frontmatter),
    };
  }

  async graph(): Promise<MemoryGraph> {
    const notes = await this.scan();
    const ids = new Set(notes.map((n) => n.id));
    // Nodes carry the note's owning project (Fáze 11 project context) via the same
    // `ownerProjectOf` derivation the index uses — absent for a global note. F4b:
    // also the owning department, same optional posture.
    const nodes = notes.map((n) => {
      const project = ownerProjectOf(n.frontmatter);
      const department = ownerDepartmentOf(n.frontmatter);
      const domain = domainOf(n.frontmatter);
      return {
        id: n.id,
        label: n.title,
        tier: n.tier,
        path: n.path.split(path.sep).join("/"),
        ...(project ? { project } : {}),
        ...(department ? { department } : {}),
        ...(domain ? { domain } : {}),
        ...(typedFieldsOf(n.frontmatter).raw === true || isInboxPath(n.path) ? { raw: true } : {}),
      };
    });
    const edges: MemoryGraph["edges"] = [];
    for (const n of notes) {
      for (const target of n.links) {
        if (ids.has(target)) edges.push({ from: n.id, to: target });
      }
    }
    return { nodes, edges };
  }

  /**
   * Unsorted notes — the nightly triage sweep's candidate pool (Fáze 107). Reads
   * ONLY the inbox folders (`raw/inbox/` + legacy `_raw/`; no full-vault walk). Shaped like {@link note}, but
   * `backlinks` is always empty (the sweep doesn't use it and computing it would
   * need the full scan).
   */
  async rawNotes(): Promise<Note[]> {
    const notes = [
      ...(await this.scanDir(path.join(this.dir, INBOX_DIR))),
      ...(await this.scanDir(path.join(this.dir, LEGACY_RAW_DIR))),
    ];
    return notes.map((found) => ({
      id: found.id,
      path: found.path,
      tier: found.tier,
      title: found.title,
      frontmatter: found.frontmatter,
      links: found.links,
      backlinks: [],
      body: found.body,
      ...typedFieldsOf(found.frontmatter),
    }));
  }

  /** Full-text search; `within` limits it to notes already chosen for the caller (a run's). */
  async search(q: string, within?: readonly Note[]): Promise<SearchHit[]> {
    const query = q.trim().toLowerCase();
    if (!query) return [];
    const notes = within ?? (await this.scan());
    const hits: Array<SearchHit & { score: number }> = [];
    for (const n of notes) {
      if (isReviewPack(n.frontmatter)) continue;
      const inTitle = n.title.toLowerCase().includes(query);
      const body = n.body ?? "";
      const idx = body.toLowerCase().indexOf(query);
      if (!inTitle && idx < 0) continue;
      const at = idx < 0 ? 0 : idx;
      const snippet = body
        .slice(Math.max(0, at - 30), at + 90)
        .replace(/\s+/g, " ")
        .trim();
      const project = ownerProjectOf(n.frontmatter);
      const domain = domainOf(n.frontmatter);
      hits.push({
        id: n.id,
        title: n.title,
        tier: n.tier,
        snippet,
        ...(project ? { project } : {}),
        ...(domain ? { domain } : {}),
        score: inTitle ? 2 : 1,
      });
    }
    return hits
      .sort((a, b) => b.score - a.score)
      .map((h) => ({
        id: h.id,
        title: h.title,
        tier: h.tier,
        snippet: h.snippet,
        ...(h.project ? { project: h.project } : {}),
        ...(h.domain ? { domain: h.domain } : {}),
      }));
  }

  /**
   * Safe episodic write: append `text` to today's `raw/daily/<YYYY-MM-DD>.md` (or to a
   * legacy `daily/<date>.md` that already exists, until the layout migration runs).
   */
  async appendDaily(text: string): Promise<Note> {
    const date = new Date().toISOString().slice(0, 10);
    const legacy = path.join(this.dir, "daily", `${date}.md`);
    const legacyExists = await fs.access(legacy).then(
      () => true,
      () => false,
    );
    const file = legacyExists ? legacy : path.join(this.dir, DAILY_DIR, `${date}.md`);
    await fs.mkdir(path.dirname(file), { recursive: true });
    const stamp = new Date().toISOString().slice(11, 16);
    await fs.appendFile(file, `\n- ${stamp} ${text}\n`, "utf8");
    this.cache = null;
    return this.note(date);
  }

  /** Drop the scan cache and the memoised vault-log path (after an out-of-band move). */
  invalidate(): void {
    this.cache = null;
    this.logFile = null;
    this.real = null;
  }

  /**
   * Resolve `{dir, id}` (`dir` vault-relative, "" = root) to an absolute `.md` path,
   * guarded by the `NOTE_ID` regex + containment check. Throws on a bad id so the
   * controller can map it to 422.
   */
  private resolveNoteFile(relDir: string, id: string): string {
    const file = resolveSafeFile(path.join(this.dir, relDir), id, ".md", NOTE_ID);
    if (file === null) throw new InvalidNoteIdError(id);
    return file;
  }

  /** Absolute path of a scanned note's vault-relative `path`, verified to stay inside the vault. */
  private absOf(rel: string): string {
    const abs = path.resolve(this.dir, rel);
    if (!abs.startsWith(this.dir + path.sep)) throw new InvalidNoteIdError(rel);
    return abs;
  }

  /**
   * Create a note in `tier`. Ids are unique across the *whole* vault, so a
   * collision in any tier is a 409 — a per-dir check would shadow notes that
   * `note(id)` could never reach. `dedupe: true` (opt-in, default false — see
   * `CreateNoteSchema`) runs {@link findSimilar} first and throws
   * `SimilarNoteError` instead of writing when a same-tier near-duplicate exists;
   * default behavior is untouched.
   *
   * `tier` is OPTIONAL on the input (Fáze 107 quick-capture): when the caller
   * omits it, this defaults to `"knowledge"` AND unconditionally forces
   * `raw: true` in the persisted frontmatter — the zero-friction "halda" path
   * that the nightly triage sweep ({@link rawNotes}) later resolves. An explicit
   * `tier` behaves exactly as before and respects any explicit `raw` untouched.
   */
  async createNote(input: CreateNoteInput): Promise<Note> {
    const tier: MemoryTier = input.tier ?? "knowledge";
    const raw = input.tier === undefined ? true : input.raw;
    const data: Record<string, unknown> = { ...(input.frontmatter ?? {}) };
    if (input.title !== undefined) data.title = input.title;
    if (input.type !== undefined) data.type = input.type;
    if (input.tags !== undefined) data.tags = input.tags;
    if (raw !== undefined) data.raw = raw;
    if (raw === true && tier !== "knowledge") data.tier = tier;
    data.updated = localDate();
    // Unsorted notes live in `raw/inbox/` until triage; the intended tier rides in frontmatter.
    const file = this.resolveNoteFile(placementFor(tier, input.id, data), input.id);
    const existing = (await this.scan()).find((n) => n.id === input.id);
    if (existing) throw new DuplicateNoteError(input.id);
    if (input.dedupe) {
      const similar = await this.findSimilar({
        tier,
        title: input.title ?? input.id,
        tags: input.tags,
        body: input.body,
      });
      if (similar) throw new SimilarNoteError(similar.id);
    }
    await fs.mkdir(path.dirname(file), { recursive: true });
    await writeFileAtomic(file, matter.stringify(input.body, data));
    this.cache = null;
    await this.logChange("create", input.id, tier);
    return this.note(input.id);
  }

  /**
   * Heuristic dedupe check (Fáze 3, Zjištění 5): score `candidate` against every
   * EXISTING note in the same tier — exact case-insensitive/trimmed title match
   * (weight 0.4) + Jaccard overlap of tag sets (weight 0.3) + Jaccard overlap of
   * whitespace-tokenized lowercase body text (weight 0.3). Returns the highest-
   * scoring same-tier note at/above {@link SIMILARITY_THRESHOLD}, or `undefined`.
   * Pure heuristic — no ML/embeddings, no cross-tier comparison.
   */
  async findSimilar(candidate: {
    tier: MemoryTier;
    title: string;
    tags?: string[];
    body: string;
  }): Promise<{ id: string } | undefined> {
    const notes = await this.scan();
    const candidateTitle = candidate.title.trim().toLowerCase();
    const candidateTags = new Set((candidate.tags ?? []).map((t) => t.toLowerCase()));
    const candidateTokens = tokenize(candidate.body);

    let best: { id: string; score: number } | undefined;
    for (const n of notes) {
      if (n.tier !== candidate.tier) continue;
      const titleScore = n.title.trim().toLowerCase() === candidateTitle ? 0.4 : 0;
      const noteTags = new Set(tagsOf(n.frontmatter).map((t) => t.toLowerCase()));
      const tagScore = jaccard(candidateTags, noteTags) * 0.3;
      const bodyScore = jaccard(candidateTokens, tokenize(n.body)) * 0.3;
      const score = titleScore + tagScore + bodyScore;
      if (score >= SIMILARITY_THRESHOLD && (!best || score > best.score)) {
        best = { id: n.id, score };
      }
    }
    return best ? { id: best.id } : undefined;
  }

  /**
   * Patch a note in place. Frontmatter merges per key (patch wins; unknown
   * operator keys are preserved — never normalize a real Obsidian note's
   * metadata); `body` is replaced only when provided. tier/id are immutable.
   * `raw` is a first-class sibling field on the patch (Fáze 107) that folds
   * into frontmatter the same way `title` does, applied AFTER the frontmatter
   * merge so an explicit `raw` always wins over one nested inside `frontmatter`.
   */
  async updateNote(id: string, patch: UpdateNoteInput): Promise<Note> {
    const found = (await this.scan()).find((n) => n.id === id);
    if (!found) throw new NoteNotFoundError(id);
    const abs = this.absOf(found.path);
    const parsed = matter(await fs.readFile(abs, "utf8"));
    const data: Record<string, unknown> = { ...(parsed.data as Record<string, unknown>) };
    if (patch.frontmatter) Object.assign(data, patch.frontmatter);
    if (patch.title !== undefined) data.title = patch.title;
    if (patch.raw !== undefined) data.raw = patch.raw;
    data.updated = localDate();
    const body = patch.body !== undefined ? patch.body : parsed.content;
    // Triage (raw:false) of an inbox note moves it to its placement. Setting raw:true
    // on a note elsewhere does not move it.
    let dest = abs;
    if (patch.raw === false && isInboxPath(found.path)) {
      dest = this.resolveNoteFile(placementFor(found.tier, id, data), id);
      if (
        await fs.access(dest).then(
          () => true,
          () => false,
        )
      )
        throw new DuplicateNoteError(id);
      delete data.tier;
      await fs.mkdir(path.dirname(dest), { recursive: true });
    }
    await writeFileAtomic(dest, matter.stringify(body, data));
    if (dest !== abs) await fs.rm(abs);
    this.cache = null;
    await this.logChange("update", id, found.tier);
    return this.note(id);
  }

  /** Append `text` to an existing note (atomic, frontmatter preserved). */
  async appendToNote(id: string, text: string): Promise<Note> {
    const found = (await this.scan()).find((n) => n.id === id);
    if (!found) throw new NoteNotFoundError(id);
    const abs = this.absOf(found.path);
    const parsed = matter(await fs.readFile(abs, "utf8"));
    const body = `${parsed.content.replace(/\s+$/, "")}\n\n${text}\n`;
    await writeFileAtomic(abs, matter.stringify(body, { ...parsed.data, updated: localDate() }));
    this.cache = null;
    await this.logChange("append", id, found.tier);
    return this.note(id);
  }

  /**
   * Idempotently ensure a `- [[target]]` list line exists in MOC `mocId`. A
   * missing MOC is auto-created at its placement (the recorder links learned notes
   * from project MOCs that may not exist yet). An existing line for `target` is
   * replaced in place (label refresh); otherwise the line is appended.
   */
  async updateIndex(mocId: string, target: string, label?: string): Promise<Note> {
    // Serialize per-MOC: this is a read-modify-write on one file, and two runs
    // finishing on the same project would otherwise race the same MOC line and one
    // link would be lost (Phase 8.2). Different MOCs still run concurrently.
    return withPathLock(`moc:${mocId}`, async () => {
      let moc = (await this.scan()).find((n) => n.id === mocId);
      if (!moc) {
        await this.createNote({
          id: mocId,
          tier: "knowledge",
          title: humanizeId(mocId),
          body: `Index for ${humanizeId(mocId)}.\n`,
        });
        moc = (await this.scan()).find((n) => n.id === mocId);
        if (!moc) throw new NoteNotFoundError(mocId);
      }
      const abs = this.absOf(moc.path);
      const parsed = matter(await fs.readFile(abs, "utf8"));
      const desired = label ? `- [[${target}]] — ${label}` : `- [[${target}]]`;
      // Match a wiki-link to `target`: `[[target]]`, `[[target|alias]]`, `[[target#x]]`.
      const linkRe = new RegExp(`\\[\\[${escapeRegExp(target)}(\\]\\]|\\||#)`);
      const lines = parsed.content.split("\n");
      const idx = lines.findIndex((l) => linkRe.test(l));
      let newLines: string[];
      if (idx >= 0) {
        newLines = [...lines];
        newLines[idx] = desired;
      } else {
        newLines = [...lines];
        while (newLines.length > 0 && newLines[newLines.length - 1]?.trim() === "") newLines.pop();
        newLines.push(desired);
      }
      await writeFileAtomic(
        abs,
        matter.stringify(`${newLines.join("\n")}\n`, { ...parsed.data, updated: localDate() }),
      );
      this.cache = null;
      await this.logChange("index", mocId, moc.tier);
      return this.note(mocId);
    });
  }

  /**
   * Add run lessons to the project's own note; null when it has none. A raw splice on the
   * file (no YAML round trip), so what the operator wrote stays byte for byte.
   */
  async appendLessons(
    projectId: string,
    lines: string[],
  ): Promise<{ added: number; full: boolean } | null> {
    // Same lock as `updateIndex`: both rewrite the project note.
    return withPathLock(`moc:${projectId}`, async () => {
      this.cache = null;
      const own = await this.projectNote(projectId);
      if (!own) return null;
      const abs = this.absOf(own.path);
      // The operator may be saving the same note in Obsidian, which knows no lock.
      for (let attempt = 0; attempt < 3; attempt++) {
        const before = await fs.readFile(abs, "utf8");
        const { raw, added, full } = spliceLessons(before, lines);
        if (added === 0) return { added, full };
        if (!(await replaceIfUnchanged(abs, before, raw))) continue;
        this.cache = null;
        await this.logChange("append", projectId, own.tier);
        return { added, full };
      }
      throw new Error(`the note of ${projectId} kept changing, lessons not recorded`);
    });
  }

  /**
   * Append one `- YYYY-MM-DD HH:MM | <op> | [[id]]` line to the `vault-log` note
   * (the existing one wherever it sits, else created in `wiki/meta/`). Serialized on one path lock; the log and the lint report
   * never log themselves, and `daily/` notes are skipped (already a journal).
   */
  private async logChange(op: VaultOp, id: string, tier: MemoryTier): Promise<void> {
    if (tier === "daily" || NOT_LOGGED_IDS.has(id)) return;
    const now = new Date();
    const line = `- ${localDate(now)} ${pad2(now.getHours())}:${pad2(now.getMinutes())} | ${op} | [[${id}]]\n`;
    // Fail-open: the note write already succeeded; a log hiccup must not fail it.
    await withPathLock(`note:${VAULT_LOG_ID}`, async () => {
      const file = await this.vaultLogFile();
      await fs.mkdir(path.dirname(file), { recursive: true });
      const exists = await fs.stat(file).then(
        () => true,
        () => false,
      );
      if (!exists) {
        await fs.writeFile(
          file,
          matter.stringify("", { title: "Vault change log", tags: ["log"] }),
          "utf8",
        );
      }
      await fs.appendFile(file, line, "utf8");
    }).catch((e: unknown) => {
      new Logger(VaultService.name).warn(`vault-log append failed: ${String(e)}`);
    });
    this.cache = null;
  }

  /** Where `vault-log` lives: its scanned path, memoised; a fresh vault gets `wiki/meta/`. */
  private async vaultLogFile(): Promise<string> {
    if (this.logFile) return this.logFile;
    const found = (await this.scan()).find((n) => n.id === VAULT_LOG_ID);
    this.logFile = found
      ? this.absOf(found.path)
      : this.resolveNoteFile(placementFor("knowledge", VAULT_LOG_ID, {}), VAULT_LOG_ID);
    return this.logFile;
  }

  /**
   * Every note in the vault, for read-only analysis such as lint. Backlinks cost a pass over
   * the vault per note: `backlinks: false` leaves them empty.
   */
  async allNotes({ backlinks = true }: { backlinks?: boolean } = {}): Promise<Note[]> {
    const notes = await this.scan();
    return notes.map((found) => ({
      id: found.id,
      path: found.path,
      tier: found.tier,
      title: found.title,
      frontmatter: found.frontmatter,
      links: found.links,
      backlinks: backlinks ? notes.filter((n) => n.links.includes(found.id)).map((n) => n.id) : [],
      body: found.body,
      ...typedFieldsOf(found.frontmatter),
    }));
  }

  /** Scan the vault for `.md` files, parsed and cached briefly. */
  private async scan(): Promise<RawNote[]> {
    if (this.cache && Date.now() - this.cache.at < VaultService.CACHE_MS) return this.cache.notes;
    const notes = await this.scanDir(this.dir);
    this.cache = { at: Date.now(), notes };
    return notes;
  }

  private async scanDir(root: string): Promise<RawNote[]> {
    const notes: RawNote[] = [];
    for (const file of await this.walk(root)) {
      if (isProjectsNonNote(path.relative(this.dir, file))) continue;
      const raw = await fs.readFile(file, "utf8").catch(() => null);
      if (raw === null) continue;
      let parsed: matter.GrayMatterFile<string>;
      try {
        parsed = matter(raw);
      } catch {
        continue;
      }
      const rel = path.relative(this.dir, file);
      const id = path.basename(file, ".md");
      const data = parsed.data as Record<string, unknown>;
      const tier = tierOfPath(rel, data);
      const title = typeof data.title === "string" ? data.title : id;
      notes.push({
        id,
        path: rel,
        tier,
        title,
        frontmatter: data,
        // Machine notes link to everything; counting that would erase all orphans/backlinks.
        links: UNLOGGED_IDS.has(id) ? [] : this.extractLinks(parsed.content),
        body: parsed.content.trim(),
      });
    }
    return notes;
  }

  private extractLinks(body: string): string[] {
    const out = new Set<string>();
    for (const m of body.matchAll(WIKILINK)) {
      const target = m[1]?.split("|")[0]?.split("#")[0]?.trim();
      if (target) out.add(target);
    }
    return [...out];
  }

  private async walk(dir: string): Promise<string[]> {
    const out: string[] = [];
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name.startsWith(".")) continue;
        out.push(...(await this.walk(full)));
      } else if (entry.name.endsWith(".md")) {
        if (!entry.isSymbolicLink() || (await this.leadsIntoVault(full))) out.push(full);
      }
    }
    return out;
  }

  /** The vault's real path: the root itself may be a symlink (a synced folder). */
  private realDir(): Promise<string> {
    this.real ??= fs.realpath(this.dir).catch((error: unknown) => {
      this.real = null;
      throw error;
    });
    return this.real;
  }

  /** Whether a symlink ends at a file inside the vault. A broken one does not. */
  private async leadsIntoVault(link: string): Promise<boolean> {
    try {
      const target = await fs.realpath(link);
      if (!target.startsWith(`${await this.realDir()}${path.sep}`)) return false;
      return (await fs.stat(target)).isFile();
    } catch {
      return false;
    }
  }
}
