import { execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { MarketplaceCli } from "./marketplace-cli";
import { MarketplaceSystemError } from "./marketplaces.errors";
import { MarketplacesService } from "./marketplaces.service";
import { MarketplacesStore } from "./marketplaces.store";

/** A fake `claude plugin` over a temp plugins dir; `git` runs for real. */
class FakeCli {
  calls: string[][] = [];
  marketplaces: { name: string; path?: string; repo?: string }[] = [];
  missing = false;
  constructor(private readonly plugins: string) {}

  async plugin(args: string[]): Promise<string> {
    if (this.missing) throw new Error("spawn claude ENOENT");
    this.calls.push(args);
    const [a, b, c] = args;
    if (a === "marketplace" && b === "list") return JSON.stringify(this.marketplaces);
    if (a === "marketplace" && b === "add") {
      this.marketplaces = [
        { name: "zibby-skills", ...(path.isAbsolute(c!) ? { path: c } : { repo: c }) },
      ];
    }
    if (a === "install") {
      const installPath = path.join(this.plugins, "cache", "zibby-skills", "zibby", "1.0.0");
      await fs.mkdir(installPath, { recursive: true });
      await fs.writeFile(
        path.join(this.plugins, "installed_plugins.json"),
        JSON.stringify({ plugins: { [b!]: [{ scope: "user", installPath }] } }),
      );
    }
    return "";
  }

  async git(args: string[], cwd?: string): Promise<string> {
    return execFileSync("git", args, { cwd, encoding: "utf8" });
  }

  mutations() {
    return this.calls.filter((c) => c[1] !== "list").map((c) => c.join(" "));
  }
}

describe("recipes dev-link", () => {
  let tmp: string;
  let root: string;
  let plugins: string;
  let cli: FakeCli;
  let store: MarketplacesStore;
  let service: MarketplacesService;
  const installPath = () => path.join(plugins, "cache", "zibby-skills", "zibby", "1.0.0");

  beforeEach(async () => {
    tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "devlink-")));
    root = path.join(tmp, "recipes");
    plugins = path.join(tmp, "plugins");
    await fs.mkdir(path.join(root, ".claude-plugin"), { recursive: true });
    await fs.mkdir(plugins);
    await fs.writeFile(
      path.join(root, ".claude-plugin", "marketplace.json"),
      JSON.stringify({ name: "zibby-skills", plugins: [{ name: "zibby", source: "./" }] }),
    );
    execFileSync("git", ["init", "-q"], { cwd: root });
    cli = new FakeCli(plugins);
    store = new MarketplacesStore(path.join(tmp, "marketplaces.json"));
    service = new MarketplacesService(
      store,
      cli as unknown as MarketplaceCli,
      plugins,
      path.join(tmp, "clones"),
      root,
    );
  });

  afterEach(async () => {
    await fs.rm(tmp, { recursive: true, force: true });
  });

  it("adds, installs and links once, then only reads", async () => {
    expect(await service.ensureRecipesLink()).toBeUndefined();
    expect(cli.mutations()).toEqual([
      `marketplace add ${root} --scope user`,
      "install zibby@zibby-skills --scope user",
    ]);
    expect(await fs.realpath(installPath())).toBe(root);

    cli.calls = [];
    await service.ensureRecipesLink();
    expect(cli.mutations()).toEqual([]);
  });

  it("re-points a marketplace with another source without removing anything", async () => {
    cli.marketplaces = [{ name: "zibby-skills", repo: "ZibbyKarel/zibby-recipes" }];
    await service.ensureRecipesLink();
    expect(cli.mutations()[0]).toBe(`marketplace add ${root} --scope user`);
    expect(cli.mutations().join()).not.toMatch(/remove|uninstall/);
  });

  it("shows a CLI failure on the locked system entry", async () => {
    cli.missing = true;
    expect(await service.ensureRecipesLink()).toMatch("ENOENT");
    const [entry] = await service.list();
    expect(entry?.system).toEqual({ kind: "recipes", error: "spawn claude ENOENT" });
  });

  it("does nothing when the root is no git checkout", async () => {
    await fs.rm(path.join(root, ".git"), { recursive: true });
    await service.ensureRecipesLink();
    expect(cli.calls).toEqual([]);
    expect(await store.list()).toEqual([]);
  });

  it("refuses to remove or uninstall, without a CLI mutation", async () => {
    await service.ensureRecipesLink();
    cli.calls = [];
    await expect(service.remove("zibby-skills")).rejects.toBeInstanceOf(MarketplaceSystemError);
    await expect(service.uninstall("zibby-skills", "zibby")).rejects.toBeInstanceOf(
      MarketplaceSystemError,
    );
    expect(cli.mutations()).toEqual([]);
  });

  it("points Claude back when connecting another source of the same marketplace", async () => {
    await service.ensureRecipesLink();
    await expect(
      service.add({ source: "ZibbyKarel/zibby-recipes", devMode: false }),
    ).rejects.toBeInstanceOf(MarketplaceSystemError);
    expect(cli.marketplaces).toEqual([{ name: "zibby-skills", path: root }]);
  });
});
