import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_RECIPES_DIR,
  LEGACY_RECIPES_DIR,
  dataDir,
  defaultCloneRoot,
  installRoot,
  machineConfigFile,
  recipesDir,
  recipesPathError,
  resolveDataRoot,
  resolveGeneratedDir,
  resolveRecipesRoot,
  resolveUnderGeneratedRoot,
  resolveVaultDir,
  zibbyHome,
} from "./data-dir";

vi.mock("node:fs", async (orig) => {
  const actual = await orig<typeof import("node:fs")>();
  return { ...actual, statSync: vi.fn(actual.statSync) };
});

/**
 * Phase 12.5 — the data-root resolver is the single switch every file-backed
 * store follows. Under the test runner it MUST resolve to an explicit override
 * (the temp root pinned by `vitest.setup.ts`), never the live `<data>`
 * anchor, or a suite could read/write real data — the meta-circular hazard.
 */
describe("resolveDataRoot", () => {
  const original = process.env.ZIBBY_DATA_DIR;

  afterEach(() => {
    if (original === undefined) delete process.env.ZIBBY_DATA_DIR;
    else process.env.ZIBBY_DATA_DIR = original;
  });

  it("resolves ZIBBY_DATA_DIR (set globally under test) to an absolute path", () => {
    process.env.ZIBBY_DATA_DIR = "/tmp/zibby-root";
    expect(resolveDataRoot()).toBe("/tmp/zibby-root");
    expect(dataDir("loops", "runs")).toBe("/tmp/zibby-root/loops/runs");
  });

  it("refuses the live .zibby/data anchor under VITEST without an override", () => {
    // VITEST is set for the whole run; removing the override must trip the guard.
    delete process.env.ZIBBY_DATA_DIR;
    expect(process.env.VITEST).toBeTruthy();
    expect(() => resolveDataRoot()).toThrow(/refusing the live data root/);
  });
});

/**
 * Phase 76 — `installRoot`/`defaultCloneRoot` are pure path arithmetic on top of
 * `resolveDataRoot()`: two levels up is the repo root (parent of `.zibby`), one
 * more level up is the clone root (repo root's parent — a sibling location for
 * fresh project clones, not nested inside the ZIBBY repo).
 */
describe("installRoot / defaultCloneRoot", () => {
  const original = process.env.ZIBBY_DATA_DIR;

  afterEach(() => {
    if (original === undefined) delete process.env.ZIBBY_DATA_DIR;
    else process.env.ZIBBY_DATA_DIR = original;
  });

  it("ZIBBY_SOURCE_ROOT wins (the packaged app points it at its source checkout)", () => {
    process.env.ZIBBY_SOURCE_ROOT = "/tmp/zibby-src";
    try {
      expect(installRoot()).toBe("/tmp/zibby-src");
      expect(defaultCloneRoot()).toBe("/tmp");
    } finally {
      delete process.env.ZIBBY_SOURCE_ROOT;
    }
  });

  it("installRoot is two levels up from resolveDataRoot() (the repo root)", () => {
    process.env.ZIBBY_DATA_DIR = "/tmp/zibby-fixture/.zibby/data";
    expect(installRoot()).toBe(path.resolve("/tmp/zibby-fixture"));
  });

  it("defaultCloneRoot is one level up from installRoot (a sibling of the repo root)", () => {
    process.env.ZIBBY_DATA_DIR = "/tmp/zibby-fixture/.zibby/data";
    expect(defaultCloneRoot()).toBe(path.resolve("/tmp"));
    expect(defaultCloneRoot()).toBe(path.resolve(installRoot(), ".."));
  });
});

/**
 * The vault defaults to the operator's `~/Documents/AI/Vault` only on the live root; any
 * explicit/isolated data root (tests included) keeps its vault inside that root.
 */
