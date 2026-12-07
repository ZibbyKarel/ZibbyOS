import { promises as fs } from "node:fs";
import * as path from "node:path";
import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  type AiEngine,
  type ChatConversationSummary,
  type ChatMessage,
  ChatMessageSchema,
  type ChatTranscript,
  type ChatTurnOutcome,
  type SendChatMessageBody,
} from "@zibby/contracts";
import {
  collisionResistantId,
  ensureDir,
  fileExists,
  safeJson,
  writeFileAtomic,
} from "../shared/file-storage";
import { deriveSessionStatus } from "./chat-session-state";
import type { ChatTurnProfile } from "./chat-turn-profile";
import type { AttachmentSetRefProvider } from "../tasks/attachment-set-ref-provider";

/** DI token for the directory holding per-conversation chat transcripts. */
export const CHAT_DIR = "CHAT_DIR";

/** Longest title a history row carries (the first operator turn, truncated). */
const TITLE_MAX = 80;

/** Directory (inside the chat dir) soft-deleted / cleared conversations are moved to. */
export const CHAT_TRASH_DIRNAME = ".trash";

/** Longest search-hit excerpt a history row carries (≈ — an ellipsis may add a char or two). */
const SNIPPET_MAX = 140;

/**
 * Strict conversation id: ids are `conv_<ms>_<hex>`, but tests/clients may use other
 * simple slugs. No dots, slashes or leading dashes — so an id can never traverse out of
 * the chat dir nor collide with `.trash` / `active.json`.
 */
const CONVERSATION_ID_RE = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,127}$/;

/** True when `id` is safe to splice into a file name under the chat dir. */
export function isValidConversationId(id: unknown): id is string {
  return typeof id === "string" && CONVERSATION_ID_RE.test(id);
}

function assertValidId(conversationId: string): void {
  if (!isValidConversationId(conversationId)) {
    throw new Error(`Invalid chat conversation id: ${JSON.stringify(conversationId)}`);
  }
}

function ignoreMissing(error: unknown): void {
  if ((error as NodeJS.ErrnoException | undefined)?.code !== "ENOENT") throw error;
}

/** Collapse all whitespace (incl. newlines) so titles/snippets are single-line. */
function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** ≈{@link SNIPPET_MAX}-char single-line excerpt of `text` centred on the first `needle` hit. */
function makeSnippet(text: string, needle: string): string {
  const flat = oneLine(text);
  const hit = Math.max(0, flat.toLowerCase().indexOf(needle));
  if (flat.length <= SNIPPET_MAX) return flat;
  let start = Math.max(0, hit - Math.floor((SNIPPET_MAX - needle.length) / 2));
  const end = Math.min(flat.length, start + SNIPPET_MAX);
  start = Math.max(0, end - SNIPPET_MAX);
  return `${start > 0 ? "…" : ""}${flat.slice(start, end)}${end < flat.length ? "…" : ""}`;
}

/** A message waiting behind the conversation's running turn (not in the transcript yet). */
export interface QueuedTurn {
  turnId: string;
  body: SendChatMessageBody;
  profile: ChatTurnProfile;
  at: string;
  /** todo-4: internal turn metadata (a run-watch continuation); never from the public body. */
  origin?: "run-watch";
  chain?: number;
}

/** Sidecar meta for one conversation: the threaded `claude` session id lives here. */
export interface ConversationMeta {
  conversationId: string;
  sessionId: string | null;
  /** A24 — the engine `sessionId` belongs to; absent = `claude` (meta from before engines). */
  sessionEngine?: AiEngine;
  /** Operator-chosen title (rename); absent = derived from the first operator turn. */
  title?: string;
  createdAt: string;
  updatedAt: string;
  /** Messages queued behind the running turn; absent = empty (meta from before the queue). */
  queue?: QueuedTurn[];
  /** After a stop / error nothing auto-sends until the operator resumes; absent = not held. */
  queueHeld?: boolean;
  /** The most recently started turn (also set when it ends). */
  lastTurnId?: string;
  /** How the last turn ended; absent while it runs (or when its end was never recorded). */
  lastOutcome?: ChatTurnOutcome;
  /** The last turn the operator has viewed (`markSeen`). */
  lastSeenTurnId?: string;
  /** ISO start of the running turn; cleared when it ends. */
  runningSince?: string;
  /** Created explicitly by "New chat": shown in the history even while it has no messages. */
  listed?: boolean;
}

