import { EventEmitter } from "node:events";
import { promises as fs } from "node:fs";
import * as path from "node:path";
import { Inject, Injectable, Logger, type OnModuleDestroy, Optional } from "@nestjs/common";
import {
  type BlackboardRead,
  BlackboardReadViaSchema,
  type BlackboardRecord,
  BlackboardRecordSchema,
  type BlackboardRecordView,
} from "@zibby/contracts";
import { z } from "zod";
import { dataDir } from "../shared/data-dir";
import { withPathLock } from "../shared/file-storage";
import { isPrimaryInstance } from "../shared/instance-role";

/** Optional DI token: the folder of the event log (default `dataDir("blackboard")`). */
export const BLACKBOARD_DIR = "BLACKBOARD_DIR";

/** Day files older than this are deleted; what should survive is in the brain by then. */
export const RETENTION_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
/** `/api/events` hears about changes at most this often. */
const CHANGE_INTERVAL_MS = 1000;
const DAY_FILE = /^events-(\d{4}-\d{2}-\d{2})\.jsonl$/;

const ActorSchema = z.object({
  kind: z.enum(["agent", "operator", "system"]),
  runId: z.string().optional(),
});
export type BoardActor = z.infer<typeof ActorSchema>;

const ReaderSchema = z.object({
  runId: z.string(),
  phaseId: z.string().optional(),
  agentId: z.string().optional(),
});
export type BoardReaderRef = z.infer<typeof ReaderSchema>;

const EventSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("posted"), at: z.string(), record: BlackboardRecordSchema }),
  z.object({
    kind: z.literal("read"),
    at: z.string(),
    reader: ReaderSchema,
    ids: z.array(z.string()),
    via: BlackboardReadViaSchema,
  }),
  z.object({
    kind: z.literal("status"),
    at: z.string(),
    id: z.string(),
    status: z.enum(["answered", "resolved", "promoted"]),
    by: ActorSchema,
  }),
  z.object({ kind: z.literal("pin"), at: z.string(), id: z.string(), by: ActorSchema }),
  z.object({ kind: z.literal("reflected"), at: z.string(), ids: z.array(z.string()) }),
]);
type BoardEvent = z.infer<typeof EventSchema>;
export type BoardStatusChange = Extract<BoardEvent, { kind: "status" }>["status"];

/** A record with everything the log says about it. */
export interface BoardEntry extends BlackboardRecordView {
  /** Who closed it; `agent` is the asker confirming the answers of its own thread. */
  resolvedBy?: BoardActor["kind"];
  /** The nightly reflection judged it and kept nothing; only a later pin brings it back. */
  reflected?: boolean;
}

interface Stored {
  record: BlackboardRecord;
  pinned: boolean;
  resolvedBy?: BoardActor["kind"];
  reflected?: boolean;
}

const day = (date: Date): string => date.toISOString().slice(0, 10);
const readKey = (recordId: string, reader: BoardReaderRef): string =>
  `${recordId}\n${reader.runId}\n${reader.phaseId ?? ""}`;

/**
 * The blackboard: an append-only JSONL event log (one file per UTC day) folded into memory.
 * The files are the only source of truth; expiry is computed on read.
 */
@Injectable()
export class BlackboardStore implements OnModuleDestroy {
  private readonly logger = new Logger(BlackboardStore.name);
  private readonly records = new Map<string, Stored>();
  private readonly reads = new Map<string, BlackboardRead>();
  private readonly changes = new EventEmitter().setMaxListeners(0);
  private readonly waiters = new Set<() => void>();
  private loading: Promise<void> | null = null;
  private prunedOn = "";
  private lastSignal = 0;
  private signalTimer: NodeJS.Timeout | null = null;
  private destroyed = false;

  constructor(
    @Optional() @Inject(BLACKBOARD_DIR) private readonly dir: string = dataDir("blackboard"),
  ) {}

  onModuleDestroy(): void {
    this.destroyed = true;
    for (const release of [...this.waiters]) release();
    if (this.signalTimer) clearTimeout(this.signalTimer);
    this.signalTimer = null;
    this.changes.removeAllListeners();
  }

  /** "Something changed" for `/api/events`: no content, at most once a second. */
  onChange(listener: () => void): () => void {
    this.changes.on("signal", listener);
    return () => this.changes.off("signal", listener);
  }

