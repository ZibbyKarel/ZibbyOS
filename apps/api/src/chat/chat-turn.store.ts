import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import * as path from "node:path";
import { Inject, Injectable } from "@nestjs/common";
import type { AiEngine } from "@zibby/contracts";
import type { ChatTurnProfile } from "./chat-turn-profile";
import { CHAT_DIR } from "./chat-transcript.store";

/** One interactive/remote chat turn's durable record, so a turn survives an API restart. */
export interface ChatTurnRecord {
  turnId: string;
  conversationId: string;
  engine: AiEngine;
  profile: ChatTurnProfile;
  pid: number;
  /** `ps -o lstart= -p <pid>` at spawn — guards against pid reuse. */
  pidFingerprint: string;
  startedAt: string;
  outputFile: string;
  mcpToken: string;
  secretFiles: string[];
  eventServerPid?: number;
  cwd?: string;
  /** Needed to rebuild the stream parser and the persisted assistant message after a restart. */
  serverIds?: string[];
  modelTier?: string;
  engineModel?: string;
  status: "running" | "settled";
  outcome?: "done" | "error" | "stopped";
  settledAt?: string;
}

/** `ps -o lstart= -p <pid>` (trimmed), or null when the process does not exist. */
export function processFingerprint(pid: number): Promise<string | null> {
  return new Promise((resolve) => {
    execFile("ps", ["-o", "lstart=", "-p", String(pid)], (err, stdout) => {
      const out = err ? "" : stdout.trim();
      resolve(out || null);
    });
  });
}

/**
 * On-disk turn records at `<chatDir>/turns/<turnId>.json` (mode 0600 — they hold the
 * per-turn MCP token) plus the turn's captured output at `<turnId>.out`.
 */
@Injectable()
export class ChatTurnStore {
  constructor(@Inject(CHAT_DIR) private readonly chatDir: string) {}

  private get turnsDir(): string {
    return path.join(this.chatDir, "turns");
  }

  private recordPath(turnId: string): string {
    return path.join(this.turnsDir, `${turnId}.json`);
  }

  outputPath(turnId: string): string {
    return path.join(this.turnsDir, `${turnId}.out`);
  }

  async create(r: ChatTurnRecord): Promise<void> {
    await fs.mkdir(this.turnsDir, { recursive: true });
    await this.write(r);
  }

  async get(turnId: string): Promise<ChatTurnRecord | null> {
    try {
      return JSON.parse(await fs.readFile(this.recordPath(turnId), "utf8")) as ChatTurnRecord;
    } catch {
      return null;
    }
  }

  /** Per-turn tail of the update chain: serialises read-modify-write per turnId. */
  private readonly updateChains = new Map<string, Promise<unknown>>();

  update(turnId: string, patch: Partial<ChatTurnRecord>): Promise<ChatTurnRecord | null> {
    const prev = this.updateChains.get(turnId) ?? Promise.resolve();
    const run = prev
      .catch(() => undefined)
      .then(async () => {
        const current = await this.get(turnId);
        if (!current) return null;
        const next = { ...current, ...patch, turnId };
        await this.write(next);
        return next;
      });
    this.updateChains.set(turnId, run);
    void run
      .catch(() => undefined)
      .then(() => {
        if (this.updateChains.get(turnId) === run) this.updateChains.delete(turnId);
      });
    return run;
  }

  async list(): Promise<ChatTurnRecord[]> {
    let names: string[];
    try {
      names = await fs.readdir(this.turnsDir);
    } catch {
      return [];
    }
    const out: ChatTurnRecord[] = [];
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      const rec = await this.get(name.slice(0, -".json".length));
      if (rec) out.push(rec);
    }
    return out;
  }

  async remove(turnId: string): Promise<void> {
    await fs.rm(this.recordPath(turnId), { force: true });
    await fs.rm(this.outputPath(turnId), { force: true });
  }

  /** Alive AND still the same process (pid reuse yields a different start time). */
  async isLive(r: ChatTurnRecord): Promise<boolean> {
    try {
      process.kill(r.pid, 0);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EPERM") return false;
    }
    return (await processFingerprint(r.pid)) === r.pidFingerprint;
  }

  /** Atomic write (tmp + rename) at 0600. */
  private async write(r: ChatTurnRecord): Promise<void> {
    const file = this.recordPath(r.turnId);
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(r, null, 2), { mode: 0o600 });
    await fs.rename(tmp, file);
  }
}
