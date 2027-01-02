#!/usr/bin/env node
// `pnpm test` entry. The full Vitest suite (~1 400 files, ~150 s, saturates every
// core) belongs to CI. Locally it only runs when scoped to files/filters, or when
// explicitly forced with ALLOW_FULL=1. Works for any agent or human — no tool hooks.
import { spawnSync } from "node:child_process";

const args = process.argv.slice(2);
const forced = process.env.CI === "true" || process.env.ALLOW_FULL === "1";

if (args.length === 0 && !forced) {
  console.error(
    [
      "pnpm test: refusing to run the FULL suite locally — CI runs it.",
      "Scope it to what you touched, e.g.:",
      "  pnpm test path/to/file.test.ts",
      "  pnpm exec vitest run <path> --project web",
      "Genuinely need everything (pre-handoff only)? ALLOW_FULL=1 pnpm test",
    ].join("\n"),
  );
  process.exit(2);
}

const r = spawnSync("pnpm", ["exec", "vitest", "run", ...args], { stdio: "inherit" });
process.exit(r.status ?? 1);
