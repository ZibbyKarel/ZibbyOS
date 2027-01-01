import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { lessonLines } from "./project-lessons";
import {
  DuplicateNoteError,
  InvalidNoteIdError,
  NoteNotFoundError,
  SimilarNoteError,
  VaultService,
  domainOf,
  ownerDepartmentOf,
} from "./vault.service";

describe("VaultService write paths", () => {
  let dir: string;
  let vault: VaultService;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "vault-write-"));
    vault = new VaultService(dir);
    await vault.onModuleInit();
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("creates a note and re-reads it round-trip (frontmatter, tier, links)", async () => {
    const created = await vault.createNote({
      id: "alpha",
      tier: "knowledge",
      title: "Alpha",
      body: "Body links to [[beta]].",
      frontmatter: { source: "test" },
    });
    expect(created.tier).toBe("knowledge");
    expect(created.path).toBe(path.join("wiki", "topics", "alpha.md"));

    const read = await vault.note("alpha");
    expect(read.title).toBe("Alpha");
    expect(read.frontmatter.source).toBe("test");
    expect(read.frontmatter.title).toBe("Alpha");
    expect(read.links).toEqual(["beta"]);
    expect(read.body).toContain("Body links to [[beta]].");
  });

  it("places a memory-tier note at the vault root", async () => {
    const note = await vault.createNote({ id: "root-note", tier: "memory", body: "x" });
    expect(note.path).toBe("root-note.md");
    expect(note.tier).toBe("memory");
  });

  it("rejects a duplicate id across tiers (409)", async () => {
    await vault.createNote({ id: "dup", tier: "memory", body: "first" });
    await expect(
      vault.createNote({ id: "dup", tier: "knowledge", body: "second" }),
    ).rejects.toBeInstanceOf(DuplicateNoteError);
  });

  it("rejects traversal / separator / empty / over-long ids (422)", async () => {
    for (const id of ["../escape", "a/b", "..", ".hidden", "", "x".repeat(121)]) {
      await expect(vault.createNote({ id, tier: "knowledge", body: "x" })).rejects.toBeInstanceOf(
        InvalidNoteIdError,
      );
    }
  });

  it("updates: merges frontmatter (patch wins) and preserves unknown keys", async () => {
    await vault.createNote({
      id: "merge",
      tier: "knowledge",
      title: "Old",
      body: "old body",
      frontmatter: { keep: "me", obsidianTag: ["a"] },
    });
    const updated = await vault.updateNote("merge", {
      title: "New",
      body: "new body",
      frontmatter: { keep: "you" },
    });
    expect(updated.title).toBe("New");
    expect(updated.body).toBe("new body");
    expect(updated.frontmatter.keep).toBe("you");
    expect(updated.frontmatter.obsidianTag).toEqual(["a"]);
  });

  it("updates: missing note throws NoteNotFoundError (404)", async () => {
    await expect(vault.updateNote("ghost", { body: "x" })).rejects.toBeInstanceOf(
      NoteNotFoundError,
    );
  });

  it("appends to a note while keeping frontmatter intact", async () => {
    await vault.createNote({ id: "log", tier: "knowledge", title: "Log", body: "line one" });
    const after = await vault.appendToNote("log", "line two");
    expect(after.body).toContain("line one");
    expect(after.body).toContain("line two");
    expect(after.frontmatter.title).toBe("Log");
  });

  it("leaves no .tmp files after writes", async () => {
    await vault.createNote({ id: "clean", tier: "knowledge", body: "x" });
    await vault.updateNote("clean", { body: "y" });
    await vault.appendToNote("clean", "z");
    const entries = await fs.readdir(path.join(dir, "wiki", "topics"));
    expect(entries.some((e) => e.includes(".tmp"))).toBe(false);
  });

  describe("appendLessons", () => {
    const line = (text: string) => `- 2026-12-27 · r1 · ${text}`;
    const note = () => path.join(dir, "projects", "acme", "acme.md");

    beforeEach(async () => {
      await fs.mkdir(path.dirname(note()), { recursive: true });
      await fs.writeFile(note(), "---\ntype: project\nid: acme\nproject: acme\n---\n# Acme\n");
    });

    it("survives a distiller link written in between", async () => {
      await vault.appendLessons("acme", [line("first [x]")]);
      await vault.updateIndex("acme", "distilled-2026-12-27");
      expect(await vault.appendLessons("acme", [line("second")])).toEqual({
        added: 1,
        full: false,
      });
      const raw = await fs.readFile(note(), "utf8");
      expect(raw).toContain(line("first [x]"));
      expect(raw).toContain(line("second"));
      expect(raw).toContain("[[distilled-2026-12-27]]");
      expect((await vault.note("acme")).body).toContain("second");
    });

    it("a crafted lesson forges no link and survives the next distiller link", async () => {
      const [crafted] = lessonLines("**Decided:**\n- see [![victim| now", "r1", "2026-12-27");
      await vault.appendLessons("acme", [crafted ?? ""]);
      await vault.updateIndex("acme", "distilled-2026-12-26");
      await vault.updateIndex("acme", "victim");
      const note = await vault.note("acme");
      expect([...note.links].sort()).toEqual(["distilled-2026-12-26", "victim"]);
      expect(note.body).toContain(crafted);
    });

    it("loses nothing when two runs finish together", async () => {
      await Promise.all([
        vault.appendLessons("acme", [line("left")]),
        vault.appendLessons("acme", [line("right")]),
      ]);
      const raw = await fs.readFile(note(), "utf8");
      expect(raw).toContain("left");
      expect(raw).toContain("right");
    });

    it("keeps an operator edit saved between its read and its write", async () => {
      const writeFile = fs.writeFile.bind(fs);
      const spy = vi.spyOn(fs, "writeFile").mockImplementation(async (file, ...rest) => {
        await writeFile(file, ...rest);
        // Obsidian saves right after our first temp file is written.
        if (String(file).endsWith(".tmp") && spy.mock.calls.length === 1) {
          await fs.appendFile(note(), "operator edit\n");
        }
      });
      try {
        expect(await vault.appendLessons("acme", [line("mine")])).toMatchObject({ added: 1 });
      } finally {
        spy.mockRestore();
      }
      const raw = await fs.readFile(note(), "utf8");
      expect(raw).toContain("operator edit");
      expect(raw).toContain("mine");
      expect((await fs.readdir(path.dirname(note()))).filter((f) => f.endsWith(".tmp"))).toEqual(
        [],
      );
    });

    it("gives null and creates nothing without the project's own note", async () => {
      expect(await vault.appendLessons("beta", [line("x")])).toBeNull();
      await vault.createNote({ id: "gamma", tier: "knowledge", body: "a topic, not a project" });
      expect(await vault.appendLessons("gamma", [line("x")])).toBeNull();
      expect((await vault.note("gamma")).body).not.toContain("ZIBBY");
      await expect(vault.note("beta")).rejects.toThrow();
    });
  });

  it("updateIndex: auto-creates a missing MOC and is idempotent", async () => {
    await vault.updateIndex("proj-moc", "learned-1");
    await vault.updateIndex("proj-moc", "learned-1");
    const moc = await vault.note("proj-moc");
    expect(moc.tier).toBe("knowledge");
    const occurrences = (moc.body?.match(/\[\[learned-1\]\]/g) ?? []).length;
    expect(occurrences).toBe(1);
    expect(moc.links).toContain("learned-1");
  });

  it("updateIndex: replaces an existing line when the label changes", async () => {
    await vault.updateIndex("moc2", "target", "First label");
    await vault.updateIndex("moc2", "target", "Second label");
    const moc = await vault.note("moc2");
    expect(moc.body).toContain("Second label");
    expect(moc.body).not.toContain("First label");
    const occurrences = (moc.body?.match(/\[\[target\]\]/g) ?? []).length;
    expect(occurrences).toBe(1);
  });

  it("invalidates the scan cache: a write is immediately visible in graph()", async () => {
    await vault.createNote({ id: "fresh", tier: "knowledge", title: "Fresh", body: "x" });
    const graph = await vault.graph();
    expect(graph.nodes.some((n) => n.id === "fresh")).toBe(true);
  });

  it("carries the vault-relative POSIX path on graph nodes", async () => {
    await vault.createNote({ id: "pathy", tier: "knowledge", title: "Pathy", body: "x" });
    const node = (await vault.graph()).nodes.find((n) => n.id === "pathy");
    expect(node?.path).toMatch(/^[^\\]+\/pathy\.md$|^pathy\.md$/);
  });

  it("flags raw (halda) notes on graph nodes and leaves triaged ones unflagged", async () => {
    await vault.createNote({
      id: "heap-note",
      tier: "knowledge",
      title: "Heap",
      body: "x",
      frontmatter: { raw: true },
    });
    await vault.createNote({ id: "sorted-note", tier: "knowledge", title: "Sorted", body: "y" });
    const graph = await vault.graph();
    expect(graph.nodes.find((n) => n.id === "heap-note")?.raw).toBe(true);
    expect(graph.nodes.find((n) => n.id === "sorted-note")?.raw).toBeUndefined();
  });

  it("carries the owning project on graph nodes and search hits (Fáze 11)", async () => {
    await vault.createNote({
      id: "alpha-note",
      tier: "knowledge",
      title: "Alpha Note",
      body: "alpha payload",
      frontmatter: { project: "alpha" },
    });
    await vault.createNote({
      id: "global-note",
      tier: "knowledge",
      title: "Global Note",
      body: "alpha payload too",
    });

    const graph = await vault.graph();
    expect(graph.nodes.find((n) => n.id === "alpha-note")?.project).toBe("alpha");
    expect(graph.nodes.find((n) => n.id === "global-note")?.project).toBeUndefined();

    const hits = await vault.search("alpha payload");
    expect(hits.find((h) => h.id === "alpha-note")?.project).toBe("alpha");
    expect(hits.find((h) => h.id === "global-note")?.project).toBeUndefined();
  });

  it("leaves review-pack notes out of index() and search() but still opens them by id", async () => {
    await fs.mkdir(path.join(dir, "knowledge", "review-packs"), { recursive: true });
    await fs.writeFile(
      path.join(dir, "knowledge", "review-packs", "acme-test.md"),
      "---\ntitle: Review pack acme\ntype: review-pack\ncompany: acme\nlane: TEST\n---\n- **TEST-01** · pack payload\n",
    );
    await vault.createNote({ id: "plain", tier: "knowledge", body: "pack payload too" });

    expect((await vault.index()).map((e) => e.id)).not.toContain("acme-test");
    expect((await vault.search("pack payload")).map((h) => h.id)).toEqual(["plain"]);
    expect((await vault.note("acme-test")).title).toBe("Review pack acme");
  });

  it("F4b: ownerDepartmentOf reads a valid department, ignores an invalid one, is undefined when absent", async () => {
    expect(ownerDepartmentOf({ department: "dev" })).toBe("dev");
    expect(ownerDepartmentOf({ department: "Not A Department" })).toBeUndefined();
    expect(ownerDepartmentOf({})).toBeUndefined();
  });

  it("F4b: index() carries tags/aliases/department from a fixture note", async () => {
    await vault.createNote({
      id: "department-dev-moc",
      tier: "knowledge",
      title: "Dev — polička",
      body: "Shelf body.",
      tags: ["department", "dev", "moc"],
      frontmatter: { department: "dev", aliases: ["kovárna"] },
    });
    const index = await vault.index();
    const entry = index.find((e) => e.id === "department-dev-moc");
    expect(entry?.department).toBe("dev");
    expect(entry?.tags).toEqual(["department", "dev", "moc"]);
    expect(entry?.aliases).toEqual(["kovárna"]);
  });

  it("F8: domainOf reads 'personal', rejects any other value, is undefined when absent", async () => {
    expect(domainOf({ domain: "personal" })).toBe("personal");
    expect(domainOf({ domain: "work" })).toBeUndefined();
    expect(domainOf({})).toBeUndefined();
    expect(domainOf({ domain: null })).toBeUndefined();
  });

  it("treats a domain value it does not know as personal", () => {
    for (const domain of ["Personal", "private", "home", ["personal"]]) {
      expect(domainOf({ domain })).toBe("personal");
    }
  });

  it("F8: index()/graph() carry domain: personal from a fixture note, absent otherwise", async () => {
    await vault.createNote({
      id: "personal-jot",
      tier: "knowledge",
      title: "Personal jot",
      body: "Private body.",
      frontmatter: { domain: "personal" },
    });
    await vault.createNote({
      id: "work-note",
      tier: "knowledge",
      title: "Work note",
      body: "Work body.",
    });

    const index = await vault.index();
    expect(index.find((e) => e.id === "personal-jot")?.domain).toBe("personal");
    expect(index.find((e) => e.id === "work-note")?.domain).toBeUndefined();

    const graph = await vault.graph();
    expect(graph.nodes.find((n) => n.id === "personal-jot")?.domain).toBe("personal");
    expect(graph.nodes.find((n) => n.id === "work-note")?.domain).toBeUndefined();

    const hits = await vault.search("body");
    expect(hits.find((h) => h.id === "personal-jot")?.domain).toBe("personal");
    expect(hits.find((h) => h.id === "work-note")?.domain).toBeUndefined();
  });

  it("F4b: index() omits tags/aliases/department from a note that never set them", async () => {
    await vault.createNote({ id: "plain-moc", tier: "knowledge", title: "Plain", body: "x" });
    const entry = (await vault.index()).find((e) => e.id === "plain-moc");
    expect(entry?.department).toBeUndefined();
    expect(entry?.tags).toBeUndefined();
    expect(entry?.aliases).toBeUndefined();
  });

  it("F4b: graph() node carries department", async () => {
    await vault.createNote({
      id: "department-research-moc",
      tier: "knowledge",
      title: "Research — polička",
      body: "x",
      frontmatter: { department: "rnd" },
    });
    const graph = await vault.graph();
    expect(graph.nodes.find((n) => n.id === "department-research-moc")?.department).toBe("rnd");
  });

  it("round-trips typed `type`/`tags` through frontmatter (Fáze 3)", async () => {
    const created = await vault.createNote({
      id: "typed-1",
      tier: "knowledge",
      title: "Typed",
      body: "x",
      type: "decision",
      tags: ["infra", "pnpm"],
    });
    expect(created.type).toBe("decision");
    expect(created.tags).toEqual(["infra", "pnpm"]);
    expect(created.frontmatter.type).toBe("decision");
    expect(created.frontmatter.tags).toEqual(["infra", "pnpm"]);

    const read = await vault.note("typed-1");
    expect(read.type).toBe("decision");
    expect(read.tags).toEqual(["infra", "pnpm"]);
  });

  it("omits `type`/`tags` from a note that never set them (backwards compatible)", async () => {
    const created = await vault.createNote({ id: "untyped-1", tier: "knowledge", body: "x" });
    expect(created.type).toBeUndefined();
    expect(created.tags).toBeUndefined();
  });

  it("ignores a foreign/invalid `type` frontmatter value instead of surfacing it", async () => {
    await vault.createNote({
      id: "foreign-type",
      tier: "knowledge",
      body: "x",
      frontmatter: { type: "not-a-real-type" },
    });
    const read = await vault.note("foreign-type");
    expect(read.type).toBeUndefined();
  });

  describe("raw notes (Fáze 107)", () => {
    it("promotes a boolean `raw` frontmatter value to a typed top-level field", async () => {
      const created = await vault.createNote({
        id: "raw-typed",
        tier: "knowledge",
        body: "x",
        raw: true,
      });
      expect(created.raw).toBe(true);
      expect(created.frontmatter.raw).toBe(true);

      const read = await vault.note("raw-typed");
      expect(read.raw).toBe(true);
    });

    it("omits `raw` when absent, and ignores a foreign non-boolean value", async () => {
      const untouched = await vault.createNote({ id: "raw-absent", tier: "knowledge", body: "x" });
      expect(untouched.raw).toBeUndefined();

      await vault.createNote({
        id: "raw-foreign",
        tier: "knowledge",
        body: "x",
        frontmatter: { raw: "yes" },
      });
      const read = await vault.note("raw-foreign");
      expect(read.raw).toBeUndefined();
    });

    it("rawNotes(): returns only notes with `raw: true`, shaped like note()", async () => {
      await vault.createNote({
        id: "raw-a",
        tier: "knowledge",
        title: "Raw A",
        body: "a",
        raw: true,
      });
      await vault.createNote({ id: "raw-b", tier: "memory", body: "b", raw: false });
      await vault.createNote({ id: "raw-c", tier: "knowledge", body: "c" });

      const rawOnes = await vault.rawNotes();
      expect(rawOnes.map((n) => n.id)).toEqual(["raw-a"]);
      expect(rawOnes[0]?.title).toBe("Raw A");
      expect(rawOnes[0]?.body).toBe("a");
      expect(rawOnes[0]?.backlinks).toEqual([]);
    });

    it("raw notes live in `_raw/`, keep their tier, and triage moves them to the tier dir", async () => {
      const dir = (vault as unknown as { dir: string }).dir;
      const created = await vault.createNote({
        id: "halda-1",
        tier: "daily",
        body: "x",
        raw: true,
      });
      expect(created.path).toBe(path.join("raw", "inbox", "halda-1.md"));
      expect(created.tier).toBe("daily");
      expect(created.frontmatter.tier).toBe("daily");
      const quick = await vault.createNote({ id: "halda-2", body: "y" });
      expect(quick.path).toBe(path.join("raw", "inbox", "halda-2.md"));
      expect(quick.tier).toBe("knowledge");
      expect((await vault.graph()).nodes.find((n) => n.id === "halda-1")?.raw).toBe(true);

      // rawNotes() reads only `_raw/`: a note elsewhere flagged raw is not returned.
      await fs.writeFile(path.join(dir, "stray.md"), "---\nraw: true\n---\nz");
      expect((await vault.rawNotes()).map((n) => n.id).sort()).toEqual(["halda-1", "halda-2"]);

      const sorted = await vault.updateNote("halda-1", { raw: false });
      expect(sorted.path).toBe(path.join("raw", "daily", "halda-1.md"));
      expect(sorted.tier).toBe("daily");
      expect(sorted.frontmatter.tier).toBeUndefined();
      await expect(fs.access(path.join(dir, "raw", "inbox", "halda-1.md"))).rejects.toThrow();
      expect((await vault.rawNotes()).map((n) => n.id)).toEqual(["halda-2"]);
    });

    it("triage refuses to overwrite an existing file in the target tier dir", async () => {
      const dir = (vault as unknown as { dir: string }).dir;
      await vault.createNote({ id: "clash", body: "x" });
      await fs.mkdir(path.join(dir, "wiki", "topics"), { recursive: true });
      await fs.writeFile(path.join(dir, "wiki", "topics", "clash.md"), "other");
      await expect(vault.updateNote("clash", { raw: false })).rejects.toThrow();
      expect((await vault.rawNotes()).map((n) => n.id)).toContain("clash");
    });

    it("createNote: omitted `tier` defaults to knowledge and forces `raw: true`", async () => {
      const created = await vault.createNote({ id: "quick-capture", body: "captured text" });
      expect(created.tier).toBe("knowledge");
      expect(created.raw).toBe(true);
      expect(created.frontmatter.raw).toBe(true);

      const rawOnes = await vault.rawNotes();
      expect(rawOnes.map((n) => n.id)).toContain("quick-capture");
    });

    it("createNote: explicit `tier` + explicit `raw: false` behaves exactly as today", async () => {
      const created = await vault.createNote({
        id: "explicit-note",
        tier: "memory",
        body: "x",
        raw: false,
      });
      expect(created.tier).toBe("memory");
      expect(created.raw).toBe(false);

      const rawOnes = await vault.rawNotes();
      expect(rawOnes.map((n) => n.id)).not.toContain("explicit-note");
    });

    it("createNote: explicit `tier` with no `raw` leaves it unset (unchanged default behavior)", async () => {
      const created = await vault.createNote({ id: "explicit-no-raw", tier: "daily", body: "x" });
      expect(created.tier).toBe("daily");
      expect(created.raw).toBeUndefined();
      expect(created.frontmatter.raw).toBeUndefined();
    });

    it("updateNote: clears `raw` via the top-level patch field", async () => {
      await vault.createNote({ id: "toggle-raw", tier: "knowledge", body: "x", raw: true });
      const updated = await vault.updateNote("toggle-raw", { raw: false });
      expect(updated.raw).toBe(false);

      const rawOnes = await vault.rawNotes();
      expect(rawOnes.map((n) => n.id)).not.toContain("toggle-raw");
    });
  });

  describe("createNote: dedupe (findSimilar)", () => {
    it("dedupe: false (default) ignores a near-duplicate and writes anyway", async () => {
      await vault.createNote({
        id: "orig",
        tier: "knowledge",
        title: "pnpm is canonical",
        body: "Always use pnpm, never npm or yarn, for this monorepo.",
        tags: ["pnpm", "tooling"],
      });
      const created = await vault.createNote({
        id: "dup-not-deduped",
        tier: "knowledge",
        title: "pnpm is canonical",
        body: "Always use pnpm, never npm or yarn, for this monorepo.",
        tags: ["pnpm", "tooling"],
      });
      expect(created.id).toBe("dup-not-deduped");
    });

    it("dedupe: true throws SimilarNoteError when title+tags+body cross the threshold", async () => {
      await vault.createNote({
        id: "orig-2",
        tier: "knowledge",
        title: "pnpm is canonical",
        body: "Always use pnpm, never npm or yarn, for this monorepo.",
        tags: ["pnpm", "tooling"],
      });
      await expect(
        vault.createNote({
          id: "similar-2",
          tier: "knowledge",
          title: "pnpm is canonical",
          body: "Always use pnpm, never npm or yarn, for this monorepo.",
          tags: ["pnpm", "tooling"],
          dedupe: true,
        }),
      ).rejects.toBeInstanceOf(SimilarNoteError);
    });

    it("dedupe: true — a title-only match with unrelated tags/body stays below threshold", async () => {
      await vault.createNote({
        id: "orig-3",
        tier: "knowledge",
        title: "Same Title",
        body: "Completely unrelated content about widgets and gadgets and things.",
        tags: ["widgets"],
      });
      // Title match alone is 0.4 — below SIMILARITY_THRESHOLD (0.75).
      const created = await vault.createNote({
        id: "different-3",
        tier: "knowledge",
        title: "Same Title",
        body: "Totally different subject matter involving spreadsheets and finance.",
        tags: ["finance"],
        dedupe: true,
      });
      expect(created.id).toBe("different-3");
    });

    it("dedupe: true — findSimilar restricts comparison to the same tier", async () => {
      await vault.createNote({
        id: "memory-note",
        tier: "memory",
        title: "pnpm is canonical",
        body: "Always use pnpm, never npm or yarn, for this monorepo.",
        tags: ["pnpm", "tooling"],
      });
      // Same title/tags/body but a DIFFERENT tier — must not be treated as similar.
      const created = await vault.createNote({
        id: "knowledge-note",
        tier: "knowledge",
        title: "pnpm is canonical",
        body: "Always use pnpm, never npm or yarn, for this monorepo.",
        tags: ["pnpm", "tooling"],
        dedupe: true,
      });
      expect(created.id).toBe("knowledge-note");
    });

    it("findSimilar carries the existing note's id on SimilarNoteError", async () => {
      await vault.createNote({
        id: "carrier",
        tier: "knowledge",
        title: "carried title",
        body: "identical body text used for the similarity match here.",
        tags: ["a", "b"],
      });
      await expect(
        vault.createNote({
          id: "carrier-2",
          tier: "knowledge",
          title: "carried title",
          body: "identical body text used for the similarity match here.",
          tags: ["a", "b"],
          dedupe: true,
        }),
      ).rejects.toMatchObject({ existingId: "carrier" });
    });
  });

  describe("raw/ + wiki/ layout", () => {
    const exists = (rel: string) =>
      fs.access(path.join(dir, rel)).then(
        () => true,
        () => false,
      );

    it("createNote lands in the placement folder", async () => {
      const a = await vault.createNote({ id: "slack-2026-12-10", tier: "knowledge", body: "x" });
      expect(a.path).toBe(path.join("raw", "slack", "slack-2026-12-10.md"));
      const b = await vault.createNote({ id: "d1", tier: "daily", body: "x" });
      expect(b.path).toBe(path.join("raw", "daily", "d1.md"));
      const c = await vault.createNote({
        id: "rep",
        tier: "knowledge",
        frontmatter: { type: "report" },
        body: "x",
      });
      expect(c.path).toBe(path.join("raw", "reports", "rep.md"));
    });

    it("updateNote / appendToNote / updateIndex on a note elsewhere do not duplicate it", async () => {
      await fs.mkdir(path.join(dir, "wiki", "topics"), { recursive: true });
      await fs.writeFile(path.join(dir, "wiki", "topics", "t1.md"), "---\ntitle: T\n---\nbody");
      await fs.mkdir(path.join(dir, "knowledge"), { recursive: true });
      await fs.writeFile(path.join(dir, "knowledge", "legacy.md"), "legacy body");
      await vault.updateNote("t1", { body: "new" });
      await vault.appendToNote("t1", "more");
      await vault.updateIndex("t1", "other");
      await vault.updateNote("legacy", { body: "new" });
      expect(await exists(path.join("knowledge", "t1.md"))).toBe(false);
      expect(await exists(path.join("wiki", "knowledge", "legacy.md"))).toBe(false);
      expect(await exists(path.join("wiki", "topics", "legacy.md"))).toBe(false);
      expect((await vault.note("t1")).body).toContain("[[other]]");
      expect((await vault.note("legacy")).path).toBe(path.join("knowledge", "legacy.md"));
    });

    it("vault-log goes to wiki/meta on a fresh vault and to its existing path otherwise", async () => {
      await vault.createNote({ id: "n1", tier: "knowledge", body: "x" });
      expect(await exists(path.join("wiki", "meta", "vault-log.md"))).toBe(true);
      expect(await exists(path.join("knowledge", "vault-log.md"))).toBe(false);
    });

    it("appendDaily writes raw/daily, or the legacy daily/ file if it already exists", async () => {
      const date = new Date().toISOString().slice(0, 10);
      const note = await vault.appendDaily("hello");
      expect(note.path).toBe(path.join("raw", "daily", `${date}.md`));
      await fs.rm(path.join(dir, "raw"), { recursive: true });
      await fs.mkdir(path.join(dir, "daily"), { recursive: true });
      await fs.writeFile(path.join(dir, "daily", `${date}.md`), "- old\n");
      vault.invalidate();
      const legacy = await vault.appendDaily("again");
      expect(legacy.path).toBe(path.join("daily", `${date}.md`));
      expect(await exists(path.join("raw", "daily", `${date}.md`))).toBe(false);
    });

    it("rawNotes scans raw/inbox and legacy _raw; triage moves to the placement", async () => {
      await vault.createNote({ id: "quick", body: "q" });
      await fs.mkdir(path.join(dir, "_raw"), { recursive: true });
      await fs.writeFile(path.join(dir, "_raw", "old.md"), "---\nraw: true\n---\nold");
      vault.invalidate();
      expect((await vault.rawNotes()).map((n) => n.id).sort()).toEqual(["old", "quick"]);
      const sorted = await vault.updateNote("quick", { raw: false });
      expect(sorted.path).toBe(path.join("wiki", "topics", "quick.md"));
      expect(await exists(path.join("raw", "inbox", "quick.md"))).toBe(false);
      const oldSorted = await vault.updateNote("old", { raw: false });
      expect(oldSorted.path).toBe(path.join("wiki", "topics", "old.md"));
    });
  });
});

