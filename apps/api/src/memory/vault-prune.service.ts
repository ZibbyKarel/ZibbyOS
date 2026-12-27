import { promises as fs } from "node:fs";
import * as path from "node:path";
import { Injectable } from "@nestjs/common";
import type { Note } from "@zibby/contracts";
import { withPathLock } from "../shared/file-storage/file-lock";
import { appendVaultLogLine } from "./vault-log-line";
import { VaultService, localDate } from "./vault.service";

const LEDGER_ID = "source-ledger";
const SKIP_REWRITE: ReadonlySet<string> = new Set(["vault-log", "vault-lint", LEDGER_ID]);
const DAY_MS = 86_400_000;
const SHORT_DAYS = 30;
const LONG_DAYS = 90;
const DAY_LOG = /^\d{4}-\d{2}-\d{2}$/;
const DATE_KEYS = ["date", "created", "distilledAt", "generatedAt"] as const;

const LEDGER_INTRO =
  "Pointers to the original sources (links, files, deliverables) of notes pruned from raw/. The notes themselves are deleted; this is how to find what they were about.";

const URL_RE = /https?:\/\/[^\s<>)\]"'`]+/g;
const ABS_PATH_RE = /(?<![\w:/.])(?:~\/|\/Users\/)[^\s`"'<>)\],;]+/g;
const PATH_LINE_RE = /(?:^|[\s`*-])(?:path|root)\*{0,2}\s*:\s*`?([^`\n]+?)`?\s*$/gim;
const trimPunct = (s: string): string => s.replace(/[.,;:!?]+$/, "");

export interface PruneCandidate {
  note: Note;
  date: string;
}

/** Frontmatter date field (Date or string), else the date in the id, else file mtime. */
function ageDate(n: Note, mtime: Date): string {
  for (const k of DATE_KEYS) {
    const v = n.frontmatter[k];
    if (v instanceof Date && !Number.isNaN(v.getTime())) return localDate(v);
    if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v)) return v.slice(0, 10);
  }
  return /\d{4}-\d{2}-\d{2}/.exec(n.id)?.[0] ?? localDate(mtime);
}

/** Days a note must be old before it is junk, or null when the rules never allow deleting it. */
function maxAgeDays(n: Note): { days: number; needsIngested: boolean } | "empty-only" | null {
  const [top, sub] = n.path.split(path.sep);
  if (top !== "raw") return null;
  if (sub === "inbox") return null;
  if (sub === "daily") {
    if (DAY_LOG.test(n.id)) return null;
    return /^briefing-/.test(n.id) ? { days: LONG_DAYS, needsIngested: true } : "empty-only";
  }
  if (sub === "slack")
    return /^slack-/.test(n.id) ? { days: LONG_DAYS, needsIngested: true } : "empty-only";
  if (sub === "runs") {
    if (/^generated-|^coloring-book-latest$|^goal-.*-plan$/.test(n.id)) {
      return { days: SHORT_DAYS, needsIngested: false };
    }
    return /^distilled-/.test(n.id) ? { days: LONG_DAYS, needsIngested: true } : "empty-only";
  }
  if (sub === "reports") return { days: LONG_DAYS, needsIngested: true };
  return "empty-only";
}

/** Pure selection of notes to delete; `dates` supplies the mtime fallback per path. */
export function pruneCandidates(
  notes: Note[],
  now: Date,
  mtimes: ReadonlyMap<string, Date>,
): PruneCandidate[] {
  const out: PruneCandidate[] = [];
  for (const note of notes) {
    const rule = maxAgeDays(note);
    if (rule === null) continue;
    const date = ageDate(note, mtimes.get(note.path) ?? now);
    if ((note.body ?? "").trim() === "") {
      out.push({ note, date });
      continue;
    }
    if (rule === "empty-only") continue;
    const cutoff = localDate(new Date(now.getTime() - rule.days * DAY_MS));
    if (date < cutoff && (!rule.needsIngested || note.frontmatter.ingested)) {
      out.push({ note, date });
    }
  }
  return out;
}

/** Every external URL / file path in the note, deduped, in order of discovery. */
export function extractPointers(n: Note): string[] {
  const text = `${n.body ?? ""}\n${JSON.stringify(n.frontmatter)}`;
  const found = new Set<string>();
  for (const m of text.matchAll(URL_RE)) found.add(trimPunct(m[0]));
  const paths = new Set<string>();
  for (const m of (n.body ?? "").matchAll(PATH_LINE_RE))
    if (m[1]) paths.add(trimPunct(m[1].trim()));
  for (const k of ["path", "Path", "root", "Root"]) {
    const v = n.frontmatter[k];
    if (typeof v === "string") paths.add(v);
  }
  for (const m of text.matchAll(ABS_PATH_RE)) paths.add(trimPunct(m[0]));
  return [...found, ...[...paths].filter((p) => !found.has(p)).map((p) => `\`${p}\``)];
}

