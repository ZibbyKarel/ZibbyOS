import { promises as fs } from "node:fs";
import * as path from "node:path";
import { Inject, Injectable } from "@nestjs/common";
import { ensureDir, safeJson, writeFileAtomic } from "../shared/file-storage/file-utils";

/** DI token for the heartbeat file (`<data>/scheduler-heartbeat.json`). */
export const SCHEDULER_HEARTBEAT_FILE = "SCHEDULER_HEARTBEAT_FILE";

/**
 * The scheduler's persisted `lastTickAt`: written at the end of every tick so that, after
 * a restart, the scheduler knows how long it was down and can catch up one missed slot.
 */
@Injectable()
export class SchedulerHeartbeatStore {
  private readonly file: string;

  constructor(@Inject(SCHEDULER_HEARTBEAT_FILE) file: string) {
    this.file = path.resolve(file);
  }

  /** Null when never written or unreadable (a corrupt file is treated as absent). */
  async read(): Promise<Date | null> {
    const raw = await fs.readFile(this.file, "utf8").catch(() => null);
    if (raw === null) return null;
    const parsed = safeJson(raw);
    const at =
      parsed && typeof parsed === "object" && "lastTickAt" in parsed ? parsed.lastTickAt : null;
    const ms = typeof at === "string" ? Date.parse(at) : Number.NaN;
    return Number.isNaN(ms) ? null : new Date(ms);
  }

  async write(at: Date): Promise<void> {
    await ensureDir(path.dirname(this.file));
    await writeFileAtomic(this.file, JSON.stringify({ lastTickAt: at.toISOString() }));
  }
}
