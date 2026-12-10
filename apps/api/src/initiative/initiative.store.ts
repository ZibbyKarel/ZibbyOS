import { promises as fs } from "node:fs";
import * as path from "node:path";
import { Inject, Injectable } from "@nestjs/common";
import { type InitiativeFinding, InitiativeFindingSchema } from "@zibby/contracts";
import { z } from "zod";
import { datesBetween, pragueDate } from "../budget/ledger.store";
import { ensureDir, isErrnoException, safeJson, writeFileAtomic } from "../shared/file-storage";

/** DI token for `<data>/initiative` (the curiosity ledger + the seen index). */
export const INITIATIVE_DIR = "INITIATIVE_DIR";

const SEEN_FILE = "seen.json";
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * One ledger line. A reservation (`requests` absent) is appended BEFORE an item is observed and
 * is what the daily budget counts; a result line (`requests` set) follows the run. Both count for
 * "when did this item last run".
 */
export interface ObservationLine {
  itemId: string;
  source: "osv";
  at: string;
  requests?: number;
}

const SeenStateSchema = z.object({
  lastRunAt: z.string().optional(),
  /** `<osvId>|<package>@<version>` → the finding recorded for it. */
  seen: z.record(z.string(), InitiativeFindingSchema),
});
export type SeenState = z.infer<typeof SeenStateSchema>;

/** Thrown when the ledger or the seen index cannot be read — the engine then observes nothing. */
export class InitiativeStoreError extends Error {
  constructor(what: string, cause: unknown) {
    super(
      `initiative ${what} unreadable: ${cause instanceof Error ? cause.message : String(cause)}`,
    );
    this.name = "InitiativeStoreError";
  }
}

/** The finding key: one vulnerability for one package version. */
export const seenKey = (osvId: string, pkg: string, version: string): string =>
  `${osvId}|${pkg}@${version}`;

/**
 * The curiosity budget's ledger (one append-only `<YYYY-MM-DD>.jsonl` per Europe/Prague day, the
 * budget ledger's mechanics and day cut) plus `seen.json` (written atomically). Both fail closed:
 * any read error other than a missing file throws {@link InitiativeStoreError}.
 */
@Injectable()
export class InitiativeStore {
  constructor(@Inject(INITIATIVE_DIR) private readonly dir: string) {}

  async append(line: ObservationLine, now: Date = new Date()): Promise<void> {
    await ensureDir(this.dir);
    await fs.appendFile(this.dayFile(pragueDate(now)), `${JSON.stringify(line)}\n`, "utf8");
  }

  /** Reservations (observation runs) on the Prague day containing `now`. */
  async usedToday(now: Date = new Date()): Promise<number> {
    return (await this.readDay(pragueDate(now))).filter((l) => l.requests === undefined).length;
  }

  /** The newest line per item over the last 7 Prague days (weekly is the longest cadence). */
  async lastRuns(now: Date = new Date()): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const from = pragueDate(new Date(now.getTime() - 7 * DAY_MS));
    for (const date of datesBetween(from, pragueDate(now))) {
      for (const l of await this.readDay(date)) {
        if ((out.get(l.itemId) ?? "") < l.at) out.set(l.itemId, l.at);
      }
    }
    return out;
  }

  async readSeen(): Promise<SeenState> {
    let raw: string;
    try {
      raw = await fs.readFile(path.join(this.dir, SEEN_FILE), "utf8");
    } catch (error) {
      if (isErrnoException(error) && error.code === "ENOENT") return { seen: {} };
      throw new InitiativeStoreError(SEEN_FILE, error);
    }
    const parsed = SeenStateSchema.safeParse(safeJson(raw));
    // A corrupt index would re-report every known vulnerability: fail closed instead.
    if (!parsed.success) throw new InitiativeStoreError(SEEN_FILE, parsed.error.message);
    return parsed.data;
  }

  async writeSeen(state: SeenState): Promise<void> {
    await ensureDir(this.dir);
    await writeFileAtomic(path.join(this.dir, SEEN_FILE), `${JSON.stringify(state, null, 2)}\n`);
  }

  /** The newest findings first. */
  static recent(state: SeenState, limit = 20): InitiativeFinding[] {
    return Object.values(state.seen)
      .sort((a, b) => b.at.localeCompare(a.at))
      .slice(0, limit);
  }

  private async readDay(date: string): Promise<ObservationLine[]> {
    let raw: string;
    try {
      raw = await fs.readFile(this.dayFile(date), "utf8");
    } catch (error) {
      if (isErrnoException(error) && error.code === "ENOENT") return [];
      throw new InitiativeStoreError("ledger", error);
    }
    const out: ObservationLine[] = [];
    for (const line of raw.split("\n")) {
      const v = line.trim() ? safeJson(line) : null;
      if (v && typeof v === "object" && typeof (v as ObservationLine).itemId === "string") {
        out.push(v as ObservationLine);
      }
    }
    return out;
  }

  private dayFile(date: string): string {
    return path.join(this.dir, `${date}.jsonl`);
  }
}
