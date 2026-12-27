import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { VaultIngestService, parsePages } from "./vault-ingest.service";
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
});
