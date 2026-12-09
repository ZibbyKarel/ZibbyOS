import { promises as fs } from "node:fs";
import * as path from "node:path";
import { Inject, Injectable } from "@nestjs/common";
import {
  AGENT_ID_REGEX,
  GOAL_CRITERIA_MAX,
  GOAL_JOURNAL_VIEW_MAX,
  GOAL_LEDGER_MAX_CHARS,
  type GoalCriterion,
  GoalCriterionSchema,
  type GoalCriterionVerify,
  type GoalDirectorSession,
  GoalDirectorSessionSchema,
  type GoalDirectorView,
  type GoalJournalEntry,
  GoalJournalEntrySchema,
} from "@zibby/contracts";
import { ensureDir, safeJson, withPathLock, writeFileAtomic } from "../shared/file-storage";
import { InvalidGoalIdError } from "./goals.errors";
import { GOALS_DIR } from "./goals.storage.service";

/** The journal is trimmed to its last this-many lines once it grows past it. */
export const JOURNAL_MAX_LINES = 2000;
export const LEDGER_TRUNCATION_MARKER = "\n\n[… ledger truncated]\n";

export class GoalCriteriaError extends Error {
  constructor(
    public readonly reason: "cap" | "passed-immutable",
    message: string,
  ) {
    super(message);
    this.name = "GoalCriteriaError";
  }
}

export interface CriterionInput {
  id: string;
  text: string;
  verify: GoalCriterionVerify;
}

export interface CriterionVerdict {
  id: string;
  passes: boolean;
  evidence?: string;
}

/**
 * `<goals dir>/state/<goalId>/director/<instanceKey>/` — `criteria.json`, `ledger.md`,
 * `journal.jsonl` (append-only), `session.json`. Reads fail open; writes are atomic and
 * serialised per goal under the path lock.
 */
@Injectable()
export class GoalDirectorStore {
  private readonly root: string;

  constructor(@Inject(GOALS_DIR) goalsDir: string) {
    this.root = path.join(path.resolve(goalsDir), "state");
  }

  private goalDirectorDir(goalId: string): string {
    if (!AGENT_ID_REGEX.test(goalId)) throw new InvalidGoalIdError(goalId);
    return path.join(this.root, goalId, "director");
  }

  /** Instance keys (`_` or a project id) become a safe single path segment. */
  private sanitize(inst: string): string {
    const clean = inst.replace(/[^A-Za-z0-9._-]/g, "_");
    return clean === "" || clean === "." || clean === ".." ? "_" : clean;
  }

  private dirOf(goalId: string, inst: string): string {
    return path.join(this.goalDirectorDir(goalId), this.sanitize(inst));
  }

  private lock<T>(goalId: string, fn: () => Promise<T>): Promise<T> {
    return withPathLock(this.goalDirectorDir(goalId), fn);
  }

  private async readText(file: string): Promise<string | null> {
    return fs.readFile(file, "utf8").catch(() => null);
  }

  // ---- criteria ----

  async readCriteria(goalId: string, inst: string): Promise<GoalCriterion[]> {
    const raw = await this.readText(path.join(this.dirOf(goalId, inst), "criteria.json"));
    if (raw === null) return [];
    const json = safeJson(raw);
    if (!Array.isArray(json)) return [];
    const out: GoalCriterion[] = [];
    for (const item of json) {
      const parsed = GoalCriterionSchema.safeParse(item);
      if (parsed.success) out.push(parsed.data);
    }
    return out;
  }

  private async writeCriteria(dir: string, criteria: GoalCriterion[]): Promise<void> {
    await ensureDir(dir);
    await writeFileAtomic(
      path.join(dir, "criteria.json"),
      `${JSON.stringify(criteria, null, 2)}\n`,
    );
  }

  /**
   * Adds new ids; updates text/verify of criteria that have not passed; never removes and
   * never touches passes/evidence. Throws {@link GoalCriteriaError} when the total would
   * exceed GOAL_CRITERIA_MAX or an incoming entry would change a passed criterion (nothing
   * is written then). An identical re-definition of a passed criterion is accepted.
   */
  defineCriteria(
    goalId: string,
    inst: string,
    incoming: CriterionInput[],
  ): Promise<GoalCriterion[]> {
    return this.lock(goalId, async () => {
      const dir = this.dirOf(goalId, inst);
      const current = await this.readCriteria(goalId, inst);
      const byId = new Map(current.map((c) => [c.id, c]));
      const next = current.map((c) => ({ ...c }));
      for (const item of incoming) {
        const existing = byId.get(item.id);
        if (!existing) {
          const created: GoalCriterion = {
            id: item.id,
            text: item.text,
            verify: item.verify,
            passes: false,
          };
          next.push(created);
          byId.set(item.id, created);
          continue;
        }
        const same =
          existing.text === item.text &&
          existing.verify.kind === item.verify.kind &&
          existing.verify.spec === item.verify.spec;
        if (same) continue;
        if (existing.passes) {
          throw new GoalCriteriaError(
            "passed-immutable",
            `Criterion "${item.id}" has already passed and cannot be changed.`,
          );
        }
        const target = next.find((c) => c.id === item.id);
        if (target) {
          target.text = item.text;
          target.verify = item.verify;
        }
      }
      if (next.length > GOAL_CRITERIA_MAX) {
        throw new GoalCriteriaError(
          "cap",
          `At most ${GOAL_CRITERIA_MAX} criteria are allowed (would be ${next.length}).`,
        );
      }
      if (JSON.stringify(next) !== JSON.stringify(current)) await this.writeCriteria(dir, next);
      return next;
    });
  }