/**
 * Files-are-the-source-of-truth persistence for chat. Each conversation is an
 * append-only `<id>.jsonl` of {@link ChatMessage}s (the durable transcript) plus a
 * `<id>.meta.json` sidecar holding the `claude` CLI `sessionId` threaded across
 * turns via `--resume`. `active.json` points at the single ongoing thread (MVP is
 * one conversation; the id seam is here so branches/threads can land later).
 *
 * Append uses O_APPEND single writes (the activity-log precedent), never a
 * read-modify-rename, so concurrent turns can't clobber the transcript. Reads are
 * line-tolerant: a torn final line after a crash costs one message, not the thread.
 */
@Injectable()
export class ChatTranscriptStore implements AttachmentSetRefProvider {
  private readonly logger = new Logger(ChatTranscriptStore.name);
  /** Per-conversation tail of the meta write chain (see {@link updateMeta}). */
  private readonly metaLocks = new Map<string, Promise<unknown>>();

  constructor(@Inject(CHAT_DIR) private readonly dir: string) {}

  /**
   * D-020 — every attachment-set id a persisted chat message references (see
   * `ChatMessageSchema.attachmentSetId`), across every conversation, so the
   * scheduler's 24h orphan sweep (`TaskSchedulerService.sweepOrphanAttachmentSets`,
   * via `AttachmentSetRefsModule`) never deletes a set a chat turn still points at.
   * Never throws (both underlying reads already degrade to `[]`/`null` on failure).
   */
  async referencedSetIds(): Promise<string[]> {
    const ids = new Set<string>();
    for (const conversationId of await this.listConversationIds()) {
      const messages = await this.readMessages(conversationId);
      for (const message of messages) {
        if (message.attachmentSetId) ids.add(message.attachmentSetId);
      }
    }
    // A queued message (possibly held for days) keeps its attachment set alive too.
    for (const meta of await this.listSessionMetas()) {
      for (const entry of meta.queue ?? []) {
        if (entry.body.attachmentSetId) ids.add(entry.body.attachmentSetId);
      }
    }
    return [...ids];
  }

  /** Conversations with queued messages that are not held (boot drains these). */
  async drainableConversationIds(): Promise<string[]> {
    return (await this.listSessionMetas())
      .filter((m) => (m.queue?.length ?? 0) > 0 && !m.queueHeld)
      .map((m) => m.conversationId);
  }

  /** Is a message with this id already in the transcript? */
  async hasMessage(conversationId: string, messageId: string): Promise<boolean> {
    return (await this.readMessages(conversationId)).some((m) => m.id === messageId);
  }

  /** Every conversation's meta sidecar (no transcript reads) — the polled session list. */
  async listSessionMetas(): Promise<ConversationMeta[]> {
    const entries = await fs.readdir(this.dir).catch(() => [] as string[]);
    const out: ConversationMeta[] = [];
    for (const name of entries.filter((n) => n.endsWith(".meta.json"))) {
      const id = name.slice(0, -".meta.json".length);
      if (!isValidConversationId(id)) continue;
      const meta = await this.readMeta(id);
      if (meta) out.push({ ...meta, conversationId: id });
    }
    return out;
  }

  /**
   * Resolve the conversation to write to: an explicit id, else the active thread,
   * else a freshly created one (which becomes active). Always returns an id whose
   * meta sidecar exists.
   */
  async ensureConversation(conversationId?: string, now: Date = new Date()): Promise<string> {
    if (conversationId) {
      await this.ensureMeta(conversationId, now);
      return conversationId;
    }
    const active = await this.readActive();
    if (active) return active;
    const created = collisionResistantId("conv");
    await this.ensureMeta(created, now);
    await this.setActive(created);
    return created;
  }

  async appendMessage(conversationId: string, message: ChatMessage): Promise<void> {
    await ensureDir(this.dir);
    await fs.appendFile(this.fileFor(conversationId), `${JSON.stringify(message)}\n`, "utf8");
  }

