import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve, sep } from "node:path";
import "reflect-metadata";
import { RM_TEMP, tempDataRoot } from "./src/shared/data-root-seed.fixture";

// Run inside a ZIBBY agent run (ZIBBY_INTENT_DIR is always set by agentSpawnEnv): the
// live run's coordination env leaked into tests and the hook test wrote fixtures into
// the LIVE stage's intent dir, so the live API denied a fixture intent and killed the
// agent's own process group. Drop the run/API-scoped vars so the isolation below applies.
if (process.env.ZIBBY_INTENT_DIR) {
  for (const key of Object.keys(process.env)) {
    if (
      /^(ZIBBY_|OPENCODE_)/.test(key) ||
      ["PORT", "CANVAS_PORT", "CORS_ORIGIN", "CLAUDE_BIN"].includes(key)
    ) {
      delete process.env[key];
    }
  }
}

/**
 * Phase 12.5 — global e2e isolation barrier (the meta-circular safety net).
 *
 * 26 of 28 e2e suites boot the full `AppModule`; only a couple isolate their
 * loop/data dirs. Without a global data-root override every un-isolated suite
 * reads and writes the repo's REAL `apps/api/data` — so one suite's workflow/loop
 * run is `reconstruct()`ed by the next suite that boots (the cross-suite flake),
 * and a run would drive a REAL `claude` from inside the test run. That is exactly the "target IS ZIBBY" collapse the
 * Phase 12 RCA names. This setup runs once per forked test FILE (vitest forks
 * each file into its own process), before any `AppModule` boots, and hard-isolates
 * three things — each with `??=` so a suite that already chose its own value wins:
 *
 *   1. `ZIBBY_DATA_DIR` → a fresh temp root (every store resolves under it).
 *   2. `TEST_AGENT_RUNNER_MODE` → `demo` (`dotenv`/`ConfigModule` never overrides an
 *      already-set process.env var).
 *   3. `CLAUDE_BIN` → the token-free fake (the agent runner has no demo mode, so a
 *      reconstructed agent-maker loop must never reach real claude).
 *
 * The temp data root is SEEDED from the real data dir (agents, workflows, skills,
 * projects, vault, gate-rules/mandate/budget/POLICY) so suites that read seeds
 * keep passing — but every volatile/runtime subtree (`runs/`, `loops`, `goals`, `tasks`,
 * `activity`, `approvals`, `channels`, `proposals`, `credentials`, `budget-ledger`)
 * is filtered out, so nothing reconstructible is ever copied in.
 */

const cleanups: Array<() => void> = [];

// Fail closed: only a root inside the OS temp dir is accepted from the outer environment, so a
// shell that exports the live `ZIBBY_DATA_DIR` or a recipes clone can never be written by a test.
const insideTmp = (dir: string | undefined) => !!dir && resolve(dir).startsWith(tmpdir() + sep);
if (process.env.ZIBBY_RECIPES_DIR && !insideTmp(process.env.ZIBBY_RECIPES_DIR))
  delete process.env.ZIBBY_RECIPES_DIR;
if (!insideTmp(process.env.ZIBBY_DATA_DIR)) cleanups.push(tempDataRoot("all").cleanup);

// Phase 12.7: pin a per-file temp worktree root so run worktrees are cut OUTSIDE
// the data tree AND cleaned up — a test's `fs.rm(runsDir)` can no longer race a
// live worktree (the standing `ENOTEMPTY` cleanup flake).
if (!process.env.ZIBBY_WORKTREE_ROOT) {
  const dir = mkdtempSync(join(tmpdir(), "zibby-worktrees-"));
  process.env.ZIBBY_WORKTREE_ROOT = dir;
  cleanups.push(() => rmSync(dir, RM_TEMP));
}

// The fake channel adapter is gated on TEST_CHANNEL_FAKE_DIR (no operator-facing config knob).
// Seed a per-file temp dir so every booted AppModule resolves the offline fake adapter
// for every integration kind — the global default that the old `channelAdapterMode:
// "fake"` test config used to provide. A suite drives fixtures by overriding this env.
if (!process.env.TEST_CHANNEL_FAKE_DIR) {
  const dir = mkdtempSync(join(tmpdir(), "zibby-channel-fake-"));
  process.env.TEST_CHANNEL_FAKE_DIR = dir;
  cleanups.push(() => rmSync(dir, RM_TEMP));
}

// Demo workflow stages, whatever the outer shell or `.env` says: the real engine is the
// default now. A suite that needs the real-stage path sets another value together with a fake bin.
process.env.TEST_AGENT_RUNNER_MODE = "demo";

// Approvals mutations require the operator token; pin one so e2e suites can decide approvals.
process.env.ZIBBY_OPERATOR_TOKEN ??= "test-operator-token";
// todo-39: pin the instance token so no suite writes the real ~/.config/zibby/instance-token.
// `=`, not `??=`: a blank shell value would otherwise fall through to the real file.
process.env.ZIBBY_INSTANCE_TOKEN = "test-instance-token";

// M8: keep the integration-poll retry/backoff effectively instant under test so a
// failing-poll case exercises the retry path without burning real wall-clock.
process.env.TEST_CHANNEL_POLL_BACKOFF_MS ??= "1";

// The agent runner has no demo mode: pin the token-free fake (`=`, so a real binary exported by
// the shell is never used), and shadow `claude` on PATH for a suite that unsets it.
process.env.CLAUDE_BIN = join(__dirname, "test", "fixtures", "fake-claude.mjs");
process.env.PATH = `${join(__dirname, "test", "fixtures", "no-claude")}${delimiter}${process.env.PATH}`;

process.on("exit", () => {
  for (const cleanup of cleanups) {
    try {
      cleanup();
    } catch {
      // best-effort cleanup of the temp dirs
    }
  }
});
