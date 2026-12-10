import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AutopilotService } from "../autopilot/autopilot.service";
import { type BrokerAction, BrokerRefusedError, BrokerService } from "./broker.service";
import { ReceiptLogService } from "./receipt-log.service";

const action: BrokerAction = {
  verb: "git.push",
  target: "origin feat/x",
  summary: "push the work branch",
  actor: "zibby",
};

describe("ReceiptLogService + BrokerService", () => {
  let dir: string;
  let receipts: ReceiptLogService;
  let paused: boolean;
  let broker: BrokerService;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "receipts-"));
    receipts = new ReceiptLogService(dir);
    paused = false;
    broker = new BrokerService(receipts, { isPaused: () => paused } as AutopilotService);
  });
  afterEach(() => fs.rm(dir, { recursive: true, force: true }));

  const monthFile = async () => path.join(dir, (await fs.readdir(dir)).sort()[0]!);

  it("chains receipts across months and verifies", async () => {
    await receipts.append({ ...action, actionId: "a", phase: "intent" }, new Date("2026-01-31"));
    await receipts.append({ ...action, actionId: "a", phase: "done" }, new Date("2026-02-01"));
    const [newest, oldest] = await receipts.list();
    expect([oldest?.seq, newest?.seq]).toEqual([1, 2]);
    expect(newest?.prevHash).toBe(oldest?.hash);
    expect((await fs.readdir(dir)).sort()).toEqual(["2026-01.jsonl", "2026-02.jsonl"]);
    expect(await receipts.verify()).toEqual({ ok: true, count: 2, garbageLines: 0 });
  });

  it("serializes concurrent appends into one chain", async () => {
    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        receipts.append({ ...action, actionId: `a${i}`, phase: "intent" }),
      ),
    );
    expect(await receipts.verify()).toMatchObject({ ok: true, count: 20 });
  });

  it("detects an edited receipt", async () => {
    await receipts.append({ ...action, actionId: "a", phase: "intent" });
    await receipts.append({ ...action, actionId: "a", phase: "done" });
    const file = await monthFile();
    await fs.writeFile(file, (await fs.readFile(file, "utf8")).replace("feat/x", "main"));
    expect(await receipts.verify()).toMatchObject({
      ok: false,
      brokenAt: { line: 1, reason: "hash does not match" },
    });
  });

  it("detects a removed receipt", async () => {
    for (const id of ["a", "b", "c"]) {
      await receipts.append({ ...action, actionId: id, phase: "intent" });
    }
    const file = await monthFile();
    const lines = (await fs.readFile(file, "utf8")).split("\n");
    await fs.writeFile(file, [lines[0], lines[2], ""].join("\n"));
    expect(await receipts.verify()).toMatchObject({ ok: false, count: 1, brokenAt: { line: 2 } });
  });

  it("keeps the chain after a torn write", async () => {
    await receipts.append({ ...action, actionId: "a", phase: "intent" });
    await fs.appendFile(await monthFile(), '{"id":"rcp-torn","se');
    await receipts.append({ ...action, actionId: "b", phase: "intent" });
    expect(await receipts.verify()).toEqual({ ok: true, count: 2, garbageLines: 1 });
  });

  it("writes intent then done, with the refined target and undo", async () => {
    const result = await broker.perform(
      action,
      async () => "https://example.test/pr/1",
      (url) => ({ target: url, undo: "close the PR" }),
    );
    expect(result).toBe("https://example.test/pr/1");
    const [done, intent] = await receipts.list();
    expect(intent).toMatchObject({ phase: "intent", target: "origin feat/x", seq: 1 });
    expect(done).toMatchObject({
      phase: "done",
      target: "https://example.test/pr/1",
      undo: "close the PR",
      actionId: intent?.actionId,
    });
  });

  it("records a failed action and rethrows", async () => {
    await expect(
      broker.perform(action, async () => {
        throw new Error("remote rejected");
      }),
    ).rejects.toThrow("remote rejected");
    expect((await receipts.list())[0]).toMatchObject({ phase: "failed", error: "remote rejected" });
  });

  it("refuses while paused, with a receipt, and never runs the action", async () => {
    paused = true;
    const act = vi.fn(async () => 1);
    await expect(broker.perform(action, act)).rejects.toBeInstanceOf(BrokerRefusedError);
    expect(act).not.toHaveBeenCalled();
    expect(await receipts.list()).toMatchObject([{ phase: "refused", error: "ZIBBY is paused" }]);
  });

  it("lets the operator act while paused", async () => {
    paused = true;
    await expect(broker.perform({ ...action, actor: "operator" }, async () => 1)).resolves.toBe(1);
  });

  it("refuses when the intent receipt cannot be written: no receipt, no action", async () => {
    await fs.rm(dir, { recursive: true });
    await fs.writeFile(dir, "not a directory");
    const act = vi.fn(async () => 1);
    await expect(broker.perform(action, act)).rejects.toBeInstanceOf(BrokerRefusedError);
    expect(act).not.toHaveBeenCalled();
  });
});
