import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { REMOVED_ENV_VARS, RENAMED_ENV_VARS } from "./removed-env";

const SRC = path.resolve(__dirname, "..");

/** Every production source file of the API (tests and fixtures excluded). */
function productionFiles(): string[] {
  return (readdirSync(SRC, { recursive: true }) as string[])
    .filter((f) => /\.(ts|mjs)$/.test(f) && !/\.test\.ts$|fixture/.test(f))
    .map((f) => path.join(SRC, f));
}

/** `file:line` of every read of one of `names` from the environment. */
function envReads(files: string[], names: readonly string[]): string[] {
  const alternatives = names.join("|");
  const read = new RegExp(
    `\\b(?:process\\.env|env)(?:\\.(?:${alternatives})\\b|\\[["'\`](?:${alternatives})["'\`]\\])` +
      `|\\bintEnv\\(["'](?:${alternatives})["']`,
  );
  return files.flatMap((file) =>
    readFileSync(file, "utf8")
      .split("\n")
      .flatMap((line, i) => (read.test(line) ? [`${path.relative(SRC, file)}:${i + 1}`] : [])),
  );
}

describe("per-store env overrides", () => {
  it("no production file reads one", () => {
    expect(envReads(productionFiles(), REMOVED_ENV_VARS)).toEqual([]);
  });

  it("no production file reads a pre-TEST_ switch name", () => {
    expect(envReads(productionFiles(), Object.keys(RENAMED_ENV_VARS))).toEqual([]);
  });

  it("the Playwright API server runs in demo mode", () => {
    const config = readFileSync(path.resolve(SRC, "../../../playwright.config.ts"), "utf8");
    expect(config).toContain('TEST_AGENT_RUNNER_MODE: "demo"');
  });
});