  async list(): Promise<BoardEntry[]> {
    await this.load();
    const replies = new Map<string, number>();
    for (const { record } of this.records.values()) {
      if (record.id === record.threadId) continue;
      replies.set(record.threadId, (replies.get(record.threadId) ?? 0) + 1);
    }
    const readers = new Map<string, Set<string>>();
    for (const read of this.reads.values()) {
      const author = this.records.get(read.recordId)?.record.author;
      if (author?.kind === "agent" && author.runId === read.runId) continue;
      const set = readers.get(read.recordId) ?? new Set<string>();
      readers.set(read.recordId, set.add(read.runId));
    }
    const now = Date.now();
    return [...this.records.values()].map(({ record, pinned, resolvedBy, reflected }) => ({
      ...record,
      status:
        (record.status === "open" || record.status === "answered") &&
        Date.parse(record.expiresAt) <= now
          ? "expired"
          : record.status,
      replies: replies.get(record.id) ?? 0,
      readers: readers.get(record.id)?.size ?? 0,
      pinned,
      ...(resolvedBy ? { resolvedBy } : {}),
      ...(reflected ? { reflected } : {}),
    }));
  }

  async get(id: string): Promise<BoardEntry | null> {
    return (await this.list()).find((r) => r.id === id) ?? null;
  }

  async readsOf(ids: ReadonlySet<string>): Promise<BlackboardRead[]> {
    await this.load();
    return [...this.reads.values()]
      .filter((r) => ids.has(r.recordId))
      .sort((a, b) => a.at.localeCompare(b.at));
  }

  /** Whether this reader was already given the record's text. */
  async hasRead(reader: BoardReaderRef, recordId: string): Promise<boolean> {
    await this.load();
    return this.reads.has(readKey(recordId, reader));
  }

  /** Add a record, or replace the one with the same id. */
  async post(record: BlackboardRecord): Promise<void> {
    await this.append([{ kind: "posted", at: record.createdAt, record }]);
  }

  /** One `read` event for the records this reader has not been given before. */
  async logRead(
    reader: BoardReaderRef,
    ids: readonly string[],
    via: BlackboardRead["via"],
  ): Promise<void> {
    await this.load();
    const fresh = [...new Set(ids)].filter((id) => !this.reads.has(readKey(id, reader)));
    if (fresh.length === 0) return;
    await this.append([{ kind: "read", at: new Date().toISOString(), reader, ids: fresh, via }]);
  }

  async setStatus(id: string, status: BoardStatusChange, by: BoardActor): Promise<void> {
    await this.append([{ kind: "status", at: new Date().toISOString(), id, status, by }]);
  }

  /** The reflection saw these and made nothing of them: not again the next night. */
  async markReflected(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    await this.append([{ kind: "reflected", at: new Date().toISOString(), ids: [...ids] }]);
  }

  async pin(id: string, by: BoardActor): Promise<void> {
    await this.append([{ kind: "pin", at: new Date().toISOString(), id, by }]);
  }

  /** A run ended: its open `working` records are done. */
  async finishRun(isRun: (authorRunId: string) => boolean): Promise<void> {
    const done = (await this.list()).filter(
      (r) =>
        r.type === "working" &&
        r.status === "open" &&
        r.author.kind === "agent" &&
        isRun(r.author.runId),
    );
    for (const record of done) await this.setStatus(record.id, "resolved", { kind: "system" });
  }

  /**
   * The first answer of a thread, waiting up to `timeoutMs`. Null on timeout, when `signal`
   * aborts (the client went away) and when the module is destroyed.
   */
  async waitForAnswer(
    threadId: string,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<BoardEntry | null> {
    const answer = async (): Promise<BoardEntry | null> =>
      (await this.list())
        .filter((r) => r.threadId === threadId && r.type === "answer")
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0] ?? null;
    let wake = (): void => {};
    let released = false;
    const release = (): void => {
      released = true;
      wake();
    };
    const onPosted = (record: BlackboardRecord): void => {
      if (record.threadId === threadId && record.type === "answer") wake();
    };
    // Listen before the first look, so an answer in between is not missed.
    let next = new Promise<void>((resolve) => (wake = resolve));
    this.waiters.add(release);
    this.changes.on("posted", onPosted);
    signal?.addEventListener("abort", release, { once: true });
    const timer = setTimeout(release, timeoutMs);
    try {
      for (;;) {
        const found = await answer();
        if (found || released || this.destroyed || signal?.aborted) return found;
        await next;
        next = new Promise<void>((resolve) => (wake = resolve));
      }
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", release);
      this.changes.off("posted", onPosted);
      this.waiters.delete(release);
    }
  }

