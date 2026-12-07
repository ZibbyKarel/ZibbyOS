import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ChatFilesService, fileDenial } from "./chat-files.service";

class TestChatFilesService extends ChatFilesService {
  constructor(
    private readonly store: string,
    private readonly fakeHome: string,
    private readonly trusted = "",
  ) {
    super();
  }
  protected override storePath(): string {
    return this.store;
  }
  protected override trustedMemoryPath(): string {
    return this.trusted;
  }
  protected override homeDir(): string {
    return this.fakeHome;
  }
}

describe("fileDenial", () => {
  const home = "/Users/op";
  const prot = "/Users/op/Library/Application Support/ZibbyOS/data";
  const deny = (p: string) => fileDenial(p, home, [prot]);

  it("allows a plain file under home", () => {
    expect(deny(`${home}/proj/out/report.md`)).toBeNull();
  });

  it.each([
    `${home}/.ssh/id_rsa`,
    `${home}/repo/.env`,
    `${home}/repo/.git/config`,
    `${home}/x/aws-credentials.json`,
    `${home}/k/server.pem`,
    `${home}/k/tls.KEY`,
    `${home}/k/id_ed25519`,
    `${home}/k/my-secret.txt`,
    `${home}/k/github-token.txt`,
    "/etc/hosts",
    "/Users/opx/file.md",
    "relative/file.md",
    `${prot}/state.json`,
    `${home}/Library/Cookies/Cookies.binarycookies`,
    `${home}/library/keychains/login.keychain-db`,
  ])("denies %s", (p) => {
    expect(deny(p)).not.toBeNull();
  });

  it("matches protected roots case-insensitively (protectedDirs lowercases)", () => {
    expect(fileDenial(`${prot}/state.json`, home, [prot.toLowerCase()])).not.toBeNull();
  });
});

describe("ChatFilesService", () => {
  let root: string;
  let home: string;
  let store: string;
  let svc: ChatFilesService;

  beforeEach(async () => {
    root = await realpath(await mkdtemp(path.join(os.tmpdir(), "chat-files-")));
    home = path.join(root, "home");
    store = path.join(root, "store", "chat-files.json");
    await mkdir(path.join(home, "proj"), { recursive: true });
    await mkdir(path.join(home, ".ssh"), { recursive: true });
    await mkdir(path.dirname(store), { recursive: true });
    await writeFile(path.join(home, "proj", "report.md"), "# hi");
    await writeFile(path.join(home, ".ssh", "key"), "SECRET");
    svc = new TestChatFilesService(store, home);
  });
  afterEach(async () => rm(root, { recursive: true, force: true }));

  it("registers a real file with a stable 16-hex id", async () => {
    const file = path.join(home, "proj", "report.md");
    const a = await svc.register(file);
    expect(a).toMatchObject({ ok: true, path: file });
    if (!a.ok) throw new Error("unreachable");
    expect(a.fileId).toMatch(/^[0-9a-f]{16}$/);
    const b = await svc.register(file);
    expect(b).toEqual(a);
  });

  it("refuses a directory, a missing path and a secret", async () => {
    expect((await svc.register(path.join(home, "proj"))).ok).toBe(false);
    expect((await svc.register(path.join(home, "nope.md"))).ok).toBe(false);
    expect((await svc.register(path.join(home, ".ssh", "key"))).ok).toBe(false);
  });

  it("refuses a symlink that points at a secret", async () => {
    const link = path.join(home, "proj", "innocent.md");
    await symlink(path.join(home, ".ssh", "key"), link);
    expect((await svc.register(link)).ok).toBe(false);
  });

  it("resolves a registered id, and re-checks at read time", async () => {
    const file = path.join(home, "proj", "report.md");
    const reg = await svc.register(file);
    if (!reg.ok) throw new Error("register failed");
    expect(await svc.resolve(reg.fileId)).toBe(file);

    await rm(file);
    await symlink(path.join(home, ".ssh", "key"), file);
    expect(await svc.resolve(reg.fileId)).toBeNull();

    await rm(file);
    expect(await svc.resolve(reg.fileId)).toBeNull();
  });

  it("returns null for an unknown id", async () => {
    expect(await svc.resolve("0123456789abcdef")).toBeNull();
  });

  it("persists across instances and tolerates a corrupt store", async () => {
    const file = path.join(home, "proj", "report.md");
    const reg = await svc.register(file);
    if (!reg.ok) throw new Error("register failed");
    expect(await new TestChatFilesService(store, home).resolve(reg.fileId)).toBe(file);

    await writeFile(store, "{not json");
    const fresh = new TestChatFilesService(store, home);
    expect(await fresh.resolve(reg.fileId)).toBeNull();
    expect((await fresh.register(file)).ok).toBe(true);
  });

  describe("registerTrusted (memory file)", () => {
    let memory: string;
    let trusted: ChatFilesService;
    beforeEach(async () => {
      await mkdir(path.join(home, ".claude"), { recursive: true });
      memory = path.join(home, ".claude", "CLAUDE.md");
      await writeFile(memory, "# memory");
      trusted = new TestChatFilesService(store, home, memory);
    });

    it("registers exactly the trusted path though it sits under a dot dir, and resolves it", async () => {
      expect((await svc.register(memory)).ok).toBe(false);
      const reg = await trusted.registerTrusted(memory);
      expect(reg).toMatchObject({ ok: true, path: memory });
      if (!reg.ok) throw new Error("unreachable");
      expect(await trusted.resolve(reg.fileId)).toBe(memory);
      expect(await svc.resolve(reg.fileId)).toBeNull();
    });

    it("accepts a symlink into a dotfiles repo (match before realpath)", async () => {
      const repo = path.join(home, ".dotfiles", "claude");
      await mkdir(repo, { recursive: true });
      await writeFile(path.join(repo, "CLAUDE.md"), "# linked");
      await rm(memory);
      await symlink(path.join(repo, "CLAUDE.md"), memory);
      const reg = await trusted.registerTrusted(memory);
      expect(reg).toMatchObject({ ok: true, path: path.join(repo, "CLAUDE.md") });
      if (!reg.ok) throw new Error("unreachable");
      expect(await trusted.resolve(reg.fileId)).toBe(path.join(repo, "CLAUDE.md"));
    });

    it("refuses any other dot path and a target outside home", async () => {
      const other = path.join(home, ".claude", "settings.md");
      await writeFile(other, "x");
      expect((await trusted.registerTrusted(other)).ok).toBe(false);
      expect((await trusted.registerTrusted(path.join(home, ".ssh", "key"))).ok).toBe(false);
      await rm(memory);
      const outside = path.join(root, "outside.md");
      await writeFile(outside, "x");
      await symlink(outside, memory);
      expect((await trusted.registerTrusted(memory)).ok).toBe(false);
    });

    it("still refuses a missing file", async () => {
      await rm(memory);
      expect(await trusted.registerTrusted(memory)).toEqual({
        ok: false,
        reason: "file not found",
      });
    });
  });
});

