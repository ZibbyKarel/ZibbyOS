import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultCloneRoot, resolveGeneratedDir } from "../shared/data-dir";
import { MachineConfigStore } from "./machine-config.store";

const DEFAULTS = { cloneRoot: defaultCloneRoot(), generatedRoot: resolveGeneratedDir() };
/** Every write pins the instance id (todo-38), so a written config always carries one. */
const WRITTEN = { ...DEFAULTS, instanceId: expect.any(String) as string };

describe("MachineConfigStore (Phase 76 — per-machine, gitignored config)", () => {
  let dir: string;
  let file: string;
  let store: MachineConfigStore;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "machine-config-"));
    file = path.join(dir, "config.json");
    store = new MachineConfigStore(file);
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("reads the computed default cloneRoot when the file is absent", async () => {
    const config = await store.read();
    expect(config).toEqual(DEFAULTS);
  });

  it("reads the default when the file contains garbage JSON", async () => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, "not json", "utf8");
    expect(await store.read()).toEqual(DEFAULTS);
  });

  it("reads the default when the file fails schema validation", async () => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, JSON.stringify({ cloneRoot: "" }), "utf8");
    expect(await store.read()).toEqual(DEFAULTS);
  });

  it("write→read round-trips a patched cloneRoot", async () => {
    const written = await store.write({ cloneRoot: "/Users/op/Projects" });
    expect(written).toEqual({ ...WRITTEN, cloneRoot: "/Users/op/Projects" });
    expect(await store.read()).toEqual({ ...WRITTEN, cloneRoot: "/Users/op/Projects" });
  });

  it("write creates the parent directory and persists atomically (no leftover .tmp file)", async () => {
    await store.write({ cloneRoot: "/tmp/clones" });
    const entries = await fs.readdir(dir);
    expect(entries).toEqual(["config.json"]);
    const raw = await fs.readFile(file, "utf8");
    expect(JSON.parse(raw)).toEqual({ ...WRITTEN, cloneRoot: "/tmp/clones" });
  });

  it("write merges a patch over the current config rather than replacing wholesale", async () => {
    await store.write({ cloneRoot: "/first" });
    // An empty patch is a no-op merge — the current value survives.
    const merged = await store.write({});
    expect(merged).toEqual({ ...WRITTEN, cloneRoot: "/first" });
  });

  it("keeps cloneRoot from a legacy file and defaults the newer generatedRoot", async () => {
    await fs.writeFile(file, JSON.stringify({ cloneRoot: "/legacy" }), "utf8");
    expect(await store.read()).toEqual({ ...DEFAULTS, cloneRoot: "/legacy" });
  });

  it("persists and reads back a custom generatedRoot", async () => {
    await store.write({ generatedRoot: "/Volumes/out" });
    expect((await store.read()).generatedRoot).toBe("/Volumes/out");
  });

  it("persists vaultPath and removes it when the patch sets null", async () => {
    await store.write({ vaultPath: "~/Vault" });
    expect((await store.read()).vaultPath).toBe("~/Vault");
    const cleared = await store.write({ vaultPath: null });
    expect(cleared).toEqual(WRITTEN);
    expect(JSON.parse(await fs.readFile(file, "utf8"))).not.toHaveProperty("vaultPath");
  });

  describe("ensureInstanceId (todo-38)", () => {
    const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
    const onDisk = async (): Promise<unknown> => JSON.parse(await fs.readFile(file, "utf8"));

    it("generates a uuid once on a missing file and writes only that key (no computed defaults)", async () => {
      const id = await store.ensureInstanceId();
      expect(id).toMatch(UUID_RE);
      expect(await store.ensureInstanceId()).toBe(id);
      expect(await new MachineConfigStore(file).ensureInstanceId()).toBe(id);
      expect(await onDisk()).toEqual({ instanceId: id });
    });

    it("concurrent first calls share one id", async () => {
      const [a, b] = await Promise.all([store.ensureInstanceId(), store.ensureInstanceId()]);
      expect(a).toBe(b);
      expect(await onDisk()).toEqual({ instanceId: a });
    });

    it("keeps an existing file's keys and a name patch keeps the id", async () => {
      await fs.writeFile(file, JSON.stringify({ cloneRoot: "/legacy", name: "Kancelář" }), "utf8");
      const id = await store.ensureInstanceId();
      expect(await onDisk()).toEqual({ cloneRoot: "/legacy", name: "Kancelář", instanceId: id });
      await store.write({ name: "Domů" });
      expect(await store.read()).toMatchObject({ instanceId: id, name: "Domů" });
    });

    it("write() keeps the id even when read() falls back to defaults (invalid key on disk)", async () => {
      const id = "3f2b8c1e-4d5a-4b6c-8e9f-0a1b2c3d4e5f";
      await fs.writeFile(file, JSON.stringify({ instanceId: id, name: "x".repeat(65) }), "utf8");
      await store.write({ name: "Domů" });
      expect(await onDisk()).toMatchObject({ instanceId: id, name: "Domů" });
    });

    it("a write() that read before the first id lands still keeps the id on disk", async () => {
      // No ensureInstanceId has started yet; write and ensure race from a missing file.
      const [, id] = await Promise.all([store.write({ name: "Domů" }), store.ensureInstanceId()]);
      expect(await onDisk()).toMatchObject({ instanceId: id, name: "Domů" });
    });

    it("never overwrites a config file that is not valid JSON", async () => {
      const garbage = '{ "vaultPath": "~/Vault", "companies": ["acme"], ';
      await fs.writeFile(file, garbage, "utf8");
      await expect(store.ensureInstanceId()).rejects.toThrow(/not valid JSON/);
      expect(await fs.readFile(file, "utf8")).toBe(garbage);
    });
  });
});