  private async append(events: BoardEvent[]): Promise<void> {
    await this.load();
    await withPathLock(`blackboard:${this.dir}`, async () => {
      const now = new Date();
      await this.prune(now);
      await fs.mkdir(this.dir, { recursive: true });
      await fs.appendFile(
        path.join(this.dir, `events-${day(now)}.jsonl`),
        events.map((e) => `${JSON.stringify(e)}\n`).join(""),
      );
      for (const event of events) this.apply(event);
    });
    for (const event of events) {
      if (event.kind === "posted") this.changes.emit("posted", event.record);
    }
    this.signal();
  }

  private signal(): void {
    if (this.destroyed || this.signalTimer) return;
    const wait = this.lastSignal + CHANGE_INTERVAL_MS - Date.now();
    const emit = (): void => {
      this.signalTimer = null;
      this.lastSignal = Date.now();
      this.changes.emit("signal");
    };
    if (wait <= 0) emit();
    else {
      this.signalTimer = setTimeout(emit, wait);
      this.signalTimer.unref?.();
    }
  }

  private apply(event: BoardEvent): void {
    if (event.kind === "posted") {
      const before = this.records.get(event.record.id);
      this.records.set(event.record.id, { record: event.record, pinned: before?.pinned ?? false });
      return;
    }
    if (event.kind === "read") {
      for (const recordId of event.ids) {
        const key = readKey(recordId, event.reader);
        if (this.reads.has(key)) continue;
        this.reads.set(key, { recordId, ...event.reader, via: event.via, at: event.at });
      }
      return;
    }
    if (event.kind === "reflected") {
      for (const id of event.ids) {
        const seen = this.records.get(id);
        if (seen) seen.reflected = true;
      }
      return;
    }
    const stored = this.records.get(event.id);
    if (!stored) return;
    if (event.kind === "pin") {
      stored.pinned = true;
      stored.reflected = false;
    } else {
      stored.record = { ...stored.record, status: event.status };
      if (event.status === "resolved") stored.resolvedBy = event.by.kind;
    }
  }

  private load(): Promise<void> {
    this.loading ??= this.readFiles().catch((error: unknown) => {
      this.loading = null;
      throw error;
    });
    return this.loading;
  }

  private async readFiles(): Promise<void> {
    await this.prune(new Date());
    const names = await fs.readdir(this.dir).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    const oldest = day(new Date(Date.now() - RETENTION_DAYS * DAY_MS));
    for (const name of names.sort()) {
      const date = DAY_FILE.exec(name)?.[1];
      if (!date || date < oldest) continue;
      const file = path.join(this.dir, name);
      const text = await fs.readFile(file, "utf8");
      // A write torn by a crash must not swallow the next appended line.
      if (text && !text.endsWith("\n") && isPrimaryInstance()) await fs.appendFile(file, "\n");
      for (const [i, line] of text.split("\n").entries()) {
        if (!line.trim()) continue;
        try {
          this.apply(EventSchema.parse(JSON.parse(line)));
        } catch {
          this.logger.warn(`skipped a corrupt line ${i + 1} of ${name}`);
        }
      }
    }
  }

  /** Once a day: delete day files past the retention and forget their records. */
  private async prune(now: Date): Promise<void> {
    if (this.prunedOn === day(now)) return;
    this.prunedOn = day(now);
    const cutoff = new Date(now.getTime() - RETENTION_DAYS * DAY_MS);
    for (const [id, { record }] of this.records) {
      if (record.createdAt < cutoff.toISOString()) this.records.delete(id);
    }
    for (const [key, read] of this.reads) {
      if (!this.records.has(read.recordId)) this.reads.delete(key);
    }
    if (!isPrimaryInstance()) return;
    const names = await fs.readdir(this.dir).catch(() => []);
    for (const name of names) {
      const date = DAY_FILE.exec(name)?.[1];
      if (date && date < day(cutoff)) await fs.rm(path.join(this.dir, name), { force: true });
    }
  }
}
