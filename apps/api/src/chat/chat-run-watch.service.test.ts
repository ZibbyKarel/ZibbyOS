import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { Logger } from "@nestjs/common";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ChatRunWatchService } from "./chat-run-watch.service";
import { ChatRunWatchStore } from "./chat-run-watch.store";
import { resetInstanceRoleForTest } from "../shared/instance-role";

type Listener = (run: Record<string, unknown>) => void;

async function setup(opts: { runs?: Record<string, string>; sendRejects?: boolean } = {}) {
  const runs: Record<string, string> = { run1: "running", ...opts.runs };
  const listeners: Listener[] = [];
  const unsub = vi.fn();
  const agentRunner = {
    get: (id: string) => {
      if (!(id in runs)) throw new Error("nope");
      return { runId: id, status: runs[id] };
    },
    onRunStatus: (l: Listener) => (listeners.push(l), unsub),
  };
  const none = {
    get: () => {
      throw new Error("nope");
    },
    onRunStatus: () => unsub,
  };
  const sendMessage = opts.sendRejects
    ? vi.fn().mockRejectedValue(new Error("gone"))
    : vi.fn().mockResolvedValue({ conversationId: "c1", turnId: "t" });
  const store = new ChatRunWatchStore(await mkdtemp(path.join(tmpdir(), "rw-")));
  const svc = new ChatRunWatchService(
    store,
    { sendMessage } as never,
    agentRunner as never,
    none as never,
    none as never,
  );
  const emit = (runId: string, status: string) => {
    runs[runId] = status;
    for (const l of listeners) l({ runId, status });
  };
  return { svc, store, sendMessage, emit, listeners, unsub, runs };
}

const input = { conversationId: "c1", runRef: "run1", then: "shrň to", chain: 1 };
const flush = () => new Promise((r) => setTimeout(r, 20));

describe("ChatRunWatchService", () => {
  beforeEach(() => resetInstanceRoleForTest());

  it("a terminal status resumes the chat once (remote profile, run-watch origin), even on a duplicate event", async () => {
    const { svc, sendMessage, emit } = await setup();
    svc.onModuleInit();
    expect(await svc.watch(input)).toEqual({ ok: true, firedNow: false });
    emit("run1", "running");
    await flush();
    expect(sendMessage).not.toHaveBeenCalled();
    emit("run1", "done");
    emit("run1", "done");
    await flush();
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    expect(sendMessage).toHaveBeenCalledWith(
      { conversationId: "c1", text: "Běh run1 doběhl se stavem done. Pokračuj: shrň to" },
      expect.any(Date),
      "remote",
      { origin: "run-watch", chain: 1 },
    );
  });

  it("fires immediately when the run is already terminal and leaves no watch", async () => {
    const { svc, store, sendMessage } = await setup({ runs: { run1: "error" } });
    expect(await svc.watch(input)).toEqual({ ok: true, firedNow: true });
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    expect(await store.pending()).toEqual([]);
  });

  it("refuses an unknown run, the 6th watch, chain 3 and over-long text", async () => {
    const { svc, store } = await setup();
    expect((await svc.watch({ ...input, runRef: "nope" })).ok).toBe(false);
    for (let i = 0; i < 5; i++) expect((await svc.watch(input)).ok).toBe(true);
    expect((await svc.watch(input)).ok).toBe(false);
    expect((await svc.watch({ ...input, conversationId: "c2", chain: 3 })).ok).toBe(false);
    expect((await svc.watch({ ...input, conversationId: "c2", then: "x".repeat(2001) })).ok).toBe(
      false,
    );
    expect(await store.pending()).toHaveLength(5);
  });

  it("boot sweep fires a pending watch whose run ended while the API was down", async () => {
    const { svc, store, sendMessage, runs } = await setup();
    await store.add({ conversationId: "c1", runRef: "run1", then: "t", chain: 2 });
    runs.run1 = "interrupted";
    svc.onModuleInit();
    await svc.onApplicationBootstrap();
    await flush();
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    expect(sendMessage.mock.calls[0]?.[3]).toEqual({ origin: "run-watch", chain: 2 });
    expect(await store.pending()).toEqual([]);
  });

  it("a failing sendMessage is logged, not thrown, and the watch is gone", async () => {
    const { svc, store, emit } = await setup({ sendRejects: true });
    const logged = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    svc.onModuleInit();
    await svc.watch(input);
    emit("run1", "done");
    await flush();
    expect(await store.pending()).toEqual([]);
    expect(logged).toHaveBeenCalledWith(expect.stringContaining("continuation of c1 failed"));
    logged.mockRestore();
  });

  it("boot sweep drops a watch whose run no longer exists and sends nothing", async () => {
    const { svc, store, sendMessage, runs } = await setup();
    await store.add({ conversationId: "c1", runRef: "run1", then: "t", chain: 1 });
    delete runs.run1;
    await svc.onApplicationBootstrap();
    await flush();
    expect(sendMessage).not.toHaveBeenCalled();
    expect(await store.pending()).toEqual([]);
  });

  it("the sweep runs on application bootstrap, not on module init", async () => {
    const { svc, store, sendMessage, runs } = await setup();
    await store.add({ conversationId: "c1", runRef: "run1", then: "t", chain: 1 });
    runs.run1 = "done";
    svc.onModuleInit();
    await flush();
    expect(sendMessage).not.toHaveBeenCalled();
    await svc.onApplicationBootstrap();
    await flush();
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
  });

  it("refuses an empty conversationId and stores nothing", async () => {
    const { svc, store } = await setup();
    expect((await svc.watch({ ...input, conversationId: "" })).ok).toBe(false);
    expect(await store.pending()).toEqual([]);
  });

  it("fires when the run ends between the lookup and the add", async () => {
    const { svc, store, sendMessage, runs } = await setup();
    const add = store.add.bind(store);
    vi.spyOn(store, "add").mockImplementation(async (w) => {
      const added = await add(w);
      runs.run1 = "done";
      return added;
    });
    expect(await svc.watch(input)).toEqual({ ok: true, firedNow: false });
    await flush();
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    expect(await store.pending()).toEqual([]);
  });

  it("a secondary instance does not subscribe or fire", async () => {
    process.env.ZIBBY_ROLE = "secondary";
    try {
      const { initInstanceRole } = await import("../shared/instance-role");
      initInstanceRole({ port: 0 });
      const { svc, store, sendMessage, listeners } = await setup();
      await store.add({ conversationId: "c1", runRef: "run1", then: "t", chain: 1 });
      svc.onModuleInit();
      await svc.onApplicationBootstrap();
      expect(listeners).toHaveLength(0);
      expect(sendMessage).not.toHaveBeenCalled();
    } finally {
      delete process.env.ZIBBY_ROLE;
      resetInstanceRoleForTest();
    }
  });

  it("watch() on a secondary instance is refused and stores nothing", async () => {
    process.env.ZIBBY_ROLE = "secondary";
    try {
      const { initInstanceRole } = await import("../shared/instance-role");
      initInstanceRole({ port: 0 });
      const { svc, store } = await setup();
      expect((await svc.watch(input)).ok).toBe(false);
      expect(await store.pending()).toEqual([]);
    } finally {
      delete process.env.ZIBBY_ROLE;
      resetInstanceRoleForTest();
    }
  });
});