describe("resolveVaultDir", () => {
  const original = { vault: process.env.TEST_VAULT_DIR, data: process.env.ZIBBY_DATA_DIR };

  afterEach(() => {
    if (original.vault === undefined) delete process.env.TEST_VAULT_DIR;
    else process.env.TEST_VAULT_DIR = original.vault;
    if (original.data === undefined) delete process.env.ZIBBY_DATA_DIR;
    else process.env.ZIBBY_DATA_DIR = original.data;
  });

  it("honours VAULT_DIR", () => {
    process.env.TEST_VAULT_DIR = "/tmp/some-vault";
    expect(resolveVaultDir()).toBe("/tmp/some-vault");
  });

  it("keeps the vault inside an explicit ZIBBY_DATA_DIR", () => {
    delete process.env.TEST_VAULT_DIR;
    process.env.ZIBBY_DATA_DIR = "/tmp/zibby-root";
    expect(resolveVaultDir()).toBe("/tmp/zibby-root/vault");
  });

  describe("machine config vaultPath", () => {
    const saved = {
      vitest: process.env.VITEST,
      vault: process.env.TEST_VAULT_DIR,
      data: process.env.ZIBBY_DATA_DIR,
    };
    let dir: string;
    const writeConfig = (raw: string) => {
      const file = path.join(dir, "config.json");
      fs.writeFileSync(file, raw);
      return file;
    };
    beforeEach(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), "vault-cfg-"));
      delete process.env.TEST_VAULT_DIR;
      delete process.env.ZIBBY_DATA_DIR;
      delete process.env.VITEST;
    });
    afterEach(() => {
      for (const [k, v] of [
        ["VITEST", saved.vitest],
        ["TEST_VAULT_DIR", saved.vault],
        ["ZIBBY_DATA_DIR", saved.data],
      ] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    });

    it("uses vaultPath from the config, resolved", () => {
      const file = writeConfig(JSON.stringify({ vaultPath: "/tmp/cfg-vault/../my-vault" }));
      expect(resolveVaultDir(file)).toBe("/tmp/my-vault");
    });
    it("expands ~/ in vaultPath", () => {
      const file = writeConfig(JSON.stringify({ vaultPath: "~/Vault" }));
      expect(resolveVaultDir(file)).toBe(path.join(os.homedir(), "Vault"));
    });
    it("VAULT_DIR wins over the config", () => {
      process.env.TEST_VAULT_DIR = "/tmp/env-vault";
      const file = writeConfig(JSON.stringify({ vaultPath: "/tmp/cfg-vault" }));
      expect(resolveVaultDir(file)).toBe("/tmp/env-vault");
    });
    it("an isolated run (VITEST) never reads the config", () => {
      process.env.VITEST = "true";
      process.env.ZIBBY_DATA_DIR = "/tmp/zibby-root";
      const file = writeConfig(JSON.stringify({ vaultPath: "/tmp/cfg-vault" }));
      expect(resolveVaultDir(file)).toBe("/tmp/zibby-root/vault");
    });
    it("garbage, missing or empty config falls through to the default", () => {
      const def = path.join(os.homedir(), "Documents", "AI", "Vault");
      expect(resolveVaultDir(writeConfig("{not json"))).toBe(def);
      expect(resolveVaultDir(path.join(dir, "missing.json"))).toBe(def);
      expect(resolveVaultDir(writeConfig(JSON.stringify({ vaultPath: "" })))).toBe(def);
    });
  });
});

