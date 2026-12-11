import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RegistryUsageStore } from "./registry-usage.store";

describe("RegistryUsageStore", () => {
  let dir: string;
  let file: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "registry-usage-"));
    file = path.join(dir, "nested", "hooks.json");
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("stamps `since` once and reports a zero line for an unused id", async () => {
    const store = new RegistryUsageStore(file);
    const first = await store.all();
    const again = await new RegistryUsageStore(file).all();
    expect(again.since).toBe(first.since);
    expect(RegistryUsageStore.of(again, "nope")).toEqual({ count: 0, since: first.since });
  });

  it("counts each id once per record, keeps `since`, moves lastUsedAt", async () => {
    const store = new RegistryUsageStore(file);
    const { since } = await store.all();
    await store.record(["a", "b", "a"]);
    await store.record(["a"]);
    const usage = await store.all();
    expect(usage.since).toBe(since);
    expect(usage.entries.a).toMatchObject({ count: 2, since });
    expect(usage.entries.b).toMatchObject({ count: 1, since });
    expect(typeof usage.entries.a?.lastUsedAt).toBe("string");
  });

  it("serializes concurrent records across instances (no lost update)", async () => {
    await Promise.all(Array.from({ length: 10 }, () => new RegistryUsageStore(file).record(["x"])));
    expect((await new RegistryUsageStore(file).all()).entries.x?.count).toBe(10);
  });

  it("removes an id's counter", async () => {
    const store = new RegistryUsageStore(file);
    await store.record(["gone", "kept"]);
    await store.remove("gone");
    const usage = await store.all();
    expect(usage.entries.gone).toBeUndefined();
    expect(usage.entries.kept?.count).toBe(1);
  });

  it("never throws when the file cannot be written", async () => {
    // A regular file where the parent dir should be: every write fails with ENOTDIR.
    const blocker = path.join(dir, "blocker");
    await fs.writeFile(blocker, "");
    const store = new RegistryUsageStore(path.join(blocker, "hooks.json"));
    await expect(store.record(["a"])).resolves.toBeUndefined();
    await expect(store.remove("a")).resolves.toBeUndefined();
    const usage = await store.all();
    expect(usage.entries).toEqual({});
  });
});