  /**
   * Append unless a message with this id is already in the transcript — makes a
   * durable turn's settle idempotent when the API crashed between append and settle.
   * Returns whether it appended.
   */
  async appendMessageOnce(conversationId: string, message: ChatMessage): Promise<boolean> {
    const existing = await this.readMessages(conversationId);
    if (existing.some((m) => m.id === message.id)) return false;
    await this.appendMessage(conversationId, message);
    return true;
  }

  async readTranscript(conversationId: string): Promise<ChatTranscript> {
    const meta = await this.readMeta(conversationId);
    return {
      conversationId,
      sessionId: meta?.sessionId ?? null,
      ...(meta?.sessionEngine ? { sessionEngine: meta.sessionEngine } : {}),
      messages: await this.readMessages(conversationId),
    };
  }

  async getSessionId(conversationId: string): Promise<string | null> {
    return (await this.getSession(conversationId)).sessionId;
  }

  /** The threaded session id and the engine it belongs to (`claude` when unrecorded). */
  async getSession(
    conversationId: string,
  ): Promise<{ sessionId: string | null; engine: AiEngine }> {
    const meta = await this.readMeta(conversationId);
    return { sessionId: meta?.sessionId ?? null, engine: meta?.sessionEngine ?? "claude" };
  }

  async setSessionId(
    conversationId: string,
    sessionId: string,
    now: Date = new Date(),
    engine: AiEngine = "claude",
  ): Promise<void> {
    await this.updateMeta(
      conversationId,
      (meta) => ({ ...meta, sessionId, sessionEngine: engine, updatedAt: now.toISOString() }),
      now,
    );
  }

  /**
   * Drop the threaded CLI session (the next turn starts fresh, no `--resume`) and mark
   * the cut in the transcript with a `clear` divider. Title and queue stay; the
   * messages stay. Idempotent in effect (a second call adds a second divider).
   */
  async resetSession(conversationId: string, now: Date = new Date()): Promise<void> {
    await this.updateMeta(
      conversationId,
      (meta) => {
        const next = { ...meta, sessionId: null, updatedAt: now.toISOString() };
        delete next.sessionEngine;
        return next;
      },
      now,
    );
    await this.appendMessage(conversationId, {
      id: collisionResistantId("div"),
      role: "assistant",
      text: "",
      at: now.toISOString(),
      divider: { kind: "clear" },
    });
  }

  /**
   * Read-modify-write of a conversation's meta, serialised per conversation (a promise
   * chain), so concurrent writers — session id, rename, queue — never lose each other's
   * update. A missing meta starts from a fresh one; returning the input unchanged writes nothing. Every meta writer goes through here.
   */
  async updateMeta(
    conversationId: string,
    fn: (meta: ConversationMeta) => ConversationMeta,
    now: Date = new Date(),
  ): Promise<ConversationMeta> {
    const prev = this.metaLocks.get(conversationId) ?? Promise.resolve();
    const run = prev.then(async () => {
      const existing = await this.readMeta(conversationId);
      const meta = existing ?? this.freshMeta(conversationId, now);
      const next = fn(meta);
      // `fn` returning its input untouched is "nothing to change": skip the write.
      if (existing && next === existing) return next;
      await this.writeMeta(next);
      return next;
    });
    const tail = run.catch(() => undefined);
    this.metaLocks.set(conversationId, tail);
    void tail.then(() => {
      if (this.metaLocks.get(conversationId) === tail) this.metaLocks.delete(conversationId);
    });
    return run;
  }

  /** The queued messages and whether the queue is held (empty / not held when unrecorded). */
  async getQueue(conversationId: string): Promise<{ queue: QueuedTurn[]; held: boolean }> {
    await this.metaLocks.get(conversationId);
    const meta = await this.readMeta(conversationId);
    return { queue: meta?.queue ?? [], held: meta?.queueHeld ?? false };
  }