function ledgerLine({ note, date }: PruneCandidate): string {
  const pointers = extractPointers(note);
  const head = `- ${note.id} — ${note.title} (${date})`;
  return pointers.length ? `${head}: ${pointers.join(", ")}` : head;
}

/**
 * Monthly deterministic junk removal in `raw/` (no model). Before a note is deleted its
 * pointers (URLs, Slack permalinks, deliverable paths) are appended to `source-ledger`.
 */
@Injectable()
export class VaultPruneService {
  constructor(private readonly vault: VaultService) {}

  /** Never throws; returns `vault-prune:<deleted>/<pointers>` (`dryRun` counts, deletes nothing). */
  async run(opts: { dryRun?: boolean; now?: Date } = {}): Promise<string> {
    const now = opts.now ?? new Date();
    try {
      const notes = await this.vault.allNotes();
      const mtimes = new Map<string, Date>();
      for (const n of notes) {
        if (!n.path.startsWith(`raw${path.sep}`)) continue;
        const st = await fs.stat(path.join(this.vault.root, n.path)).catch(() => null);
        if (st) mtimes.set(n.path, st.mtime);
      }
      const candidates = pruneCandidates(notes, now, mtimes);
      const pointers = candidates.reduce((s, c) => s + extractPointers(c.note).length, 0);
      if (opts.dryRun || candidates.length === 0) {
        return `vault-prune:${opts.dryRun ? candidates.length : 0}/${pointers}`;
      }
      // Ledger first: a failure here aborts before anything is deleted.
      await this.writeLedger(candidates, notes, now);
      let deleted = 0;
      for (const { note } of candidates) {
        if (await this.remove(note)) deleted++;
      }
      this.vault.invalidate();
      await this.rewriteLinks(candidates.map((c) => c.note.id));
      await appendVaultLogLine(
        this.vault,
        `- ${localDate(now)} | prune | ${deleted} raw note(s) deleted, pointers in [[${LEDGER_ID}]]`,
      );
      return `vault-prune:${deleted}/${pointers}`;
    } catch {
      return "vault-prune:error";
    }
  }

  /** Point wikilinks to deleted ids at the ledger so wiki/projects/root notes do not rot. */
  private async rewriteLinks(ids: string[]): Promise<void> {
    const alt = ids.map((i) => i.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
    const re = new RegExp(`\\[\\[(?:[^\\]|#]*/)?(${alt})(?:\\|([^\\]]*))?\\]\\]`, "g");
    for (const n of await this.vault.allNotes()) {
      if (n.path.startsWith(`raw${path.sep}`) || SKIP_REWRITE.has(n.id)) continue;
      if ((n.body ?? "").search(re) < 0) continue;
      // The lock a finishing run takes to add its lessons. The scan is older than the lock, so
      // the body is read again under it.
      await withPathLock(`moc:${n.id}`, async () => {
        this.vault.invalidate();
        const now = await this.vault.note(n.id);
        // Another file with the same id: `updateNote` would put this body into that one.
        if (now.path !== n.path) return;
        const body = (now.body ?? "").replace(
          re,
          (_m, id: string, label?: string) => `[[${LEDGER_ID}|${label ?? id}]]`,
        );
        await this.vault.updateNote(n.id, { body });
      });
    }
  }

  private async remove(note: Note): Promise<boolean> {
    const root = path.resolve(this.vault.root);
    const abs = path.resolve(root, note.path);
    if (!abs.startsWith(root + path.sep)) return false;
    try {
      if (!(await fs.lstat(abs)).isFile()) return false;
      await fs.rm(abs);
      return true;
    } catch {
      return false;
    }
  }

  private async writeLedger(c: PruneCandidate[], notes: Note[], now: Date): Promise<void> {
    const ledger = notes.find((n) => n.id === LEDGER_ID);
    let body = ledger?.body ?? `${LEDGER_INTRO}\n`;
    // Idempotent: an id already ledgered (crash between ledger and delete) is not repeated.
    const lines = c.filter(({ note }) => !body.includes(`\n- ${note.id} — `)).map(ledgerLine);
    if (lines.length === 0) return;
    const heading = `## ${localDate(now).slice(0, 7)}`;
    body = body.replace(/\s+$/, "");
    const lastHeading = body
      .split("\n")
      .filter((l) => l.startsWith("## "))
      .at(-1);
    body = `${body}\n${lastHeading === heading ? "" : `\n${heading}\n\n`}${lines.join("\n")}\n`;
    if (ledger) await this.vault.updateNote(LEDGER_ID, { body });
    else {
      await this.vault.createNote({
        id: LEDGER_ID,
        tier: "knowledge",
        title: "Source ledger",
        frontmatter: { type: "ledger" },
        body,
      });
    }
  }
}
