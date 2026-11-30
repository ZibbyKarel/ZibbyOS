import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import sharp from "sharp";
import { z } from "zod";
import { appendCost, envNum, readJson, writeJson } from "./ctx.ts";
import type { Ctx } from "./ctx.ts";
import { createImageProvider } from "./providers/index.ts";
import type { ImageProvider } from "./providers/image.ts";
import { run as defaultRun } from "./providers/proc.ts";
import type { Run } from "./providers/proc.ts";

const CAPTION = "AI visualization of the CAD model - not a photo of a print";
const NOTE =
  "- The cover image is an AI visualization generated from the CAD render, not a photo of a print. Every other image is a CAD render.";
const COVER_REL = "previews/ai-cover.png";

const JudgeSchema = z.object({ passed: z.boolean(), differences: z.array(z.string()) });

interface Attempt {
  attempt: number;
  file?: string;
  passed: boolean;
  differences: string[];
  error?: string;
}

/** Injectable for tests: the judge's process runner and the image provider. */
export interface ModelCoverDeps {
  run?: Run;
  image?: ImageProvider;
}

const generatePrompt = (title: string, summary: string, prev: string[]): string =>
  `Turn this CAD render into a realistic photo of the same object 3D-printed in PLA (${title}: ${summary}). Keep the object's geometry EXACTLY as in the render: same outline, proportions, thickness, number and position of holes, slots, ribs, text and edges, same camera angle and framing. Do not add, remove, bend or reshape any feature. Only change material, lighting and surroundings. A plain grey helper body in the render is context (e.g. a desk or a wall) and may become that real object.${prev.length ? ` The previous attempt was rejected: ${prev.join("; ")}. Fix exactly that.` : ""}`;

const judgePrompt = (render: string, photo: string): string =>
  `Image 1 (${render}) is a CAD render and the ground truth for the geometry. Image 2 (${photo}) is an AI-generated photo that must show the same object. Use the Read tool to view both images. List every geometric difference of the main object: missing or extra feature, changed proportions or thickness, different count/position/shape of holes, slots, ribs, changed text, different viewing angle. Ignore material, colour, lighting, background, and what the grey context body became. Also flag any visible text, logo or watermark that is not on the model. Reply ONLY with one \`\`\`json block {"passed": boolean, "differences": string[]}; passed only when differences is empty.`;

async function judge(
  ctx: Ctx,
  run: Run,
  render: string,
  photo: string,
): Promise<{ passed: boolean; differences: string[]; costUsd: number; error?: string }> {
  const model = ctx.env.PF_VISION_MODEL || "sonnet";
  const timeoutMs = Number(ctx.env.PF_HAIKU_TIMEOUT_MS) || 240_000;
  const reject = (error: string, costUsd = 0) => ({
    passed: false,
    differences: [error],
    costUsd,
    error,
  });
  let r;
  try {
    r = await run(
      "claude",
      [
        "-p",
        "--model",
        model,
        "--output-format",
        "json",
        "--allowedTools",
        "Read",
        "--permission-mode",
        "dontAsk",
        "--no-session-persistence",
        "--setting-sources",
        "",
        "--add-dir",
        path.dirname(render),
        "--add-dir",
        path.dirname(photo),
      ],
      { stdin: judgePrompt(render, photo), timeoutMs },
    );
  } catch (e) {
    // A timeout is a rejected attempt; a missing binary is too (cover is optional).
    return reject(`judge failed: ${(e as Error).message}`);
  }
  if (r.code !== 0) return reject(`claude exited ${r.code}: ${r.stderr.slice(0, 200)}`);
  let cost = 0;
  try {
    const env = JSON.parse(r.stdout) as { result?: string; total_cost_usd?: number };
    cost = env.total_cost_usd ?? 0;
    const text = env.result ?? "";
    const m = /```json[^\n]*\n([\s\S]*?)```/i.exec(text);
    const v = JudgeSchema.parse(JSON.parse(m ? (m[1] ?? "") : text));
    return {
      passed: v.passed && v.differences.length === 0,
      differences: v.differences,
      costUsd: cost,
    };
  } catch (e) {
    return reject(`judge reply unusable: ${(e as Error).message.slice(0, 200)}`, cost);
  }
}

