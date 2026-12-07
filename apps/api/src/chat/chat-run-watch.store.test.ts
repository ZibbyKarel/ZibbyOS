import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { ChatRunWatchStore } from "./chat-run-watch.store";

const w = (conversationId: string, runRef: string) => ({
  conversationId,
  runRef,
  then: "go on",
  chain: 1,
});

describe("ChatRunWatchStore", () => {
  it("round-trips, counts per conversation and take removes (also across instances)", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "rw-"));
    const store = new ChatRunWatchStore(dir);
    const a = await store.add(w("c1", "run1"));
    await store.add(w("c1", "run2"));
    await store.add(w("c2", "run1"));
    expect(a.id).toBeTruthy();
    expect(a.createdAt).toBeTruthy();
    expect(await store.countFor("c1")).toBe(2);
    expect(await new ChatRunWatchStore(dir).pending()).toHaveLength(3);
    const taken = await store.take("run1");
    expect(taken.map((t) => t.conversationId).sort()).toEqual(["c1", "c2"]);
    expect(await store.take("run1")).toEqual([]);
    expect(await new ChatRunWatchStore(dir).pending()).toHaveLength(1);
  });

  it("a cold pending() racing take() yields each watch once and keeps the file consistent", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "rw-"));
    await new ChatRunWatchStore(dir).add(w("c1", "run1"));
    const cold = new ChatRunWatchStore(dir);
    const [pending, a, b] = await Promise.all([
      cold.pending(),
      cold.take("run1"),
      cold.take("run1"),
    ]);
    expect(pending).toHaveLength(1);
    expect(a.length + b.length).toBe(1);
    expect(await new ChatRunWatchStore(dir).pending()).toEqual([]);
  });

  it("overlapping adds all land on disk", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "rw-"));
    const store = new ChatRunWatchStore(dir);
    await Promise.all([1, 2, 3, 4].map((i) => store.add(w("c1", `run${i}`))));
    expect(await new ChatRunWatchStore(dir).pending()).toHaveLength(4);
  });
});
