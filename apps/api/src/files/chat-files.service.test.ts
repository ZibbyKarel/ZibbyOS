import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ChatFilesService, type FileScope, browseRootOf, fileDenial } from "./chat-files.service";

class TestChatFilesService extends ChatFilesService {
  constructor(
    private readonly store: string,
    private readonly fakeHome: string,
    private readonly trusted = "",
    // The trees live in os.tmpdir() (a production root): default to home-only.
    private readonly volumes = path.join(fakeHome, "..", "no-volumes"),
    private readonly extra: string[] = [],
  ) {
    super();
  }
  protected override volumesDir(): string {
    return this.volumes;
  }
  protected override extraRoots(): string[] {
    return this.extra;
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
  const T = "/private/var/folders/xx/T";
  const scope: FileScope = { home, volumesDir: "/Volumes", roots: [T, "/private/tmp"] };
  const prot = "/Users/op/Library/Application Support/ZibbyOS/data";
  const deny = (p: string) => fileDenial(p, scope, [prot]);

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
    expect(fileDenial(`${prot}/state.json`, scope, [prot.toLowerCase()])).not.toBeNull();
  });

  it.each([
    "/Volumes/home/Downloads/film.mkv",
    "/Volumes/NAS/docs/a.md",
    "/Volumes/NAS/iTunes Library/a.md",
    `${T}/zibby-worktrees/run/src/a.ts`,
    "/private/tmp/out.log",
  ])("allows %s outside home", (p) => {
    expect(deny(p)).toBeNull();
  });

  it.each([
    "/Volumes",
    "/Volumes/home",
    "/Volumes/home/.Trashes/x",
    "/Volumes/NAS/repo/.git/config",
    "/Volumes/Backup/Users/op/Library/Keychains/login.keychain-db",
    "/Volumes/X/library/x",
    "/Volumes/NAS/k/server.pem",
    "/Volumes/NAS/tokens",
    "/Volumes/NAS/../../etc/hosts",
    "/Users/op/proj/../.ssh/id_rsa",
    "/Users/op/proj/",
    "/",
    "/Applications/X.app/Contents/Info.plist",
    "/Library/Keychains/System.keychain",
    "/System/Library/x",
    "/private/var/db/x",
    T,
    "/private/var/folders/xx",
    "/private/tmpx/a",
  ])("denies %s outside the roots / by policy", (p) => {
    expect(deny(p)).not.toBeNull();
  });

  it("denies a protected root placed on a volume", () => {
    const data = "/Volumes/NAS/zibby-data";
    expect(fileDenial(`${data}/state.json`, scope, [data])).toBe("ZibbyOS data path");
  });

  it("browseRootOf: longest match wins, a volume is /Volumes/<first>, /Volumes is none", () => {
    const wt = `${T}/zibby-worktrees`;
    const nested: FileScope = { home, volumesDir: "/Volumes", roots: [T, wt] };
    expect(browseRootOf(`${wt}/run/a.ts`, nested)).toBe(wt);
    expect(browseRootOf(`${T}/x`, nested)).toBe(T);
    expect(browseRootOf("/Volumes/NAS/a/b", nested)).toBe("/Volumes/NAS");
    expect(browseRootOf("/Volumes", nested)).toBeNull();
    expect(browseRootOf("/etc", nested)).toBeNull();
  });

  it("refuses hidden and system volumes as a root (Time Machine snapshots, Recovery, ...)", () => {
    const s: FileScope = { home, volumesDir: "/Volumes", roots: [] };
    for (const v of [".timemachine", ".hidden", "Recovery", "Preboot", "VM", "Update"]) {
      expect(browseRootOf(`/Volumes/${v}/a/b`, s)).toBeNull();
      expect(fileDenial(`/Volumes/${v}/a/b.txt`, s, [])).not.toBeNull();
    }
    expect(browseRootOf("/Volumes/NAS/a", s)).toBe("/Volumes/NAS");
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
  afterEach(async () => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));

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
  const prevDataDir = process.env.ZIBBY_DATA_DIR;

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
    process.env.ZIBBY_DATA_DIR = path.join(home, "gates");
    svc = new TestChatFilesService(path.join(root, "store.json"), home);
  });
  afterEach(async () => {
    process.env.ZIBBY_DATA_DIR = prevDataDir;
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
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

describe("ChatFilesService: browse roots outside home", () => {
  let root: string;
  let home: string;
  let vols: string;
  let scratch: string;
  let svc: ChatFilesService;
  const nas = () => path.join(vols, "NAS");

  beforeEach(async () => {
    root = await realpath(await mkdtemp(path.join(os.tmpdir(), "chat-roots-")));
    home = path.join(root, "home");
    vols = path.join(root, "vols");
    scratch = path.join(root, "scratch");
    for (const d of [
      "home/proj",
      "home/.ssh",
      "vols/NAS/Downloads",
      "vols/NAS/.Trashes",
      "vols/NAS/Backup/Users/op/Library/Cookies",
      "scratch/run",
      "vols/.timemachine/Backups",
      "vols/Recovery/data",
      "outside",
    ]) {
      await mkdir(path.join(root, d), { recursive: true });
    }
    await writeFile(path.join(home, ".ssh", "key"), "SECRET");
    await writeFile(path.join(nas(), "Downloads", "notes.md"), "# n");
    await writeFile(path.join(nas(), "Downloads", "film.mkv"), "x");
    await writeFile(path.join(nas(), ".Trashes", "x.md"), "x");
    await writeFile(path.join(nas(), "Backup/Users/op/Library/Cookies/c.md"), "x");
    await writeFile(path.join(scratch, "run", "out.md"), "x");
    await symlink(path.join(root, "outside"), path.join(nas(), "escape"));
    await symlink(path.join(home, ".ssh", "key"), path.join(nas(), "peek.md"));
    await symlink("/", path.join(vols, "Boot"));
    svc = new TestChatFilesService(path.join(root, "store.json"), home, "", vols, [scratch]);
  });
  afterEach(async () => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));

  it("registers a file on a volume (normalized), re-checks it at read time", async () => {
    const real = path.join(nas(), "Downloads", "notes.md");
    const reg = await svc.register(path.join(nas(), "Downloads", "..", "Downloads", "notes.md"));
    expect(reg).toMatchObject({ ok: true, path: real });
    if (!reg.ok) throw new Error("unreachable");
    expect(await svc.resolve(reg.fileId)).toBe(real);
    await rm(real);
    await symlink(path.join(home, ".ssh", "key"), real);
    expect(await svc.resolve(reg.fileId)).toBeNull();
  });

  it("refuses a link into hidden home and a path through the boot-volume alias", async () => {
    expect((await svc.register(path.join(nas(), "peek.md"))).ok).toBe(false);
    expect((await svc.register(path.join(vols, "Boot", "etc", "hosts"))).ok).toBe(false);
  });

  it("lists a volume root and a folder in it with per-root crumbs", async () => {
    const top = await svc.listFolder(nas());
    if (!top.ok) throw new Error(top.reason);
    expect(top.listing.parent).toBeNull();
    expect(top.listing.crumbs).toEqual([{ name: "NAS", path: nas() }]);
    expect(top.listing.entries.map((e) => e.name)).toEqual(["Backup", "Downloads"]);

    const sub = await svc.listFolder(path.join(nas(), "Downloads"));
    if (!sub.ok) throw new Error(sub.reason);
    expect(sub.listing.parent).toBe(nas());
    expect(sub.listing.crumbs.map((c) => c.name)).toEqual(["NAS", "Downloads"]);
    expect(sub.listing.entries.map((e) => [e.name, e.openable])).toEqual([
      ["film.mkv", false],
      ["notes.md", true],
    ]);
  });

  it.each([
    ["the volumes dir", () => vols],
    ["the boot alias", () => path.join(vols, "Boot")],
    ["a link out of the volume", () => path.join(nas(), "escape")],
    ["a hidden dir", () => path.join(nas(), ".Trashes")],
    ["a Library dir on a volume", () => path.join(nas(), "Backup/Users/op/Library")],
    ["a .. escape", () => path.join(nas(), "..", "..", "outside")],
    ["a hidden volume", () => path.join(vols, ".timemachine")],
    ["a folder in a hidden volume", () => path.join(vols, ".timemachine", "Backups")],
    ["a system volume", () => path.join(vols, "Recovery")],
    ["a folder in a system volume", () => path.join(vols, "Recovery", "data")],
  ])("refuses %s with 403", async (_l, target) => {
    expect(await svc.listFolder(target())).toMatchObject({ ok: false, status: 403 });
  });

  it("an extra root is browsable", async () => {
    const top = await svc.listFolder(scratch);
    if (!top.ok) throw new Error(top.reason);
    expect(top.listing.parent).toBeNull();
    const run = await svc.listFolder(path.join(scratch, "run"));
    if (!run.ok) throw new Error(run.reason);
    expect(run.listing.crumbs.map((c) => c.name)).toEqual(["scratch", "run"]);
  });

  it("never renames or moves a root, may copy out of a volume into home", async () => {
    expect(await svc.renameEntry(nas(), "x")).toMatchObject({ ok: false, status: 403 });
    expect(
      await svc.paste({ mode: "move", sources: [nas()], destination: path.join(home, "proj") }),
    ).toMatchObject({ ok: false, status: 403 });
    expect(
      await svc.paste({
        mode: "copy",
        sources: [path.join(nas(), "Downloads", "notes.md")],
        destination: path.join(home, "proj"),
      }),
    ).toMatchObject({ ok: true });
    expect(
      await svc.renameEntry(path.join(nas(), "Downloads", "notes.md"), ".hidden"),
    ).toMatchObject({ ok: false, status: 403 });
  });
});
