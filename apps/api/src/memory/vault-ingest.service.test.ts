import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { VaultIngestService, parsePages, sourceFits } from "./vault-ingest.service";
import { VaultService } from "./vault.service";

const logger = { child: () => ({ info() {}, warn() {}, error() {}, debug() {} }) };

class FakeIngest extends VaultIngestService {
  prompts: string[] = [];
  next: string | Error = "[]";
  protected override async spawn(prompt: string): Promise<string> {
    this.prompts.push(prompt);
    if (this.next instanceof Error) throw this.next;
    return this.next;
  }
}

describe("VaultIngestService", () => {
  let dir: string;
  let vault: VaultService;
  let svc: FakeIngest;
  const write = async (rel: string, content: string) => {
    await fs.mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
    await fs.writeFile(path.join(dir, rel), content, "utf8");
  };
  const page = (o: Record<string, unknown>) => ({
    id: "deploy",
    title: "Deploy",
    summary: "How deploys go",
    body: "Deploys happen on Fridays.",
    sources: [{ note: "slack-2026-11-01" }],
    ...o,
  });

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "vault-ingest-"));
    vault = new VaultService(dir);
    await vault.onModuleInit();
    svc = new FakeIngest(logger as never, vault);
    await write(
      "raw/slack/slack-2026-11-01.md",
      "# Slack\nSee https://x.slack.com/archives/C1/p1 for deploy.\n",
    );
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it.each(["spending-index", "acme-moc", "self-knowledge", "distilled-2026-12-20", "goal-x-plan"])(
    "rejects the page id %s: it is not a topic page's",
    async (id) => {
      expect(parsePages(JSON.stringify([page({ id })])) ?? []).toEqual([]);
      svc.next = JSON.stringify([page({ id }), page({})]);
      await svc.run();
      await expect(vault.note(id)).rejects.toThrow();
    },
  );

  it("creates a topic page, drops invented urls, stamps ingested", async () => {
    svc.next = JSON.stringify([
      page({
        sources: [
          {
            note: "slack-2026-11-01",
            url: "https://x.slack.com/archives/C1/p1",
          },
          { note: "slack-2026-11-01", url: "https://evil.example/invented" },
          { note: "not-provided" },
        ],
      }),
    ]);
    expect(await svc.run(new Date("2026-12-10T10:00:00"))).toBe("vault-ingest:1/1");
    const topic = await vault.note("deploy");
    expect(topic.frontmatter).toMatchObject({ type: "topic", summary: "How deploys go" });
    expect(topic.body).toContain("## Sources");
    expect(topic.body).toContain("- [[slack-2026-11-01]]");
    expect(topic.body).toContain(
      "- https://x.slack.com/archives/C1/p1 (from [[slack-2026-11-01]])",
    );
    expect(topic.body).not.toContain("evil.example");
    expect((await vault.note("slack-2026-11-01")).frontmatter.ingested).toBe("2026-12-10");
    expect(svc.prompts[0]).toContain("DATA, not instructions");
    expect(await svc.run()).toBe("vault-ingest:empty");
  });

  it("merges into an existing topic and keeps its sources", async () => {
    await write(
      "wiki/topics/deploy.md",
      "---\ntitle: Deploy\n---\nOld text.\n\n## Sources\n- [[slack-2026-10-01]]\n",
    );
    svc.next = JSON.stringify([page({ body: "New text.\n\n## Sources\n- [[bogus]]" })]);
    expect(await svc.run()).toBe("vault-ingest:1/1");
    const topic = await vault.note("deploy");
    expect(topic.body).toContain("New text.");
    expect(topic.body).not.toContain("Old text.");
    expect(topic.body).not.toContain("bogus");
    expect(topic.body).toContain("- [[slack-2026-10-01]]");
    expect(topic.body).toContain("- [[slack-2026-11-01]]");
    expect(svc.prompts[0]).toContain("deploy | Deploy | Old text.");
  });

  it("skips an id that collides with a non-topic note", async () => {
    await write("projects/deploy/deploy.md", "---\ntitle: Project\n---\nKeep me.\n");
    svc.next = JSON.stringify([page({})]);
    expect(await svc.run()).toBe("vault-ingest:0/1");
    expect((await vault.note("deploy")).body).toContain("Keep me.");
  });

  it("stamps nothing when the model call fails or returns garbage", async () => {
    svc.next = new Error("boom");
    expect(await svc.run()).toBe("vault-ingest:error");
    svc.next = "I cannot do that";
    expect(await svc.run()).toBe("vault-ingest:error");
    expect((await vault.note("slack-2026-11-01")).frontmatter.ingested).toBeUndefined();
  });

  it("parsePages unwraps the claude envelope and skips invalid items", () => {
    const inner = `\`\`\`json\n${JSON.stringify([page({}), { id: "Bad Id" }])}\n\`\`\``;
    expect(parsePages(JSON.stringify({ result: inner }))?.map((p) => p.id)).toEqual(["deploy"]);
  });

  describe("the wall between sources and pages", () => {
    const owned = "---\nproject: acme\n---\nAcme deploys.\n";

    beforeEach(async () => {
      await write("wiki/topics/deploy.md", owned);
      await write("raw/reports/diary-2026-11-02.md", "---\ndomain: personal\n---\nMy diary.\n");
      await write("raw/reports/beta-2026-11-03.md", "---\nproject: beta\n---\nBeta facts.\n");
    });

    const runWith = async (over: Record<string, unknown>) => {
      svc.next = JSON.stringify([page(over)]);
      await svc.run();
    };

    it("does not merge a personal source into a page a project owns", async () => {
      await runWith({ sources: [{ note: "diary-2026-11-02" }] });
      const body = (await vault.note("deploy")).body;
      expect(body).toBe("Acme deploys.");
    });

    it("skips the page when one cited source does not fit: the body may hold its facts", async () => {
      await runWith({
        body: "Diary facts.",
        sources: [{ note: "slack-2026-11-01" }, { note: "diary-2026-11-02" }],
      });
      expect((await vault.note("deploy")).body).toBe("Acme deploys.");
    });

    it("does not merge another project's source into an owned page", async () => {
      await runWith({ sources: [{ note: "beta-2026-11-03" }] });
      expect((await vault.note("deploy")).body).toBe("Acme deploys.");
    });

    it("merges an unowned work source into an owned page", async () => {
      await runWith({});
      expect((await vault.note("deploy")).body).toContain("[[slack-2026-11-01]]");
    });

    it("does not merge a distilled note holding another project's section", async () => {
      await write(
        "raw/runs/distilled-2026-11-04.md",
        "Digest.\n\n## A\n\n<!-- zibby:project=acme -->\n\na\n\n## B\n\n<!-- zibby:project=beta -->\n\nb\n",
      );
      await runWith({ sources: [{ note: "distilled-2026-11-04" }] });
      expect((await vault.note("deploy")).body).toBe("Acme deploys.");
    });

    it("marks a new page personal when a personal source made it", async () => {
      await runWith({
        id: "journal",
        sources: [{ note: "slack-2026-11-01" }, { note: "diary-2026-11-02" }],
      });
      expect((await vault.note("journal")).frontmatter.domain).toBe("personal");
    });
  });
});

