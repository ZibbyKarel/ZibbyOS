import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ChatFilesService, freeName, nameProblem } from "./chat-files.service";

class TestChatFilesService extends ChatFilesService {
  constructor(
    private readonly store: string,
    private readonly fakeHome: string,
  ) {
    super();
  }
  protected override storePath(): string {
    return this.store;
  }
  protected override homeDir(): string {
    return this.fakeHome;
  }
  // The trees live in os.tmpdir(), which is a production browse root: keep tests home-only.
  protected override volumesDir(): string {
    return path.join(this.fakeHome, "..", "no-volumes");
  }
  protected override extraRoots(): string[] {
    return [];
  }
}

describe("nameProblem", () => {
  it.each(["", "a/b", "a\\b", "..", ".", "x..y", "a\0b", "x".repeat(300)])("refuses %j", (name) => {
    expect(nameProblem(name)).not.toBeNull();
  });
  it("accepts ordinary names", () => {
    expect(nameProblem("report final (v2).md")).toBeNull();
    expect(nameProblem("účtenka.pdf")).toBeNull();
  });
});

describe("file operations (rename / paste)", () => {
  let root: string;
  let home: string;
  let svc: ChatFilesService;
  const p = (...s: string[]) => path.join(home, ...s);
  const ls = async (...s: string[]) => (await readdir(p(...s))).sort();

  beforeEach(async () => {
    root = await realpath(await mkdtemp(path.join(os.tmpdir(), "chat-ops-")));
    home = path.join(root, "home");
    for (const d of ["a/sub", "b", ".ssh", "Library"]) {
      await mkdir(path.join(home, d), { recursive: true });
    }
    await mkdir(path.join(root, "outside"), { recursive: true });
    await writeFile(p("a", "one.md"), "one");
    await writeFile(p("a", "sub", "deep.txt"), "deep");
    await writeFile(p("b", "one.md"), "other one");
    await writeFile(p("a", "two.txt"), "two");
    await writeFile(path.join(root, "outside", "loot.md"), "loot");
    await symlink(path.join(root, "outside"), p("escape"));
    svc = new TestChatFilesService(path.join(root, "store.json"), home);
  });
  afterEach(async () => rm(root, { recursive: true, force: true }));

  describe("freeName", () => {
    it("returns the name when free, else 'copy', 'copy 2', … keeping the extension", async () => {
      expect(await freeName(p("a"), "new.md", false)).toBe("new.md");
      expect(await freeName(p("a"), "one.md", false)).toBe("one copy.md");
      await writeFile(p("a", "one copy.md"), "");
      expect(await freeName(p("a"), "one.md", false)).toBe("one copy 2.md");
      expect(await freeName(p("a"), "sub", true)).toBe("sub copy");
    });
  });

  describe("renameEntry", () => {
    it("renames a file and a folder within their folder", async () => {
      const res = await svc.renameEntry(p("a", "two.txt"), "three.txt");
      expect(res).toEqual({ ok: true, entry: { path: p("a", "three.txt"), name: "three.txt" } });
      expect(await readFile(p("a", "three.txt"), "utf8")).toBe("two");
      expect(await svc.renameEntry(p("a", "sub"), "inner")).toMatchObject({ ok: true });
      expect(await ls("a")).toEqual(["inner", "one.md", "three.txt"]);
    });

    it("trims the name and treats the same name as a no-op", async () => {
      expect(await svc.renameEntry(p("a", "two.txt"), "  two.txt ")).toMatchObject({ ok: true });
      expect(await ls("a")).toContain("two.txt");
    });

    it.each(["", "   ", "x/y", "..", "../etc", "a\\b"])("400s the name %j", async (name) => {
      expect(await svc.renameEntry(p("a", "two.txt"), name)).toMatchObject({
        ok: false,
        status: 400,
      });
    });

    it("409s an existing target and never overwrites", async () => {
      expect(await svc.renameEntry(p("a", "two.txt"), "one.md")).toMatchObject({
        ok: false,
        status: 409,
      });
      expect(await readFile(p("a", "one.md"), "utf8")).toBe("one");
    });

    it("403s hidden / secret-looking new names, the home dir and outside paths", async () => {
      expect(await svc.renameEntry(p("a", "two.txt"), ".env")).toMatchObject({
        ok: false,
        status: 403,
      });
      expect(await svc.renameEntry(p("a", "two.txt"), "my-secret.txt")).toMatchObject({
        ok: false,
        status: 403,
      });
      expect(await svc.renameEntry(home, "x")).toMatchObject({ ok: false, status: 403 });
      expect(await svc.renameEntry(p(".ssh"), "x")).toMatchObject({ ok: false, status: 403 });
      expect(await svc.renameEntry(path.join(root, "outside", "loot.md"), "x")).toMatchObject({
        ok: false,
        status: 403,
      });
      expect(await svc.renameEntry(p("escape", "loot.md"), "x")).toMatchObject({
        ok: false,
        status: 403,
      });
      expect(await svc.renameEntry("relative/x", "y")).toMatchObject({ ok: false, status: 403 });
    });

    it("renames a symlink itself, never its target", async () => {
      await symlink(p("a", "one.md"), p("b", "link.md"));
      expect(await svc.renameEntry(p("b", "link.md"), "renamed.md")).toMatchObject({
        ok: true,
        entry: { path: p("b", "renamed.md") },
      });
      expect(await ls("b")).toEqual(["one.md", "renamed.md"]);
      expect(await ls("a")).toContain("one.md");
    });

    it("409s a case-only rename onto a DIFFERENT existing entry (case-sensitive fs)", async () => {
      await writeFile(p("b", "Case.md"), "upper");
      await writeFile(p("b", "case.md"), "lower").catch(() => undefined);
      const distinct = (await ls("b")).includes("case.md") && (await ls("b")).includes("Case.md");
      if (!distinct) return; // case-insensitive fs: nothing to protect here
      expect(await svc.renameEntry(p("b", "Case.md"), "case.md")).toMatchObject({
        ok: false,
        status: 409,
      });
      expect(await readFile(p("b", "case.md"), "utf8")).toBe("lower");
    });

    it("404s a missing entry", async () => {
      expect(await svc.renameEntry(p("a", "nope"), "x")).toMatchObject({ ok: false, status: 404 });
    });
  });

  describe("paste", () => {
    it("copies a file and a folder recursively, keeping the originals", async () => {
      const res = await svc.paste({
        mode: "copy",
        sources: [p("a", "two.txt"), p("a", "sub")],
        destination: p("b"),
      });
      expect(res).toMatchObject({ ok: true });
      expect(await ls("b")).toEqual(["one.md", "sub", "two.txt"]);
      expect(await readFile(p("b", "sub", "deep.txt"), "utf8")).toBe("deep");
      expect(await ls("a")).toEqual(["one.md", "sub", "two.txt"]);
    });

    it("copy into the same folder picks free names", async () => {
      const first = await svc.paste({
        mode: "copy",
        sources: [p("a", "one.md")],
        destination: p("a"),
      });
      const second = await svc.paste({
        mode: "copy",
        sources: [p("a", "one.md")],
        destination: p("a"),
      });
      expect(first).toMatchObject({
        ok: true,
        result: { items: [{ from: p("a", "one.md"), to: p("a", "one copy.md") }] },
      });
      expect(second).toMatchObject({
        ok: true,
        result: { items: [{ to: p("a", "one copy 2.md") }] },
      });
    });

    it("move relocates and, on a name clash, takes a free name instead of overwriting", async () => {
      const res = await svc.paste({
        mode: "move",
        sources: [p("a", "one.md"), p("a", "two.txt")],
        destination: p("b"),
      });
      expect(res).toMatchObject({ ok: true });
      expect(await ls("b")).toEqual(["one copy.md", "one.md", "two.txt"]);
      expect(await readFile(p("b", "one.md"), "utf8")).toBe("other one");
      expect(await readFile(p("b", "one copy.md"), "utf8")).toBe("one");
      expect(await ls("a")).toEqual(["sub"]);
    });

    it("moving into the folder it is already in changes nothing", async () => {
      const res = await svc.paste({
        mode: "move",
        sources: [p("a", "one.md")],
        destination: p("a"),
      });
      expect(res).toMatchObject({
        ok: true,
        result: { items: [{ from: p("a", "one.md"), to: p("a", "one.md") }] },
      });
      expect(await ls("a")).toEqual(["one.md", "sub", "two.txt"]);
    });

    it.each(["copy", "move"] as const)(
      "400s a folder %s into itself or a descendant",
      async (mode) => {
        expect(await svc.paste({ mode, sources: [p("a")], destination: p("a") })).toMatchObject({
          ok: false,
          status: 400,
        });
        expect(
          await svc.paste({ mode, sources: [p("a")], destination: p("a", "sub") }),
        ).toMatchObject({ ok: false, status: 400 });
        expect(await ls("a")).toEqual(["one.md", "sub", "two.txt"]);
      },
    );

    it("folds a source nested in another listed source into its ancestor", async () => {
      const res = await svc.paste({
        mode: "copy",
        sources: [p("a", "sub", "deep.txt"), p("a", "sub")],
        destination: p("b"),
      });
      expect(res).toMatchObject({ ok: true, result: { items: [{ to: p("b", "sub") }] } });
      expect(await ls("b")).toEqual(["one.md", "sub"]);
    });

    it("refuses outside / hidden / protected sources and destinations with 403, touching nothing", async () => {
      const bad = [
        { sources: [p("escape", "loot.md")], destination: p("b") },
        { sources: [path.join(root, "outside", "loot.md")], destination: p("b") },
        { sources: [p(".ssh")], destination: p("b") },
        { sources: [home], destination: p("b") },
        { sources: [p("a", "two.txt")], destination: path.join(root, "outside") },
        { sources: [p("a", "two.txt")], destination: p("escape") },
        { sources: [p("a", "two.txt")], destination: p(".ssh") },
        { sources: [p("a", "two.txt")], destination: p("Library") },
        { sources: [p("a", "two.txt"), p(".ssh")], destination: p("b") },
      ];
      for (const b of bad) {
        for (const mode of ["copy", "move"] as const) {
          expect(await svc.paste({ mode, ...b })).toMatchObject({ ok: false, status: 403 });
        }
      }
      expect(await ls("b")).toEqual(["one.md"]);
      expect(await ls("a")).toEqual(["one.md", "sub", "two.txt"]);
      expect(await readdir(path.join(root, "outside"))).toEqual(["loot.md"]);
    });

    it("404s a missing source or destination, and a file used as destination", async () => {
      expect(
        await svc.paste({ mode: "copy", sources: [p("a", "nope")], destination: p("b") }),
      ).toMatchObject({ ok: false, status: 404 });
      expect(
        await svc.paste({ mode: "copy", sources: [p("a", "two.txt")], destination: p("nope") }),
      ).toMatchObject({ ok: false, status: 404 });
      expect(
        await svc.paste({
          mode: "copy",
          sources: [p("a", "two.txt")],
          destination: p("a", "one.md"),
        }),
      ).toMatchObject({ ok: false, status: 404 });
    });
  });
});
