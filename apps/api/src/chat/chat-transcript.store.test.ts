import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "@zibby/contracts";
import { deriveSessionStatus } from "./chat-session-state";
import {
  ChatTranscriptStore,
  type ConversationMeta,
  isValidConversationId,
} from "./chat-transcript.store";

const msg = (over: Partial<ChatMessage> = {}): ChatMessage => ({
  id: "m1",
  role: "user",
  text: "ahoj",
  at: "2026-06-23T10:00:00.000Z",
  ...over,
});

describe("ChatTranscriptStore", () => {
  let dir: string;
  let store: ChatTranscriptStore;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "zibby-chat-"));
    store = new ChatTranscriptStore(dir);
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("updateMeta serialises concurrent writers: 50 increments end at 50", async () => {
    const id = await store.ensureConversation("conv-lock");
    await Promise.all(
      Array.from({ length: 50 }, () =>
        store.updateMeta(id, (m) => ({
          ...m,
          title: String(Number(m.title ?? "0") + 1),
        })),
      ),
    );
    const raw = JSON.parse(await fs.readFile(path.join(dir, `${id}.meta.json`), "utf8"));
    expect(raw.title).toBe("50");
  });

  it("meta written before the queue existed reads as an empty, not-held queue", async () => {
    await fs.writeFile(
      path.join(dir, "conv-old.meta.json"),
      JSON.stringify({
        conversationId: "conv-old",
        sessionId: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      }),
    );
    expect(await store.getQueue("conv-old")).toEqual({ queue: [], held: false });
    expect(await store.getQueue("conv-missing")).toEqual({ queue: [], held: false });
  });

  it("clearConversation and setSessionId keep the queue", async () => {
    const id = await store.ensureConversation("conv-keep");
    const entry = {
      turnId: "t1",
      body: { text: "later" },
      profile: "interactive" as const,
      at: "2026-12-05T10:00:00.000Z",
    };
    await store.updateMeta(id, (m) => ({ ...m, queue: [entry], queueHeld: true }));
    await store.setSessionId(id, "sess");
    await store.clearConversation(id);
    expect(await store.getQueue(id)).toEqual({ queue: [entry], held: true });
  });

  it("resetSession drops the session, appends a clear divider, keeps title and queue", async () => {
    const id = await store.ensureConversation("conv-reset");
    const entry = {
      turnId: "t1",
      body: { text: "later" },
      profile: "interactive" as const,
      at: "2026-12-05T10:00:00.000Z",
    };
    await store.appendMessage(id, msg());
    await store.setSessionId(id, "sess", new Date(), "opencode");
    await store.updateMeta(id, (m) => ({ ...m, title: "Název", queue: [entry], queueHeld: true }));
    await store.resetSession(id);
    expect(await store.getSession(id)).toEqual({ sessionId: null, engine: "claude" });
    const transcript = await store.readTranscript(id);
    expect(transcript.messages).toHaveLength(2);
    expect(transcript.messages[1]).toMatchObject({
      role: "assistant",
      text: "",
      divider: { kind: "clear" },
    });
    expect(await store.getQueue(id)).toEqual({ queue: [entry], held: true });
    expect((await store.listConversations())[0]?.title).toBe("Název");
  });

  it("referencedSetIds also reports the attachment sets of queued messages", async () => {
    const id = await store.ensureConversation("conv-att");
    await store.appendMessage(id, msg({ attachmentSetId: "set-sent" }));
    const queued = (turnId: string, attachmentSetId?: string) => ({
      turnId,
      body: { text: "later", ...(attachmentSetId ? { attachmentSetId } : {}) },
      profile: "interactive" as const,
      at: "2026-12-05T10:00:00.000Z",
    });
    await store.updateMeta(id, (m) => ({
      ...m,
      queue: [queued("t1", "set-queued"), queued("t2")],
      queueHeld: true,
    }));
    // a conversation that only has a meta file (no transcript yet) counts as well
    await store.ensureConversation("conv-meta-only");
    await store.updateMeta("conv-meta-only", (m) => ({ ...m, queue: [queued("t3", "set-meta")] }));
    expect((await store.referencedSetIds()).sort()).toEqual(["set-meta", "set-queued", "set-sent"]);
  });

  it("drainableConversationIds lists non-held conversations with a queue", async () => {
    const entry = {
      turnId: "t1",
      body: { text: "x" },
      profile: "remote" as const,
      at: "2026-12-05T10:00:00.000Z",
    };
    for (const [id, queueHeld] of [
      ["conv-a", false],
      ["conv-b", true],
    ] as const) {
      await store.ensureConversation(id);
      await store.updateMeta(id, (m) => ({ ...m, queue: [entry], queueHeld }));
    }
    await store.ensureConversation("conv-c");
    expect(await store.drainableConversationIds()).toEqual(["conv-a"]);
  });

  it("appendMessageOnce appends a message id once and skips a repeat", async () => {
    const id = await store.ensureConversation("conv-once");
    expect(await store.appendMessageOnce(id, msg({ id: "asst_t1", role: "assistant" }))).toBe(true);
    expect(await store.appendMessageOnce(id, msg({ id: "asst_t1", role: "assistant" }))).toBe(
      false,
    );
    expect((await store.readTranscript(id)).messages.map((m) => m.id)).toEqual(["asst_t1"]);
  });

  it("creates and reuses the single active conversation when no id is given", async () => {
    const first = await store.ensureConversation();
    const second = await store.ensureConversation();
    expect(first).toBe(second);
    expect(await store.readActive()).toBe(first);
  });

  it("honors an explicit conversation id and creates its meta", async () => {
    const id = await store.ensureConversation("conv-explicit");
    expect(id).toBe("conv-explicit");
    // explicit ids do not hijack the active pointer
    expect(await store.readActive()).toBeNull();
  });

  it("createConversation lists an empty chat (idempotent, renamable) but clear unlists it", async () => {
    expect(await store.createConversation("../bad")).toBeNull();
    const created = await store.createConversation("conv-new");
    expect(created).toMatchObject({ conversationId: "conv-new", messageCount: 0 });
    await store.createConversation("conv-new");
    await store.createConversation("conv-new-2");
    expect((await store.listConversations()).map((c) => c.conversationId).sort()).toEqual([
      "conv-new",
      "conv-new-2",
    ]);
    const renamed = await store.renameConversation("conv-new", "Plán");
    expect(renamed?.title).toBe("Plán");
    await store.clearConversation("conv-new-2");
    expect((await store.listConversations()).map((c) => c.conversationId)).toEqual(["conv-new"]);
  });

  it("round-trips appended messages newest-last", async () => {
    const id = await store.ensureConversation("c1");
    await store.appendMessage(id, msg({ id: "u1", role: "user", text: "jak se máš?" }));
    await store.appendMessage(id, msg({ id: "a1", role: "assistant", text: "Skvěle. 🎩" }));
    const transcript = await store.readTranscript(id);
    expect(transcript.messages.map((m) => m.id)).toEqual(["u1", "a1"]);
    expect(transcript.messages[1]?.text).toBe("Skvěle. 🎩");
  });

  it("persists and reads back the threaded session id", async () => {
    const id = await store.ensureConversation("c2");
    expect(await store.getSessionId(id)).toBeNull();
    await store.setSessionId(id, "sess-xyz");
    expect(await store.getSessionId(id)).toBe("sess-xyz");
    expect((await store.readTranscript(id)).sessionId).toBe("sess-xyz");
  });

  it("skips malformed transcript lines without throwing", async () => {
    const id = await store.ensureConversation("c3");
    await store.appendMessage(id, msg({ id: "ok" }));
    await fs.appendFile(path.join(dir, "c3.jsonl"), "garbage not json\n", "utf8");
    await store.appendMessage(id, msg({ id: "ok2" }));
    const transcript = await store.readTranscript(id);
    expect(transcript.messages.map((m) => m.id)).toEqual(["ok", "ok2"]);
  });

  it("returns an empty transcript for an unknown conversation", async () => {
    const transcript = await store.readTranscript("missing");
    expect(transcript).toEqual({ conversationId: "missing", sessionId: null, messages: [] });
  });

  it("lists conversation ids from transcript files only", async () => {
    await store.ensureConversation("c-a");
    await store.appendMessage("c-a", msg());
    await store.ensureConversation("c-b");
    await store.appendMessage("c-b", msg());
    const ids = (await store.listConversationIds()).sort();
    // .meta.json / .distilled.json / active.json must not appear
    expect(ids).toEqual(["c-a", "c-b"]);
  });

  it("tracks the incremental distilled-through cursor", async () => {
    expect(await store.distilledCount("c1")).toBe(0);
    await store.markDistilled("c1", 3);
    expect(await store.distilledCount("c1")).toBe(3);
    await store.markDistilled("c1", 7);
    expect(await store.distilledCount("c1")).toBe(7);
  });

  describe("D-020 — AttachmentSetRefProvider", () => {
    it("returns no ids when nothing was ever attached", async () => {
      await store.ensureConversation("c-none");
      await store.appendMessage("c-none", msg());
      expect(await store.referencedSetIds()).toEqual([]);
    });

    it("collects a referenced attachmentSetId across conversations, deduplicated", async () => {
      await store.ensureConversation("c-a");
      await store.appendMessage(
        "c-a",
        msg({ attachmentSetId: "set_1", attachments: [{ name: "a.txt", size: 1 }] }),
      );
      await store.ensureConversation("c-b");
      await store.appendMessage("c-b", msg({ attachmentSetId: "set_1" }));
      await store.appendMessage("c-b", msg({ id: "m2", attachmentSetId: "set_2" }));

      expect((await store.referencedSetIds()).sort()).toEqual(["set_1", "set_2"]);
    });

    it("never throws when the chat dir doesn't exist yet", async () => {
      const empty = new ChatTranscriptStore(path.join(dir, "does-not-exist"));
      await expect(empty.referencedSetIds()).resolves.toEqual([]);
    });
  });

  it("lists non-empty conversations newest first, titled by the first user turn, filtered by q", async () => {
    await store.appendMessage("old", msg({ id: "a0", role: "assistant", text: "briefing" }));
    await store.appendMessage(
      "old",
      msg({ id: "u0", text: "Deploy  the\nAPI", at: "2026-06-23T10:01:00.000Z" }),
    );
    await store.appendMessage(
      "new",
      msg({ id: "u1", text: "faktura", at: "2026-06-24T09:00:00.000Z" }),
    );
    await store.ensureConversation("empty");

    const all = await store.listConversations();
    expect(all.map((c) => c.conversationId)).toEqual(["new", "old"]);
    expect(all[1]).toEqual({
      conversationId: "old",
      title: "Deploy the API",
      messageCount: 2,
      updatedAt: "2026-06-23T10:01:00.000Z",
      status: "done",
      queuedCount: 0,
    });
    expect((await store.listConversations("BRIEF")).map((c) => c.conversationId)).toEqual(["old"]);
  });

  describe("conversation management", () => {
    const trashOf = (id: string) => path.join(dir, ".trash", id);
    const seed = async (id: string, text = "ahoj světe") => {
      await store.ensureConversation(id);
      await store.appendMessage(id, msg({ id: `${id}-u`, text }));
      await store.setSessionId(id, "sess-1");
      await store.markDistilled(id, 1);
    };

    it("rejects path-traversal ids everywhere", async () => {
      for (const bad of ["../x", "a/b", "..", ".trash", "", "a.b", "-x"]) {
        expect(isValidConversationId(bad)).toBe(false);
        expect(await store.deleteConversation(bad)).toBe(false);
        expect(await store.clearConversation(bad)).toBe(false);
        expect(await store.restoreConversation(bad)).toBeNull();
        expect(await store.renameConversation(bad, "x")).toBeNull();
      }
      await expect(store.readTranscript("../x")).rejects.toThrow(/Invalid chat conversation id/);
      expect(isValidConversationId("conv_1731660000000_ab12cd")).toBe(true);
    });

    it("renames: the custom title wins in the list; unknown -> null", async () => {
      await seed("c1", "first turn");
      const renamed = await store.renameConversation("c1", "  Můj  název ");
      expect(renamed?.title).toBe("Můj název");
      expect((await store.listConversations())[0]?.title).toBe("Můj název");
      expect((await store.listConversations("Můj"))[0]?.snippet).toBeUndefined();
      expect(await store.renameConversation("nope", "x")).toBeNull();
    });

    it("soft-deletes into .trash, hides it everywhere, clears the active pointer", async () => {
      const active = await store.ensureConversation();
      await store.appendMessage(active, msg({ attachmentSetId: "set-1" }));
      await store.markDistilled(active, 1);
      expect(await store.deleteConversation(active)).toBe(true);

      expect(await store.readActive()).toBeNull();
      expect(await store.listConversations()).toEqual([]);
      expect(await store.listConversationIds()).toEqual([]);
      expect(await store.referencedSetIds()).toEqual([]);
      expect((await fs.readdir(trashOf(active))).sort()).toEqual(
        [`${active}.distilled.json`, `${active}.jsonl`, `${active}.meta.json`].sort(),
      );
      expect(await fs.readdir(dir)).toEqual([".trash"]);
      expect(await store.deleteConversation(active)).toBe(false);
    });

    it("restores a deleted conversation intact", async () => {
      await seed("c1");
      await store.deleteConversation("c1");
      const restored = await store.restoreConversation("c1");
      expect(restored).toMatchObject({ conversationId: "c1", messageCount: 1 });
      expect(await store.getSessionId("c1")).toBe("sess-1");
      expect(await store.distilledCount("c1")).toBe(1);
      expect((await store.listConversations()).map((c) => c.conversationId)).toEqual(["c1"]);
      expect(await store.restoreConversation("c1")).toBeNull();
    });

    it("clears in place (snapshot kept) and restore overwrites the emptied files", async () => {
      await seed("c1");
      await store.renameConversation("c1", "Titulek");
      expect(await store.clearConversation("c1")).toBe(true);

      const transcript = await store.readTranscript("c1");
      expect(transcript.messages).toEqual([]);
      expect(transcript.sessionId).toBeNull();
      expect(await store.distilledCount("c1")).toBe(0);
      expect(await store.listConversations()).toEqual([]);
      expect((await fs.readdir(trashOf("c1"))).length).toBe(3);

      const restored = await store.restoreConversation("c1");
      expect(restored).toMatchObject({ title: "Titulek", messageCount: 1 });
      expect(await store.getSessionId("c1")).toBe("sess-1");
      expect(await store.distilledCount("c1")).toBe(1);
    });

    it("keeps an older snapshot instead of overwriting it", async () => {
      await seed("c1", "one");
      await store.deleteConversation("c1");
      await seed("c1", "two");
      await store.deleteConversation("c1");
      const names = await fs.readdir(path.join(dir, ".trash"));
      expect(names.length).toBe(2);
      const restored = await store.restoreConversation("c1");
      expect(restored?.title).toBe("two");
    });

    it("adds a centred single-line snippet for message hits, none for title-only hits", async () => {
      const long = `${"a ".repeat(100)}NEEDLE\nmiddle ${"b ".repeat(100)}`;
      await store.appendMessage("c1", msg({ id: "u1", text: "faktura" }));
      await store.appendMessage("c1", msg({ id: "a1", role: "assistant", text: long }));
      const [hit] = await store.listConversations("needle");
      expect(hit?.snippet).toContain("NEEDLE middle");
      expect(hit?.snippet).not.toMatch(/\n/);
      expect(hit?.snippet?.length).toBeLessThanOrEqual(142);
      // title ("faktura") match is also a message match here -> snippet is the message text
      expect((await store.listConversations("faktura"))[0]?.snippet).toBe("faktura");
      expect(await store.listConversations("zzz")).toEqual([]);
      // no q -> no snippet
      expect((await store.listConversations())[0]).not.toHaveProperty("snippet");
    });

    it("title-only hit (custom title) has no snippet", async () => {
      await seed("c1", "obsah");
      await store.renameConversation("c1", "Rozpočet");
      const [hit] = await store.listConversations("rozpo");
      expect(hit?.conversationId).toBe("c1");
      expect(hit).not.toHaveProperty("snippet");
    });
  });

  describe("session status", () => {
    const settled = (id: string, outcome: "done" | "error" | "stopped" = "done") =>
      store.updateMeta(id, (m) => ({ ...m, lastTurnId: "t1", lastOutcome: outcome }));

    it("markSeen flips waiting to done, is idempotent and moves the active pointer", async () => {
      const a = await store.ensureConversation("conv-a");
      await store.ensureConversation("conv-b");
      await settled(a);
      const [before] = await store
        .listSessionMetas()
        .then((all) => all.filter((m) => m.conversationId === a));
      expect(deriveSessionStatus(before as ConversationMeta, false)).toBe("waiting");

      expect((await store.markSeen(a, false))?.lastSeenTurnId).toBe("t1");
      expect((await store.markSeen(a, false))?.lastSeenTurnId).toBe("t1");
      expect(await store.readActive()).toBe(a);
      const [after] = await store
        .listSessionMetas()
        .then((all) => all.filter((m) => m.conversationId === a));
      expect(deriveSessionStatus(after as ConversationMeta, false)).toBe("done");
    });

    it("markSeen does not mark a running session seen", async () => {
      const id = await store.ensureConversation("conv-run");
      await store.updateMeta(id, (m) => ({ ...m, lastTurnId: "t1" }));
      const meta = await store.markSeen(id, true);
      expect(meta?.lastSeenTurnId).toBeUndefined();
      expect(await store.readActive()).toBe(id);
    });

    it("markSeen of an unknown conversation is null and leaves the pointer alone", async () => {
      expect(await store.markSeen("conv-nope", false)).toBeNull();
      expect(await store.readActive()).toBeNull();
    });

    it("listSessionMetas never reads a transcript", async () => {
      const id = await store.ensureConversation("conv-quiet");
      await store.appendMessage(id, msg());
      const read = vi.spyOn(fs, "readFile");
      await store.listSessionMetas();
      const paths = read.mock.calls.map((c) => String(c[0]));
      read.mockRestore();
      expect(paths.length).toBeGreaterThan(0);
      expect(paths.filter((p) => p.endsWith(".jsonl"))).toEqual([]);
    });

    it("listConversations adds status, runningSince (running only) and queuedCount", async () => {
      const id = await store.ensureConversation("conv-row");
      await store.appendMessage(id, msg());
      await store.updateMeta(id, (m) => ({
        ...m,
        lastTurnId: "t1",
        lastOutcome: "done",
        runningSince: "2026-12-05T10:00:00.000Z",
        queue: [{ turnId: "q", body: { text: "x" }, profile: "interactive" as const, at: "now" }],
      }));
      const [idle] = await store.listConversations();
      expect(idle).toMatchObject({ status: "waiting", queuedCount: 1 });
      expect(idle).not.toHaveProperty("runningSince");
      const [running] = await store.listConversations(undefined, () => true);
      expect(running).toMatchObject({
        status: "running",
        runningSince: "2026-12-05T10:00:00.000Z",
      });
    });
  });
});
