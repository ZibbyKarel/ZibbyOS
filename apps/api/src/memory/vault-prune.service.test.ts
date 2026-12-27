import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VaultPruneService, extractPointers } from "./vault-prune.service";
import { VaultService } from "./vault.service";

const NOW = new Date("2026-12-10T10:00:00");

describe("VaultPruneService", () => {
  let dir: string;
  let vault: VaultService;
  let svc: VaultPruneService;
  const write = async (rel: string, body: string, fm = "") => {
    await fs.mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
    await fs.writeFile(path.join(dir, rel), `---\n${fm}---\n${body}`, "utf8");
  };
  const exists = (rel: string) =>
    fs.access(path.join(dir, rel)).then(
      () => true,
      () => false,
    );

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "vault-prune-"));
    vault = new VaultService(dir);
    await vault.onModuleInit();
    svc = new VaultPruneService(vault);
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  const seed = async () => {
    await write(
      "raw/slack/slack-2026-08-01.md",
      "Thread https://acme.slack.com/archives/C1/p123, see https://docs.example/a.\n",
      "ingested: 2026-08-02\n",
    );
    await write("raw/slack/slack-2026-08-02.md", "old but not ingested\n");
    await write("raw/slack/slack-2026-12-01.md", "recent\n", "ingested: 2026-12-02\n");
    await write(
      "raw/runs/generated-book.md",
      "Path: /Users/me/out/book.pdf\n",
      "date: 2026-10-01\n",
    );
    await write("raw/runs/generated-new.md", "fresh\n", "date: 2026-12-05\n");
    await write(
      "raw/runs/distilled-a.md",
      "x\n",
      "ingested: 2026-09-01\ndistilledAt: 2026-08-01\n",
    );
    await write(
      "raw/reports/audit.md",
      "`path: ~/repo/audit.md`\n",
      "ingested: 2026-08-02\ndate: 2026-08-01\n",
    );
    await write("raw/daily/briefing-2026-08-01.md", "b\n", "ingested: 2026-08-02\n");
    await write("raw/daily/2026-01-01.md", "day log\n");
    await write("raw/inbox/quick.md", "");
    await write("wiki/topics/old.md", "", "date: 2020-01-01\n");
    await write("projects/p/p.md", "", "date: 2020-01-01\n");
    await write("root-note.md", "");
    await write("raw/reports/empty-report.md", "  \n", "date: 2026-12-09\n");
  };

  it("dryRun deletes nothing and writes no ledger", async () => {
    await seed();
    expect(await svc.run({ dryRun: true, now: NOW })).toMatch(/^vault-prune:6\//);
    expect(await exists("raw/slack/slack-2026-08-01.md")).toBe(true);
    expect(await exists("wiki/meta/source-ledger.md")).toBe(false);
  });

  it("deletes only eligible notes and ledgers their pointers first", async () => {
    await seed();
    expect(await svc.run({ now: NOW })).toMatch(/^vault-prune:6\/\d+$/);
    for (const gone of [
      "raw/slack/slack-2026-08-01.md",
      "raw/runs/generated-book.md",
      "raw/runs/distilled-a.md",
      "raw/reports/audit.md",
      "raw/daily/briefing-2026-08-01.md",
      "raw/reports/empty-report.md",
    ]) {
      expect(await exists(gone), gone).toBe(false);
    }
    for (const kept of [
      "raw/slack/slack-2026-08-02.md",
      "raw/slack/slack-2026-12-01.md",
      "raw/runs/generated-new.md",
      "raw/daily/2026-01-01.md",
      "raw/inbox/quick.md",
      "wiki/topics/old.md",
      "projects/p/p.md",
      "root-note.md",
    ]) {
      expect(await exists(kept), kept).toBe(true);
    }
    const ledger = await vault.note("source-ledger");
    expect(ledger.frontmatter.type).toBe("ledger");
    expect(ledger.body).toContain("## 2026-12");
    expect(ledger.body).toContain(
      "- slack-2026-08-01 — slack-2026-08-01 (2026-08-01): https://acme.slack.com/archives/C1/p123, https://docs.example/a",
    );
    expect(ledger.body).toContain("`/Users/me/out/book.pdf`");
    expect(ledger.body).toContain("`~/repo/audit.md`");
    expect(ledger.body).toMatch(/- empty-report — empty-report \(2026-12-09\)\n/);
    // the cache was invalidated: deletions are visible immediately
    expect((await vault.allNotes()).some((n) => n.id === "slack-2026-08-01")).toBe(false);
    // second run is a no-op
    expect(await svc.run({ now: NOW })).toBe("vault-prune:0/0");
  });

  it("rewrites links to deleted ids in non-raw notes only", async () => {
    await seed();
    await write("raw/runs/generated-old.md", "", "date: 2026-10-01\n");
    await write(
      "wiki/departments/department-x-moc.md",
      "- [[generated-old]] and [[raw/runs/generated-old|the run]] and [[generated-new]]\n",
      "title: X\n",
    );
    await write("wiki/topics/clean.md", "no links\n");
    await write("raw/daily/2026-02-02.md", "saw [[generated-old]]\n");
    await svc.run({ now: NOW });
    const moc = await vault.note("department-x-moc");
    expect(moc.body).toContain(
      "[[source-ledger|generated-old]] and [[source-ledger|the run]] and [[generated-new]]",
    );
    expect(moc.title).toBe("X");
    expect((await vault.note("2026-02-02")).body).toContain("[[generated-old]]");
  });

  it("keeps a lesson that a run adds while the links are rewritten", async () => {
    await seed();
    await write(
      "projects/acme/acme.md",
      "see [[generated-book]]\n",
      "type: project\nid: acme\nproject: acme\n",
    );
    const allNotes = vault.allNotes.bind(vault);
    let scans = 0;
    vi.spyOn(vault, "allNotes").mockImplementation(async () => {
      const notes = await allNotes();
      // The second scan feeds the rewrite: a run finishes right after it.
      if (++scans === 2) await vault.appendLessons("acme", ["- 2026-12-10 · r1 · LESSON"]);
      return notes;
    });
    await svc.run({ now: NOW });
    const raw = await fs.readFile(path.join(dir, "projects/acme/acme.md"), "utf8");
    expect(raw).toContain("[[source-ledger|generated-book]]");
    expect(raw).toContain("LESSON");
  });

  it("dryRun rewrites no links", async () => {
    await seed();
    await write("wiki/topics/l.md", "[[generated-book]]\n");
    await svc.run({ dryRun: true, now: NOW });
    expect((await vault.note("l")).body).toContain("[[generated-book]]");
  });

  it("extractPointers finds urls, Path/Root lines and absolute paths", () => {
    const n = {
      id: "x",
      title: "x",
      body: "Root: /Users/a/proj\nsee https://a.b/c). and ~/notes/x.md.",
      frontmatter: { path: "out/file.md" },
    } as never;
    expect(extractPointers(n)).toEqual([
      "https://a.b/c",
      "`/Users/a/proj`",
      "`out/file.md`",
      "`~/notes/x.md`",
    ]);
  });
});