async function finalImage(approved: string, out: string): Promise<void> {
  const w = 1600;
  const h = 1200;
  const bar = 64;
  const overlay = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect y="${h - bar}" width="${w}" height="${bar}" fill="black" fill-opacity="0.65"/><text x="${w / 2}" y="${h - bar / 2 + 11}" font-family="Helvetica, Arial, sans-serif" font-size="32" fill="white" text-anchor="middle">${CAPTION}</text></svg>`;
  const base = await sharp(approved).resize(w, h, { fit: "cover" }).png().toBuffer();
  fs.mkdirSync(path.dirname(out), { recursive: true });
  await sharp(base)
    .composite([{ input: Buffer.from(overlay) }])
    .png()
    .toFile(out);
}

function updatePublish(file: string): void {
  const pub = readJson(file) as Record<string, unknown>;
  const images = Array.isArray(pub.images) ? (pub.images as string[]) : [];
  pub.images = [COVER_REL, ...images.filter((i) => i !== COVER_REL)];
  pub.coverImage = COVER_REL;
  const desc = typeof pub.description === "string" ? pub.description : "";
  if (!desc.includes(NOTE)) pub.description = `${desc}\n${NOTE}\n`;
  writeJson(file, pub);
}

export async function modelCover(
  argv: string[],
  ctx: Ctx,
  deps: ModelCoverDeps = {},
): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      handoff: { type: "string" },
      report: { type: "string", default: "cover-report.md" },
      rounds: { type: "string" },
    },
  });
  const usage =
    "usage: product-factory model-cover [model-dir] --handoff <file> [--report f] [--rounds N]";
  if (!values.handoff) throw new Error(usage);
  const handoffFile = path.resolve(ctx.cwd, values.handoff);
  if (!fs.existsSync(handoffFile))
    throw new Error(`${usage} (handoff not found: ${values.handoff})`);
  const handoff = fs.readFileSync(handoffFile, "utf8");
  const dir = path.resolve(
    ctx.cwd,
    positionals[0] ?? path.join(ctx.env.ZIBBY_RUN_DIR ?? ctx.cwd, "model-3d"),
  );
  const rounds = values.rounds ? Number(values.rounds) : envNum(ctx, "PF_COVER_ROUNDS", 3);
  const run = deps.run ?? defaultRun;
  const attempts: Attempt[] = [];
  let approved: Attempt | undefined;
  let reason = "";

  const previews = path.join(dir, "previews");
  const list = (re: RegExp): string[] =>
    fs.existsSync(previews)
      ? fs
          .readdirSync(previews)
          .filter((f) => re.test(f))
          .sort()
      : [];
  const src = list(/^hero-.*\.png$/)[0] ?? list(/-iso\.png$/)[0];
  const publishFile = path.join(dir, "model", "publish.json");

  if (!src) reason = "no CAD render found in previews/ (hero-*.png or *-iso.png)";
  else if (!fs.existsSync(publishFile)) reason = "model/publish.json not found";
  else {
    const render = path.join(previews, src);
    const pub = readJson(publishFile) as { title?: string; summary?: string };
    const outDir = path.join(dir, "checks", "ai-cover");
    const env = { ...ctx.env, PF_OPENAI_SIZE: ctx.env.PF_OPENAI_SIZE || "1600x1200" };
    let prev: string[] = [];
    try {
      const image = deps.image ?? createImageProvider(env);
      for (let n = 1; n <= rounds && !approved; n++) {
        const at: Attempt = { attempt: n, passed: false, differences: [] };
        attempts.push(at);
        try {
          const [res] = await image.generateBatch(
            [
              {
                key: "photo-cover",
                prompt: generatePrompt(pub.title ?? "3D model", pub.summary ?? "", prev),
                seed: 1000 + n,
                width: 1600,
                height: 1200,
                referenceImages: [render],
                attempt: n,
              },
            ],
            outDir,
          );
          if (!res) throw new Error("provider returned no image");
          const file = path.join(outDir, `attempt-${String(n).padStart(3, "0")}.png`);
          fs.renameSync(res.file, file);
          at.file = path.relative(dir, file);
          appendCost(ctx, {
            source: "image",
            provider: image.id,
            model: image.model,
            costUsd: res.costUsd,
            durationMs: res.durationMs,
          });
          const t0 = performance.now();
          const v = await judge(ctx, run, render, file);
          appendCost(ctx, {
            source: "vision",
            provider: "claude",
            model: ctx.env.PF_VISION_MODEL || "sonnet",
            costUsd: v.costUsd,
            durationMs: Math.round(performance.now() - t0),
          });
          at.passed = v.passed;
          at.differences = v.differences;
          if (v.error) at.error = v.error;
          prev = v.differences;
        } catch (e) {
          at.error = (e as Error).message;
          at.differences = [at.error];
          prev = [];
        }
        if (at.passed) approved = at;
      }
    } catch (e) {
      // provider could not even be created (unknown id)
      reason = (e as Error).message;
    }
    writeJson(path.join(outDir, "meta.json"), { source: path.relative(dir, render), attempts });
    if (approved?.file) {
      await finalImage(path.join(dir, approved.file), path.join(dir, COVER_REL));
      updatePublish(publishFile);
    } else if (!reason) {
      reason = `all ${attempts.length} attempt(s) rejected or failed`;
    }
  }

  const report = [
    handoff,
    "",
    "## AI cover",
    "",
    approved
      ? `Result: approved attempt ${approved.attempt}. Cover: ${path.join(dir, COVER_REL)}`
      : `Result: none (${reason}). No ai-cover.png written, publish.json untouched; publishers use the hero render as the cover.`,
    "",
    ...attempts.map(
      (a) =>
        `- attempt ${a.attempt}: ${a.passed ? "passed" : "rejected"}${a.differences.length ? ` - ${a.differences.join("; ")}` : ""}`,
    ),
    "",
    "<verdict>pass</verdict>",
    "",
  ].join("\n");
  // Report starts with the handoff verbatim, which downstream phases need.
  fs.writeFileSync(path.resolve(ctx.cwd, values.report), report);
  console.log(
    approved ? `ai cover approved (attempt ${approved.attempt})` : `no ai cover: ${reason}`,
  );
  return 0;
}