  /** The only writer of passes / evidence / checkedAt. Unknown ids are ignored. */
  recordVerdicts(
    goalId: string,
    inst: string,
    verdicts: CriterionVerdict[],
    now: string,
  ): Promise<GoalCriterion[]> {
    return this.lock(goalId, async () => {
      const criteria = await this.readCriteria(goalId, inst);
      let changed = false;
      for (const v of verdicts) {
        const c = criteria.find((x) => x.id === v.id);
        if (!c) continue;
        c.passes = v.passes;
        if (v.evidence !== undefined) c.evidence = v.evidence;
        else delete c.evidence;
        c.checkedAt = now;
        changed = true;
      }
      if (changed) await this.writeCriteria(this.dirOf(goalId, inst), criteria);
      return criteria;
    });
  }

  /**
   * A new cadence cycle: every criterion starts unmet again (text and verify stay; passes,
   * evidence and checkedAt clear). Returns how many criteria there are.
   */
  resetVerdicts(goalId: string, inst: string): Promise<number> {
    return this.lock(goalId, async () => {
      const criteria = await this.readCriteria(goalId, inst);
      if (criteria.length === 0) return 0;
      const next = criteria.map((c) => ({
        id: c.id,
        text: c.text,
        verify: c.verify,
        passes: false,
      }));
      if (JSON.stringify(next) !== JSON.stringify(criteria)) {
        await this.writeCriteria(this.dirOf(goalId, inst), next);
      }
      return next.length;
    });
  }

  // ---- ledger ----

  async readLedger(goalId: string, inst: string): Promise<string> {
    return (await this.readText(path.join(this.dirOf(goalId, inst), "ledger.md"))) ?? "";
  }

  /** Truncates to GOAL_LEDGER_MAX_CHARS (marker included). Returns what was stored. */
  writeLedger(goalId: string, inst: string, markdown: string): Promise<string> {
    return this.lock(goalId, async () => {
      const dir = this.dirOf(goalId, inst);
      const text =
        markdown.length > GOAL_LEDGER_MAX_CHARS
          ? markdown.slice(0, GOAL_LEDGER_MAX_CHARS - LEDGER_TRUNCATION_MARKER.length) +
            LEDGER_TRUNCATION_MARKER
          : markdown;
      await ensureDir(dir);
      await writeFileAtomic(path.join(dir, "ledger.md"), text);
      return text;
    });
  }

  // ---- journal ----

  /** Validates, appends one line; trims to the last JOURNAL_MAX_LINES when exceeded. */
  async appendJournal(goalId: string, inst: string, entry: GoalJournalEntry): Promise<void> {
    const valid = GoalJournalEntrySchema.parse(entry);
    await this.lock(goalId, async () => {
      const dir = this.dirOf(goalId, inst);
      const file = path.join(dir, "journal.jsonl");
      await ensureDir(dir);
      await fs.appendFile(file, `${JSON.stringify(valid)}\n`);
      const raw = await fs.readFile(file, "utf8");
      const lines = raw.split("\n").filter((l) => l.trim());
      if (lines.length > JOURNAL_MAX_LINES) {
        await writeFileAtomic(file, `${lines.slice(-JOURNAL_MAX_LINES).join("\n")}\n`);
      }
    });
  }

  /** Newest-first (index 0 is the latest), at most `limit`; corrupt lines are skipped. */
  async readJournal(
    goalId: string,
    inst: string,
    limit = GOAL_JOURNAL_VIEW_MAX,
  ): Promise<GoalJournalEntry[]> {
    const raw = await this.readText(path.join(this.dirOf(goalId, inst), "journal.jsonl"));
    if (raw === null) return [];
    const out: GoalJournalEntry[] = [];
    const lines = raw.split("\n");
    for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) {
      const line = lines[i];
      if (!line?.trim()) continue;
      const parsed = GoalJournalEntrySchema.safeParse(safeJson(line));
      if (parsed.success) out.push(parsed.data);
    }
    return out;
  }

  // ---- session ----

  private defaultSession(): GoalDirectorSession {
    return GoalDirectorSessionSchema.parse({});
  }

  async readSession(goalId: string, inst: string): Promise<GoalDirectorSession> {
    const raw = await this.readText(path.join(this.dirOf(goalId, inst), "session.json"));
    if (raw === null) return this.defaultSession();
    const parsed = GoalDirectorSessionSchema.safeParse(safeJson(raw));
    return parsed.success ? parsed.data : this.defaultSession();
  }

  /** Read-mutate-write under the lock; returns the stored session. */
  updateSession(
    goalId: string,
    inst: string,
    mutate: (session: GoalDirectorSession) => void,
  ): Promise<GoalDirectorSession> {
    return this.lock(goalId, async () => {
      const dir = this.dirOf(goalId, inst);
      const session = await this.readSession(goalId, inst);
      mutate(session);
      const valid = GoalDirectorSessionSchema.parse(session);
      await ensureDir(dir);
      await writeFileAtomic(path.join(dir, "session.json"), `${JSON.stringify(valid, null, 2)}\n`);
      return valid;
    });
  }

  // ---- view / removal ----

  async view(goalId: string, inst: string): Promise<GoalDirectorView> {
    const [criteria, ledger, journal, session] = await Promise.all([
      this.readCriteria(goalId, inst),
      this.readLedger(goalId, inst),
      this.readJournal(goalId, inst, GOAL_JOURNAL_VIEW_MAX),
      this.readSession(goalId, inst),
    ]);
    return { criteria, ledger, journal, session };
  }

  /** Delete all director files of a goal (no-op when absent). */
  async removeGoal(goalId: string): Promise<void> {
    await fs.rm(this.goalDirectorDir(goalId), { recursive: true, force: true });
  }
}
