import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { BlackboardRecord } from "@zibby/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BlackboardStore } from "./blackboard.store";

const NOW = new Date("2027-01-02T10:00:00.000Z");
const later = (hours: number): string => new Date(NOW.getTime() + hours * 3_600_000).toISOString();

const record = (over: Partial<BlackboardRecord> = {}): BlackboardRecord => ({
  id: "bb_q",
  type: "question",
  title: "Is the endpoint alive?",
  body: "Which URL?",
  threadId: "bb_q",
  projectId: "alpha",
  domain: "work",
  author: { kind: "agent", runId: "wf_1", agentId: "tester" },
  status: "open",
  createdAt: NOW.toISOString(),
  expiresAt: later(24),
  ...over,
});

const answer = record({
  id: "bb_a",
  type: "answer",
  threadId: "bb_q",
  replyTo: "bb_q",
  author: { kind: "operator" },
});

describe("BlackboardStore", () => {
  let dir: string;
  let store: BlackboardStore;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    dir = await mkdtemp(path.join(os.tmpdir(), "bb-"));
    store = new BlackboardStore(dir);
  });

  afterEach(async () => {
    store.onModuleDestroy();
    vi.useRealTimers();
    await rm(dir, { recursive: true, force: true });
  });

  it("folds posts, reads, status and pins, and rebuilds the same state from disk", async () => {
    await store.post(record());
    await store.post(answer);
    await store.setStatus("bb_q", "answered", { kind: "operator" });
    await store.logRead({ runId: "wf_2" }, ["bb_a"], "board_read");
    await store.logRead({ runId: "wf_2" }, ["bb_a"], "recall_memory");
    await store.logRead({ runId: "wf_1" }, ["bb_q"], "board_read");
    await store.pin("bb_a", { kind: "operator" });

    const again = new BlackboardStore(dir);
    for (const source of [store, again]) {
      const byId = new Map((await source.list()).map((r) => [r.id, r]));
      expect(byId.get("bb_q")).toMatchObject({ status: "answered", replies: 1, readers: 0 });
      expect(byId.get("bb_a")).toMatchObject({ readers: 1, pinned: true });
      expect(await source.readsOf(new Set(["bb_a"]))).toHaveLength(1);
    }
    again.onModuleDestroy();
  });

  it("signals changes at most once a second, with a trailing signal", async () => {
    const listener = vi.fn();
    store.onChange(listener);
    await store.post(record());
    await store.post(answer);
    await store.pin("bb_a", { kind: "operator" });
    expect(listener).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(listener).toHaveBeenCalledTimes(2), { timeout: 2000 });
  });

  it("expires an open record on read, not a resolved one", async () => {
    await store.post(record());
    await store.post(record({ id: "bb_r", threadId: "bb_r" }));
    await store.setStatus("bb_r", "resolved", { kind: "operator" });
    vi.setSystemTime(new Date(later(25)));
    expect((await store.get("bb_q"))?.status).toBe("expired");
    expect((await store.get("bb_r"))?.status).toBe("resolved");
  });

  it("skips a corrupt line and keeps appending after a torn write", async () => {
    const file = path.join(dir, "events-2027-01-02.jsonl");
    await writeFile(
      file,
      `not json\n${JSON.stringify({ kind: "posted", at: NOW.toISOString(), record: record() })}\n{"kind":"pos`,
    );
    expect((await store.list()).map((r) => r.id)).toEqual(["bb_q"]);
    await store.post(answer);
    const again = new BlackboardStore(dir);
    expect(await again.list()).toHaveLength(2);
    expect(await readFile(file, "utf8")).toContain('{"kind":"pos\n');
    again.onModuleDestroy();
  });

  it("deletes day files older than the retention", async () => {
    await writeFile(path.join(dir, "events-2026-11-01.jsonl"), "");
    await writeFile(path.join(dir, "events-2026-12-20.jsonl"), "");
    await store.list();
    expect(await readdir(dir)).toEqual(["events-2026-12-20.jsonl"]);
  });

  it("resolves the open working records of a finished run only", async () => {
    await store.post(record({ id: "bb_w", threadId: "bb_w", type: "working" }));
    await store.post(record());
    await store.finishRun((id) => id === "wf_1");
    expect((await store.get("bb_w"))?.status).toBe("resolved");
    expect((await store.get("bb_q"))?.status).toBe("open");
  });

  it("releases a waiter on an answer, a timeout, an abort and destroy", async () => {
    await store.post(record());
    expect(await store.waitForAnswer("bb_q", 10)).toBeNull();

    const aborted = new AbortController();
    const onAbort = store.waitForAnswer("bb_q", 60_000, aborted.signal);
    aborted.abort();
    expect(await onAbort).toBeNull();

    const waiting = store.waitForAnswer("bb_q", 60_000);
    await store.post(answer);
    expect((await waiting)?.id).toBe("bb_a");

    await store.post(record({ id: "bb_x", threadId: "bb_x" }));
    const onDestroy = store.waitForAnswer("bb_x", 60_000);
    setTimeout(() => store.onModuleDestroy(), 5);
    expect(await onDestroy).toBeNull();
  });
});