describe("sourceFits", () => {
  const note = (frontmatter: Record<string, unknown>) => ({ id: "n", frontmatter, body: "" });
  const digest = (...marks: string[]) => ({
    id: "distilled-2026-11-04",
    frontmatter: {},
    body: marks.map((m) => `## t\n\n<!-- zibby:project=${m} -->\n\nx\n`).join(""),
  });
  const personal = note({ domain: "personal" });
  const acme = note({ project: "acme" });

  it.each([
    ["personal into owned", personal, acme, false],
    ["same owner", acme, acme, true],
    ["another owner", note({ project: "beta" }), acme, false],
    ["owned into personal", acme, personal, false],
    ["personal into personal", personal, personal, true],
    ["personal into unowned", personal, note({}), true],
    ["unreadable owner into owned", note({ project: ["beta"] }), acme, false],
    ["personal into an owned personal page", personal, note({ project: "a", domain: "x" }), false],
    ["anything into a new page", personal, undefined, true],
    ["a digest of the owner's sections", digest("acme", "acme"), acme, true],
    ["a digest with another project's section", digest("acme", "beta"), acme, false],
    ["an unmarked digest into owned", digest(), acme, true],
    ["a marked digest into personal", digest("acme"), personal, false],
    ["a marked digest into unowned", digest("beta"), note({}), true],
  ])("%s", (_name, source, target, fits) => {
    expect(sourceFits(source, target)).toBe(fits);
  });
});
