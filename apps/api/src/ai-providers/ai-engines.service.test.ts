import { describe, expect, it } from "vitest";
import { AiProvidersUsageSchema } from "@zibby/contracts";
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  freeInCatalog,
  mapOpencodeStats,
  markFree,
  parseProviders,
  resolveBin,
} from "./ai-engines.service";

describe("resolveBin", () => {
  it("finds the first executable on PATH, skips non-executables, null when absent", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "resolve-bin-"));
    const a = path.join(dir, "a");
    const b = path.join(dir, "b");
    await fs.mkdir(a);
    await fs.mkdir(b);
    await fs.writeFile(path.join(a, "tool"), "x", { mode: 0o644 });
    await fs.writeFile(path.join(b, "tool"), "x", { mode: 0o755 });
    const pathEnv = [a, b].join(path.delimiter);
    expect(await resolveBin("tool", pathEnv)).toBe(path.join(b, "tool"));
    expect(await resolveBin("missing", pathEnv)).toBeNull();
    expect(await resolveBin(path.join(b, "tool"), "")).toBe(path.join(b, "tool"));
    await fs.rm(dir, { recursive: true, force: true });
  });
});

// Shape of `opencode stats --json --days 30 --models` (v2.0.12), values made up.
const STATS = JSON.stringify({
  range: { days: 30 },
  sessions: 4,
  steps: 12,
  tokens: { input: 50000, output: 1200, reasoning: 300, cache: { read: 4000, write: 10 } },
  cost: 0.42,
  tools: { shell: 3 },
  models: [
    {
      model: { id: "big-pickle", providerID: "opencode", variant: null },
      steps: 9,
      tokens: { input: 40000, output: 1000, reasoning: 300, cache: { read: 4000, write: 10 } },
      cost: 0,
    },
    {
      model: { id: "claude-sonnet-4", providerID: "anthropic", variant: "high" },
      steps: 3,
      tokens: { input: 10000, output: 200, reasoning: 0, cache: { read: 0, write: 0 } },
      cost: 0.42,
    },
  ],
});

describe("mapOpencodeStats", () => {
  it("maps totals and per-model usage onto the contract", () => {
    const usage = mapOpencodeStats(STATS);
    expect(usage.available).toBe(true);
    expect(usage.totals).toEqual({
      steps: 12,
      costUsd: 0.42,
      tokens: { input: 50000, output: 1200, reasoning: 300, cacheRead: 4000, cacheWrite: 10 },
    });
    expect(usage.models).toHaveLength(2);
    expect(usage.models[0]).toMatchObject({
      providerId: "opencode",
      modelId: "big-pickle",
      steps: 9,
    });
    expect(usage.models[0]).not.toHaveProperty("variant");
    expect(usage.models[1]).toMatchObject({
      providerId: "anthropic",
      variant: "high",
      costUsd: 0.42,
    });
    expect(AiProvidersUsageSchema.parse({ days: 30, opencode: usage })).toBeTruthy();
  });

  it("reports unavailable with zeros when opencode can't be read", () => {
    for (const out of [null, "not json"]) {
      const usage = mapOpencodeStats(out);
      expect(usage).toMatchObject({ available: false, models: [] });
      expect(usage.totals.costUsd).toBe(0);
    }
  });
});

describe("parseProviders", () => {
  it("unions logged-in providers with the model prefixes", () => {
    expect(parseProviders("[]", ["opencode/big-pickle"])).toEqual(["opencode"]);
    expect(parseProviders('[{"id":"anthropic"},"openai"]', ["opencode/a"])).toEqual([
      "anthropic",
      "openai",
      "opencode",
    ]);
    expect(parseProviders("garbage", ["x/y"])).toEqual(["x"]);
  });
});

// Shape of `opencode api GET /api/model` (v2.0.12): one priced entry per model.
const price = (n: number) => [{ input: n, output: n, cache: { read: n, write: n } }];
const CATALOG = JSON.stringify({
  data: [
    { id: "big-pickle", providerID: "opencode", cost: price(0) },
    { id: "beam-free", providerID: "opencode", cost: price(0.1) },
    { id: "no-price", providerID: "opencode" },
    { id: "gpt-5", providerID: "openai", cost: price(0) },
    { id: "claude-sonnet-4", providerID: "anthropic", cost: price(3) },
    // claude-agent on a Claude Code login: `cost: []` (v2.2.7); an API-key login is priced.
    // `variants: [{ id, settings }]` (v2.2.7) — A26 exposes the ids.
    {
      id: "haiku",
      providerID: "claude-agent",
      cost: [],
      variants: [{ id: "low", settings: { effort: "low" } }, { id: "high" }],
    },
    { id: "sonnet", providerID: "claude-agent", cost: price(3) },
  ],
});

describe("markFree", () => {
  it("is free only for an opencode-provider model whose every catalog price is 0", () => {
    expect(
      markFree(
        [
          "opencode/big-pickle",
          "opencode/beam-free",
          "opencode/no-price",
          "openai/gpt-5",
          "anthropic/claude-sonnet-4",
          "opencode/unlisted-free",
          "opencode/unlisted",
          "claude-agent/haiku",
          "claude-agent/sonnet",
          "claude-agent/unlisted",
        ],
        freeInCatalog(CATALOG),
      ),
    ).toEqual([
      { id: "opencode/big-pickle", free: true, subscription: false, variants: [] },
      { id: "opencode/beam-free", free: false, subscription: false, variants: [] }, // priced, despite -free
      { id: "opencode/no-price", free: false, subscription: false, variants: [] }, // no cost = not free
      { id: "openai/gpt-5", free: false, subscription: false, variants: [] }, // zero cost, not opencode
      { id: "anthropic/claude-sonnet-4", free: false, subscription: false, variants: [] },
      { id: "opencode/unlisted-free", free: true, subscription: false, variants: [] }, // id rule
      { id: "opencode/unlisted", free: false, subscription: false, variants: [] },
      { id: "claude-agent/haiku", free: false, subscription: true, variants: ["low", "high"] }, // Claude login
      { id: "claude-agent/sonnet", free: false, subscription: false, variants: [] }, // API key = paid
      { id: "claude-agent/unlisted", free: false, subscription: false, variants: [] }, // unknown = paid
    ]);
  });

  it("falls back to the opencode -free id rule when the catalog can't be read", () => {
    for (const out of [null, "garbage", '{"data":[]}']) {
      expect(freeInCatalog(out)).toBeNull();
    }
    expect(markFree(["opencode/a-free", "opencode/big-pickle", "openai/x-free"], null)).toEqual([
      { id: "opencode/a-free", free: true, subscription: false, variants: [] },
      { id: "opencode/big-pickle", free: false, subscription: false, variants: [] },
      { id: "openai/x-free", free: false, subscription: false, variants: [] },
    ]);
  });
});

describe("cleanVersion", () => {
  it("drops ANSI codes and keeps the first non-empty line", async () => {
    const { cleanVersion } = await import("./ai-engines.service");
    expect(cleanVersion("\n\u001b[1mopencode\u001b[0m 1.2.3\nmore\n")).toBe("opencode 1.2.3");
    expect(cleanVersion("0.9.1\n")).toBe("0.9.1");
  });
});