  /**
   * Past conversations for the history sidebar, newest first. Empty threads are
   * skipped; `q` keeps only threads whose title or some message's text contains it
   * (case-insensitive, whitespace-normalised) and adds a `snippet` of the first
   * matching message (omitted when only the title matched).
   */
  async listConversations(
    q?: string,
    isRunning: (conversationId: string) => boolean = () => false,
  ): Promise<ChatConversationSummary[]> {
    // ponytail: reads every transcript per call — fine for one operator's history,
    // add a summary index if it grows to thousands of threads.
    const needle = q ? oneLine(q).toLowerCase() : "";
    const out: ChatConversationSummary[] = [];
    for (const conversationId of await this.listConversationIds()) {
      const summary = await this.summarize(conversationId, needle, isRunning(conversationId));
      if (summary && (summary.messageCount > 0 || (await this.readMeta(conversationId))?.listed)) {
        out.push(summary);
      }
    }
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  /**
   * "New chat": persist an empty, listed conversation under the client-minted id so it shows
   * in the history straight away (and can be renamed). Idempotent; null for an invalid id.
   */
  async createConversation(
    conversationId: string,
    now: Date = new Date(),
  ): Promise<ChatConversationSummary | null> {
    if (!isValidConversationId(conversationId)) return null;
    await ensureDir(this.dir);
    if (!(await fileExists(this.fileFor(conversationId)))) {
      await fs.appendFile(this.fileFor(conversationId), "", "utf8");
    }
    await this.updateMeta(
      conversationId,
      (meta) => (meta.listed ? meta : { ...meta, listed: true }),
      now,
    );
    return this.summarize(conversationId);
  }

  /**
   * One history row. With a non-empty `needle`, returns null when nothing matches.
   * A conversation without messages yields `messageCount: 0` (callers decide to skip).
   */
  private async summarize(
    conversationId: string,
    needle = "",
    running = false,
  ): Promise<ChatConversationSummary | null> {
    const messages = await this.readMessages(conversationId);
    const meta = await this.readMeta(conversationId);
    const last = messages.at(-1);
    const first = messages.find((m) => m.role === "user") ?? messages[0];
    const derived = oneLine(first?.text ?? "");
    const title =
      meta?.title ?? (derived.length > TITLE_MAX ? `${derived.slice(0, TITLE_MAX - 1)}…` : derived);
    let snippet: string | undefined;
    if (needle) {
      const hit = messages.find((m) => oneLine(m.text).toLowerCase().includes(needle));
      if (hit) snippet = makeSnippet(hit.text, needle);
      else if (!title.toLowerCase().includes(needle)) return null;
    }
    return {
      conversationId,
      title,
      messageCount: messages.length,
      updatedAt: last?.at ?? meta?.updatedAt ?? new Date(0).toISOString(),
      ...(snippet !== undefined ? { snippet } : {}),
      status: deriveSessionStatus(meta ?? {}, running),
      ...(running && meta?.runningSince ? { runningSince: meta.runningSince } : {}),
      queuedCount: meta?.queue?.length ?? 0,
    };
  }

  /**
   * The operator viewed this session: its last turn counts as seen (not while it runs —
   * the turn is not over) and it becomes the active session. Null when unknown.
   */
  async markSeen(conversationId: string, running: boolean): Promise<ConversationMeta | null> {
    if (!(await this.conversationExists(conversationId))) return null;
    const meta = await this.updateMeta(conversationId, (old) =>
      running || !old.lastTurnId || old.lastSeenTurnId === old.lastTurnId
        ? old
        : { ...old, lastSeenTurnId: old.lastTurnId },
    );
    await this.setActive(conversationId);
    return meta;
  }

  /** Does this conversation have any file on disk (transcript or meta)? */
  async conversationExists(conversationId: string): Promise<boolean> {
    if (!isValidConversationId(conversationId)) return false;
    return (
      (await fileExists(this.fileFor(conversationId))) ||
      (await fileExists(this.metaFile(conversationId)))
    );
  }

  /** Set a custom title. Null when the conversation is unknown. */
  async renameConversation(
    conversationId: string,
    title: string,
    now: Date = new Date(),
    running = false,
  ): Promise<ChatConversationSummary | null> {
    if (!(await this.conversationExists(conversationId))) return null;
    await this.updateMeta(
      conversationId,
      (meta) => ({ ...meta, title: oneLine(title), updatedAt: now.toISOString() }),
      now,
    );
    return this.summarize(conversationId, "", running);
  }

  /**
   * Soft delete: MOVE every file of the conversation into `<dir>/.trash/<id>/` (never
   * unlink) and clear the active pointer if it pointed here. False when unknown.
   */
  async deleteConversation(conversationId: string, now: Date = new Date()): Promise<boolean> {
    if (!(await this.conversationExists(conversationId))) return false;
    const trash = await this.freshTrashDir(conversationId, now);
    for (const file of this.conversationFiles(conversationId)) {
      await fs.rename(file, path.join(trash, path.basename(file))).catch(ignoreMissing);
    }
    if ((await this.readActive()) === conversationId) {
      await fs.rm(this.activeFile(), { force: true });
    }
    return true;
  }

  /**
   * Snapshot the conversation into the trash (same layout as a delete, so
   * {@link restoreConversation} works), then empty it in place: no messages, no CLI
   * session (next turn starts fresh, no `--resume`), no custom title, distilled
   * counter reset. False when unknown.
   */
  async clearConversation(conversationId: string, now: Date = new Date()): Promise<boolean> {
    if (!(await this.conversationExists(conversationId))) return false;
    const trash = await this.freshTrashDir(conversationId, now);
    for (const file of this.conversationFiles(conversationId)) {
      await fs.copyFile(file, path.join(trash, path.basename(file))).catch(ignoreMissing);
    }
    await writeFileAtomic(this.fileFor(conversationId), "");
    await fs.rm(this.distilledFile(conversationId), { force: true });
    // The queue is the operator's typeahead, not conversation history: a clear keeps it.
    await this.updateMeta(
      conversationId,
      (old) => ({
        conversationId,
        sessionId: null,
        createdAt: old.createdAt,
        updatedAt: now.toISOString(),
        ...(old.queue?.length ? { queue: old.queue } : {}),
        ...(old.queueHeld ? { queueHeld: old.queueHeld } : {}),
      }),
      now,
    );
    return true;
  }

  /**
   * Bring back the trashed snapshot (after a delete or a clear; a clear's emptied files
   * are overwritten). Null when the trash holds nothing for this id.
   */
  async restoreConversation(conversationId: string): Promise<ChatConversationSummary | null> {
    if (!isValidConversationId(conversationId)) return null;
    const trash = this.trashDirFor(conversationId);
    const names = await fs.readdir(trash).catch(() => [] as string[]);
    const wanted = new Set(this.conversationFiles(conversationId).map((f) => path.basename(f)));
    const restorable = names.filter((n) => wanted.has(n));
    if (restorable.length === 0) return null;
    // Drop a distilled file the snapshot does not carry, so the counter matches the restored transcript.
    if (!restorable.includes(path.basename(this.distilledFile(conversationId)))) {
      await fs.rm(this.distilledFile(conversationId), { force: true });
    }
    for (const name of restorable) {
      await fs.rename(path.join(trash, name), path.join(this.dir, name));
    }
    await fs.rmdir(trash).catch(() => undefined);
    return this.summarize(conversationId);
  }

  private trashDirFor(conversationId: string): string {
    return path.join(this.dir, CHAT_TRASH_DIRNAME, conversationId);
  }

  /** Empty `.trash/<id>/`; an earlier snapshot is archived next to it, never overwritten. */
  private async freshTrashDir(conversationId: string, now: Date): Promise<string> {
    const trash = this.trashDirFor(conversationId);
    if (await fileExists(trash)) {
      await fs.rename(trash, `${trash}.${now.getTime()}`);
    }
    await ensureDir(trash);
    return trash;
  }

  /** The (possibly non-existent) files that make up one conversation. */
  private conversationFiles(conversationId: string): string[] {
    return [
      this.fileFor(conversationId),
      this.metaFile(conversationId),
      this.distilledFile(conversationId),
    ];
  }

  /** Every conversation id with a transcript on disk (newest intake order not implied). */
  async listConversationIds(): Promise<string[]> {
    const entries = await fs.readdir(this.dir).catch(() => [] as string[]);
    return entries
      .filter((name) => name.endsWith(".jsonl"))
      .map((name) => name.slice(0, -".jsonl".length))
      .filter(isValidConversationId);
  }

  /**
   * How many messages of this conversation have already been distilled. A chat thread
   * is long-lived (unlike a terminal run), so distillation is INCREMENTAL: the nightly
   * pass only feeds messages past this count, then advances it via {@link markDistilled}.
   */
  async distilledCount(conversationId: string): Promise<number> {
    const raw = await fs.readFile(this.distilledFile(conversationId), "utf8").catch(() => null);
    if (raw === null) return 0;
    const parsed = safeJson(raw);
    if (parsed && typeof parsed === "object" && "messageCount" in parsed) {
      const n = (parsed as { messageCount: unknown }).messageCount;
      return typeof n === "number" ? n : 0;
    }
    return 0;
  }

  /** Advance the distilled-through cursor to `messageCount` for this conversation. */
  async markDistilled(
    conversationId: string,
    messageCount: number,
    now: Date = new Date(),
  ): Promise<void> {
    await ensureDir(this.dir);
    await writeFileAtomic(
      this.distilledFile(conversationId),
      `${JSON.stringify({ distilledAt: now.toISOString(), messageCount })}\n`,
    );
  }

  /** The active (single ongoing) conversation, or null if none exists yet. */
  async readActive(): Promise<string | null> {
    const raw = await fs.readFile(this.activeFile(), "utf8").catch(() => null);
    if (raw === null) return null;
    const parsed = safeJson(raw);
    if (parsed && typeof parsed === "object" && "conversationId" in parsed) {
      const id = (parsed as { conversationId: unknown }).conversationId;
      return typeof id === "string" ? id : null;
    }
    return null;
  }

  private async setActive(conversationId: string): Promise<void> {
    await ensureDir(this.dir);
    await writeFileAtomic(this.activeFile(), `${JSON.stringify({ conversationId })}\n`);
  }

  private async ensureMeta(conversationId: string, now: Date): Promise<void> {
    if (await fileExists(this.metaFile(conversationId))) return;
    await this.updateMeta(conversationId, (meta) => meta, now);
  }

  private freshMeta(conversationId: string, now: Date): ConversationMeta {
    const iso = now.toISOString();
    return { conversationId, sessionId: null, createdAt: iso, updatedAt: iso };
  }

  private async readMeta(conversationId: string): Promise<ConversationMeta | null> {
    const raw = await fs.readFile(this.metaFile(conversationId), "utf8").catch(() => null);
    if (raw === null) return null;
    const parsed = safeJson(raw);
    return parsed && typeof parsed === "object" ? (parsed as ConversationMeta) : null;
  }

  private async writeMeta(meta: ConversationMeta): Promise<void> {
    await ensureDir(this.dir);
    await writeFileAtomic(this.metaFile(meta.conversationId), `${JSON.stringify(meta, null, 2)}\n`);
  }

  private async readMessages(conversationId: string): Promise<ChatMessage[]> {
    const raw = await fs.readFile(this.fileFor(conversationId), "utf8").catch(() => null);
    if (raw === null) return [];
    const out: ChatMessage[] = [];
    for (const line of raw.split("\n")) {
      if (line.trim().length === 0) continue;
      const parsed = ChatMessageSchema.safeParse(safeJson(line));
      if (parsed.success) out.push(parsed.data);
      else this.logger.warn(`skipped malformed chat line in ${conversationId}`);
    }
    return out;
  }

  /** Absolute path of a conversation's `<id>.jsonl` (handed to tasks as the full-context reference). */
  transcriptPath(conversationId: string): string {
    return path.resolve(this.fileFor(conversationId));
  }

  private fileFor(conversationId: string): string {
    assertValidId(conversationId);
    return path.join(this.dir, `${conversationId}.jsonl`);
  }

  private metaFile(conversationId: string): string {
    assertValidId(conversationId);
    return path.join(this.dir, `${conversationId}.meta.json`);
  }

  private distilledFile(conversationId: string): string {
    assertValidId(conversationId);
    return path.join(this.dir, `${conversationId}.distilled.json`);
  }

  private activeFile(): string {
    return path.join(this.dir, "active.json");
  }
}
