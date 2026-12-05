import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type ChatTurnRecord, ChatTurnStore, processFingerprint } from "./chat-turn.store";

let dir: string;
let store: ChatTurnStore;

function record(over: Partial<ChatTurnRecord> = {}): ChatTurnRecord {
  return {
    turnId: "t1",
    conversationId: "c1",
    engine: "claude",
    profile: "interactive",
    pid: process.pid,
    pidFingerprint: "fp",
    startedAt: "2026-12-05T10:00:00.000Z",
    outputFile: "/x/t1.out",
    mcpToken: "tok",
    secretFiles: [],
    status: "running",
    ...over,
  } as ChatTurnRecord;
}

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "turn-store-"));
  store = new ChatTurnStore(dir);
});
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

describe("ChatTurnStore", () => {
  it("round-trips create/get/list/update", async () => {
    await store.create(record());
    await store.create(record({ turnId: "t2" }));
    expect(await store.get("t1")).toEqual(record());
    expect(await store.get("nope")).toBeNull();
    expect((await store.list()).map((r) => r.turnId).sort()).toEqual(["t1", "t2"]);
    const updated = await store.update("t1", { status: "settled", outcome: "done" });
    expect(updated?.status).toBe("settled");
    expect((await store.get("t1"))?.outcome).toBe("done");
    expect(await store.update("nope", { status: "settled" })).toBeNull();
  });

  it("writes the record with mode 0600", async () => {
    await store.create(record());
    const st = await fs.stat(path.join(dir, "turns", "t1.json"));
    expect(st.mode & 0o777).toBe(0o600);
  });

  it("remove deletes record and .out", async () => {
    await store.create(record());
    await fs.writeFile(store.outputPath("t1"), "x");
    await store.remove("t1");
    expect(await store.get("t1")).toBeNull();
    await expect(fs.stat(store.outputPath("t1"))).rejects.toThrow();
    await expect(store.remove("t1")).resolves.toBeUndefined();
  });

  it("isLive: dead pid false, wrong fingerprint false, real fingerprint true", async () => {
    const fp = await processFingerprint(process.pid);
    expect(fp).toBeTruthy();
    expect(await store.isLive(record({ pidFingerprint: fp! }))).toBe(true);
    expect(await store.isLive(record({ pidFingerprint: "Thu Jan  1 00:00:00 1970" }))).toBe(false);
    expect(await store.isLive(record({ pid: 2 ** 22 + 12345, pidFingerprint: fp! }))).toBe(false);
  });

  it("serialises concurrent updates of different fields", async () => {
    await store.create(record());
    await Promise.all([
      store.update("t1", { eventServerPid: 42 }),
      store.update("t1", { status: "settled", outcome: "done" }),
      store.update("t1", { cwd: "/w" }),
    ]);
    const r = await store.get("t1");
    expect(r).toMatchObject({ eventServerPid: 42, status: "settled", outcome: "done", cwd: "/w" });
  });
});

describe("ChatTurnStore.liveness", () => {
  it("alive for this process, dead for a gone pid or a different start time, unknown when ps fails", async () => {
    const fp = (await processFingerprint(process.pid)) ?? "";
    expect(await store.liveness(record({ pidFingerprint: fp }))).toBe("alive");
    expect(await store.liveness(record({ pidFingerprint: "other" }))).toBe("dead");
    expect(await store.liveness(record({ pid: 2_000_000_001 }))).toBe("dead");
    const failing = store as unknown as { readFingerprint: () => Promise<undefined> };
    const orig = failing.readFingerprint;
    failing.readFingerprint = () => Promise.resolve(undefined);
    expect(await store.liveness(record({ pidFingerprint: fp }))).toBe("unknown");
    expect(await store.isLive(record({ pidFingerprint: fp }))).toBe(false);
    failing.readFingerprint = orig;
  });
});