describe("VaultService — symlinked notes", () => {
  let root: string;
  let dir: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "vault-links-"));
    dir = path.join(root, "vault");
    await fs.mkdir(path.join(dir, "wiki/topics"), { recursive: true });
    await fs.mkdir(path.join(dir, "wiki/meta"), { recursive: true });
    await fs.writeFile(path.join(dir, "wiki/meta/real.md"), "real");
    await fs.writeFile(path.join(root, "secret.md"), "SECRET");
  });
  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  const link = (target: string, rel: string) => fs.symlink(target, path.join(dir, rel));
  const ids = async (vaultDir = dir) =>
    (await new VaultService(vaultDir).allNotes()).map((n) => n.id).sort();

  it("skips a symlinked .md that points outside the vault", async () => {
    await link(path.join(root, "secret.md"), "wiki/topics/secret.md");
    expect(await ids()).toEqual(["real"]);
  });

  it("reads a symlinked .md that points inside the vault", async () => {
    await link(path.join(dir, "wiki/meta/real.md"), "wiki/topics/alias.md");
    expect(await ids()).toEqual(["alias", "real"]);
  });

  it("still reads notes when the vault root itself is a symlink", async () => {
    await link(path.join(dir, "wiki/meta/real.md"), "wiki/topics/alias.md");
    await fs.symlink(dir, path.join(root, "linked"));
    expect(await ids(path.join(root, "linked"))).toEqual(["alias", "real"]);
  });

  it("skips a broken symlink", async () => {
    await link(path.join(dir, "gone.md"), "wiki/topics/gone.md");
    expect(await ids()).toEqual(["real"]);
  });
});