describe("resolveRecipesRoot", () => {
  const saved = { ...process.env };

  afterEach(() => {
    process.env = { ...saved };
    vi.mocked(fs.statSync).mockReset();
  });

  it("the configured recipesPath wins over ZIBBY_RECIPES_DIR and is fixed at first read", () => {
    process.env.ZIBBY_RECIPES_DIR = "/tmp/env";
    const dir = mkdtempSync(path.join(tmpdir(), "recipes-config-"));
    const config = path.join(dir, "config.json");
    writeFileSync(config, JSON.stringify({ recipesPath: "~/my-recipes" }));
    const expected = path.join(homedir(), "my-recipes");
    expect(resolveRecipesRoot(config)).toBe(expected);
    writeFileSync(config, JSON.stringify({ recipesPath: "/tmp/other" }));
    expect(resolveRecipesRoot(config)).toBe(expected);
    rmSync(dir, { recursive: true, force: true });
  });

  it("rejects a recipesPath that is relative or inside the data / install root", () => {
    process.env.ZIBBY_DATA_DIR = "/tmp/zibby-test/.zibby/data";
    process.env.ZIBBY_SOURCE_ROOT = "/tmp/zibby-src";
    expect(recipesPathError("recipes")).toMatch(/absolute/);
    expect(recipesPathError("/tmp/zibby-test/.zibby/data/recipes")).toMatch(/data/);
    expect(recipesPathError("/tmp/zibby-src")).toMatch(/install/);
    expect(recipesPathError("/tmp/zibby-recipes")).toBeUndefined();
  });

  it("ZIBBY_RECIPES_DIR wins; agents/skills at the root, the rest under zibbyos/", () => {
    process.env.ZIBBY_RECIPES_DIR = "/tmp/r";
    expect(resolveRecipesRoot()).toBe("/tmp/r");
    expect(recipesDir("agents")).toBe("/tmp/r/agents");
    expect(recipesDir("skills", "x")).toBe("/tmp/r/skills/x");
    expect(recipesDir("workflows")).toBe("/tmp/r/zibbyos/workflows");
    expect(recipesDir("mcp-servers")).toBe("/tmp/r/zibbyos/mcp-servers");
  });

  it("ZIBBY_DATA_DIR keeps recipes in the data root even if the default dir exists", () => {
    delete process.env.ZIBBY_RECIPES_DIR;
    process.env.ZIBBY_DATA_DIR = "/tmp/d";
    vi.mocked(fs.statSync).mockReturnValue({ isDirectory: () => true } as fs.Stats);
    expect(resolveRecipesRoot()).toBe("/tmp/d");
    expect(recipesDir("workflows")).toBe("/tmp/d/zibbyos/workflows");
  });

  it("prefers ~/Documents/AI/ZibbyOS/recipes, then the legacy ~/AI/ZibbyOS/recipes, else the data root", () => {
    delete process.env.ZIBBY_RECIPES_DIR;
    delete process.env.ZIBBY_DATA_DIR;
    delete process.env.VITEST;
    expect(DEFAULT_RECIPES_DIR.endsWith("Documents/AI/ZibbyOS/recipes")).toBe(true);
    const stat = vi.mocked(fs.statSync);
    stat.mockReturnValue({ isDirectory: () => true } as fs.Stats);
    expect(resolveRecipesRoot("/nonexistent/config.json")).toBe(DEFAULT_RECIPES_DIR);
    stat.mockImplementation((p) => {
      if (p === DEFAULT_RECIPES_DIR) throw new Error("ENOENT");
      return { isDirectory: () => true } as fs.Stats;
    });
    expect(resolveRecipesRoot("/nonexistent/config.json")).toBe(LEGACY_RECIPES_DIR);
    stat.mockImplementation(() => {
      throw new Error("ENOENT");
    });
    expect(resolveRecipesRoot("/nonexistent/config.json")).toBe(path.join(zibbyHome(), "data"));
  });
});

describe("generated root", () => {
  it("an isolated run keeps it inside the data root", () => {
    process.env.ZIBBY_DATA_DIR = "/tmp/d";
    expect(resolveGeneratedDir()).toBe(path.join("/tmp/d", "generated"));
  });

  it("resolveGeneratedDir ignores GENERATED_DIR", () => {
    process.env.ZIBBY_DATA_DIR = "/tmp/d";
    vi.stubEnv("GENERATED_DIR", "/tmp/gen");
    expect(resolveGeneratedDir()).toBe(path.join("/tmp/d", "generated"));
    vi.unstubAllEnvs();
  });

  it("machineConfigFile ignores MACHINE_CONFIG_FILE", () => {
    process.env.ZIBBY_DATA_DIR = "/tmp/d";
    vi.stubEnv("MACHINE_CONFIG_FILE", "/tmp/other.json");
    expect(machineConfigFile()).toBe(path.join("/tmp/d", "machine", "config.json"));
    vi.unstubAllEnvs();
  });

  it("resolves a relative target under the root, keeps absolute/~ explicit, refuses escapes", () => {
    expect(resolveUnderGeneratedRoot("/gen", "coloring-books")).toBe("/gen/coloring-books");
    expect(resolveUnderGeneratedRoot("/gen", "/elsewhere/x")).toBe("/elsewhere/x");
    expect(resolveUnderGeneratedRoot("/gen", "../out")).toBeNull();
    expect(resolveUnderGeneratedRoot("/gen", "a/../../out")).toBeNull();
  });
});
