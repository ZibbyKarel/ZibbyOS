import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import type { Ctx } from "./ctx.ts";
import { modelCover } from "./model-cover.ts";
import { createMockImageProvider } from "./providers/mock.ts";
import type { ImageItem } from "./providers/image.ts";
import type { Run } from "./providers/proc.ts";
import { tmpCtx } from "./testkit.ts";

vi.spyOn(console, "log").mockImplementation(() => undefined);

const HANDOFF = "# Model\n\nupstream handoff text\n";
const reply = (passed: boolean, differences: string[]) => ({
  code: 0,
  stderr: "",
  stdout: JSON.stringify({
    result: "```json\n" + JSON.stringify({ passed, differences }) + "\n```",
    total_cost_usd: 0.01,
  }),
});

async function setup(): Promise<{ ctx: Ctx; model: string; publish: string }> {
  const ctx = tmpCtx();
  const model = path.join(ctx.cwd, "model-3d");
  fs.mkdirSync(path.join(model, "previews"), { recursive: true });
  fs.mkdirSync(path.join(model, "model"), { recursive: true });
  await sharp({ create: { width: 1600, height: 1200, channels: 3, background: "#888" } })
    .png()
    .toFile(path.join(model, "previews", "hero-a.png"));
  const publish = path.join(model, "model", "publish.json");
  fs.writeFileSync(
    publish,
    JSON.stringify(
      {
        title: "Desk hook",
        summary: "hooks",
        description: "Text.",
        images: ["previews/hero-a.png"],
        imagesNote: "n",
      },
      null,
      2,
    ) + "\n",
  );
  fs.writeFileSync(path.join(ctx.cwd, "model.md"), HANDOFF);
  return { ctx, model, publish };
}

describe("model-cover", () => {
  it("retries after a rejection, approves attempt 2, and is idempotent", async () => {
    const { ctx, model, publish } = await setup();
    const prompts: string[] = [];
    const inner = createMockImageProvider(ctx.env);
    const image = {
      ...inner,
      generateBatch: (items: ImageItem[], dir: string) => {
        prompts.push(...items.map((i) => i.prompt));
        return inner.generateBatch(items, dir);
      },
    };
    let n = 0;
    const run: Run = async () => (++n === 1 ? reply(false, ["extra rib"]) : reply(true, []));
    const args = ["model-3d", "--handoff", "model.md"];
    expect(await modelCover(args, ctx, { run, image })).toBe(0);

    const meta = JSON.parse(fs.readFileSync(path.join(model, "checks/ai-cover/meta.json"), "utf8"));
    expect(meta.attempts).toHaveLength(2);
    expect(prompts[1]).toContain("extra rib");
    const cover = await sharp(path.join(model, "previews/ai-cover.png")).metadata();
    expect([cover.width, cover.height]).toEqual([1600, 1200]);
    const pub = JSON.parse(fs.readFileSync(publish, "utf8"));
    expect(pub.images).toEqual(["previews/ai-cover.png", "previews/hero-a.png"]);
    expect(pub.coverImage).toBe("previews/ai-cover.png");
    expect(pub.description).toContain("The cover image is an AI visualization");
    const report = fs.readFileSync(path.join(ctx.cwd, "cover-report.md"), "utf8");
    expect(report.startsWith(HANDOFF + "\n\n## AI cover\n")).toBe(true);
    expect(report).toContain("extra rib");
    expect(report).toContain("<verdict>pass</verdict>");

    n = 1;
    expect(await modelCover(args, ctx, { run, image })).toBe(0);
    const again = JSON.parse(fs.readFileSync(publish, "utf8"));
    expect(again.images).toEqual(pub.images);
    expect(again.description).toBe(pub.description);
  });

  it("writes no cover when every round is rejected", async () => {
    const { ctx, model, publish } = await setup();
    const before = fs.readFileSync(publish);
    const run: Run = async () => reply(false, ["wrong holes"]);
    expect(await modelCover(["model-3d", "--handoff", "model.md"], ctx, { run })).toBe(0);
    expect(fs.existsSync(path.join(model, "previews/ai-cover.png"))).toBe(false);
    expect(fs.readFileSync(publish).equals(before)).toBe(true);
    expect(fs.readFileSync(path.join(ctx.cwd, "cover-report.md"), "utf8")).toContain(
      "<verdict>pass</verdict>",
    );
  });
});
