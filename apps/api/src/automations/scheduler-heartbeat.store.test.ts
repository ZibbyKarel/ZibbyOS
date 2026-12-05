import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SchedulerHeartbeatStore } from "./scheduler-heartbeat.store";

let dir: string;
let file: string;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "scheduler-heartbeat-"));
  file = path.join(dir, "nested", "scheduler-heartbeat.json");
});
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

describe("SchedulerHeartbeatStore", () => {
  it("reads null when there is no file", async () => {
    expect(await new SchedulerHeartbeatStore(file).read()).toBeNull();
  });

  it("round-trips a timestamp", async () => {
    const store = new SchedulerHeartbeatStore(file);
    const at = new Date("2026-12-05T10:00:30.000Z");
    await store.write(at);
    expect((await new SchedulerHeartbeatStore(file).read())?.toISOString()).toBe(at.toISOString());
  });

  it("reads null for a corrupt file", async () => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, "{not json");
    expect(await new SchedulerHeartbeatStore(file).read()).toBeNull();
    await fs.writeFile(file, JSON.stringify({ lastTickAt: "nope" }));
    expect(await new SchedulerHeartbeatStore(file).read()).toBeNull();
  });
});