describe("ChatFilesService.listFolder (todo-28 confinement)", () => {
  let root: string;
  let home: string;
  let svc: ChatFilesService;
  const prevGateDir = process.env.GATE_RULES_DIR;

  beforeEach(async () => {
    root = await realpath(await mkdtemp(path.join(os.tmpdir(), "chat-folders-")));
    home = path.join(root, "home");
    for (const d of ["proj/src", ".ssh", "Library/Cookies", "gates", "tokens"]) {
      await mkdir(path.join(home, d), { recursive: true });
    }
    await mkdir(path.join(root, "home2"), { recursive: true });
    await mkdir(path.join(root, "outside"), { recursive: true });
    await writeFile(path.join(home, "proj", "report.md"), "# hi");
    await writeFile(path.join(home, "proj", "build.bin"), "x");
    await writeFile(path.join(home, "proj", ".env"), "SECRET=1");
    await writeFile(path.join(home, "proj", "api-token.txt"), "t");
    await writeFile(path.join(root, "outside", "loot.md"), "loot");
    await symlink(path.join(root, "outside"), path.join(home, "proj", "out-dir"));
    await symlink(path.join(root, "outside", "loot.md"), path.join(home, "proj", "loot.md"));
    await symlink(path.join(home, "proj", "report.md"), path.join(home, "proj", "alias.md"));
    await symlink(path.join(root, "outside"), path.join(home, "escape"));
    process.env.GATE_RULES_DIR = path.join(home, "gates");
    svc = new TestChatFilesService(path.join(root, "store.json"), home);
  });
  afterEach(async () => {
    if (prevGateDir === undefined) delete process.env.GATE_RULES_DIR;
    else process.env.GATE_RULES_DIR = prevGateDir;
    await rm(root, { recursive: true, force: true });
  });

  it("lists a folder: dirs first, hidden / secret / out-of-home links omitted, openable flagged", async () => {
    const res = await svc.listFolder(path.join(home, "proj"));
    if (!res.ok) throw new Error(res.reason);
    expect(res.listing.path).toBe(path.join(home, "proj"));
    expect(res.listing.parent).toBe(home);
    expect(res.listing.crumbs).toEqual([
      { name: "home", path: home },
      { name: "proj", path: path.join(home, "proj") },
    ]);
    expect(res.listing.entries.map((e) => [e.name, e.kind, e.openable])).toEqual([
      ["src", "dir", false],
      // A link inside home resolves to its target's realpath.
      ["alias.md", "file", true],
      ["build.bin", "file", false],
      ["report.md", "file", true],
    ]);
    expect(res.listing.entries[1]?.path).toBe(path.join(home, "proj", "report.md"));
    expect(res.listing.entries[2]?.size).toBe(1);
  });

  it("the home dir is the browse root: no parent, Library / protected / secret dirs hidden", async () => {
    const res = await svc.listFolder();
    if (!res.ok) throw new Error(res.reason);
    expect(res.listing.path).toBe(home);
    expect(res.listing.parent).toBeNull();
    expect(res.listing.entries.map((e) => e.name)).toEqual(["proj"]);
  });

  it.each([
    ["a .. escape out of home", () => path.join(home, "proj", "..", "..", "outside")],
    ["an absolute path outside home", () => path.join(root, "outside")],
    ["a sibling-prefix dir", () => path.join(root, "home2")],
    ["a symlinked dir pointing out", () => path.join(home, "escape")],
    ["a hidden dir", () => path.join(home, ".ssh")],
    ["~/Library", () => path.join(home, "Library")],
    ["a protected (gate rules) dir", () => path.join(home, "gates")],
    ["a secret-looking dir", () => path.join(home, "tokens")],
    ["the filesystem root", () => "/"],
    ["a relative path", () => "proj"],
  ])("refuses %s with 403", async (_label, target) => {
    const res = await svc.listFolder(target());
    expect(res).toMatchObject({ ok: false, status: 403 });
  });

  it("404s a missing path and a file passed as a folder", async () => {
    expect(await svc.listFolder(path.join(home, "nope"))).toMatchObject({ ok: false, status: 404 });
    expect(await svc.listFolder(path.join(home, "proj", "report.md"))).toMatchObject({
      ok: false,
      status: 404,
    });
  });
});
