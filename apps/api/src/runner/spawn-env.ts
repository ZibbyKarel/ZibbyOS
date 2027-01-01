import { storedSecretDirs } from "../shared/agent-sandbox";
import * as os from "node:os";
import * as path from "node:path";
import { agentBaseEnv } from "../shared/agent-env";
import type { RunSpec } from "./runner-core.types";

/**
 * Env var naming the directory the approval hook and the core exchange their
 * `intent-request.json` / `intent-decision.json` through. We set it explicitly to the
 * run's sandbox cwd on spawn rather than letting the hook guess from the Bash call's
 * own cwd — that cwd is the *granted target directory* (an `--add-dir` the agent
 * operates on), so the hook would otherwise drop the request where the core never
 * watches, stranding the gate. The hook reads this first (see claude-approval-hook.mjs).
 */
export const INTENT_DIR_ENV = "ZIBBY_INTENT_DIR";

/**
 * Env var listing (`path.delimiter`-separated) the run's free zone — where the
 * approval hook lets file effects through ungated: the checkout it spawns in, its
 * sandbox, every `--add-dir` grant and the temp dirs. Anything outside still asks.
 */
export const FREE_DIRS_ENV = "ZIBBY_FREE_DIRS";

/**
 * Env listing (`path.delimiter`-separated) the data-dir directories that hold stored secrets:
 * integration, MCP, AI-provider and project credentials, the `.secrets` bearers and the chat
 * dir (live chat MCP bearers) — {@link storedSecretDirs}. The approval hook denies agent reads of
 * them, and the agent sandbox denies them at the OS level (audit leads 8/9).
 */
export const SECRET_DIRS_ENV = "ZIBBY_SECRET_DIRS";

/**
 * Env carrying a run's extra free-zone dirs (`path.delimiter`-separated). opencode has
 * no `--add-dir`, so its grants ride here and {@link freeDirs} folds them in.
 */
export const GRANT_DIRS_ENV = "ZIBBY_GRANT_DIRS";

/** System dirs every run may freely use (scratch + `/etc`, which needs root anyway). */
export const SHARED_FREE_DIRS = [os.tmpdir(), "/tmp", "/var/tmp", "/etc"];

/** The free zone of one run — see {@link FREE_DIRS_ENV}. */
export function freeDirs(
  spec: Pick<RunSpec, "cwd" | "spawnCwd" | "args" | "env" | "engine">,
): string {
  const granted = spec.args.flatMap((a, i) => (a === "--add-dir" ? [spec.args[i + 1] ?? ""] : []));
  // An opencode run has no `--add-dir`; its grants ride GRANT_DIRS_ENV instead (set by
  // the builder over the project env). Never read on claude, where `env` is project env.
  if (spec.engine === "opencode") {
    granted.push(...(spec.env?.[GRANT_DIRS_ENV]?.split(path.delimiter) ?? []));
  }
  const dirs = [spec.cwd, spec.spawnCwd ?? "", ...granted, ...SHARED_FREE_DIRS];
  return [...new Set(dirs.filter(Boolean))].join(path.delimiter);
}

/**
 * The env an agent process is spawned with: sanitized process.env, then the per-run
 * env, then the gate pins. {@link agentBaseEnv} deletes the operator-token keys last,
 * so a project secret with the same name cannot reintroduce them.
 */
export function agentSpawnEnv(
  spec: Pick<RunSpec, "cwd" | "spawnCwd" | "args" | "env" | "engine">,
  opencode?: OpencodeRunFiles,
): NodeJS.ProcessEnv {
  const env = agentBaseEnv({
    // Runs spawn with --setting-sources "" (no project source), so the target
    // repo's CLAUDE.md only loads as an --add-dir (see ClaudeRunOptions.contextDir).
    CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: "1",
    ...spec.env,
    [INTENT_DIR_ENV]: spec.cwd,
    [FREE_DIRS_ENV]: freeDirs(spec),
    [SECRET_DIRS_ENV]: storedSecretDirs().join(path.delimiter),
  });
  if (spec.engine !== "opencode") return env;
  const claudePath = process.env.OPENCODE_CLAUDE_PATH ?? process.env.CLAUDE_BIN;
  // No inherited or project OPENCODE_* reaches the run; only ours.
  for (const key of Object.keys(env)) if (key.startsWith("OPENCODE_")) delete env[key];
  return {
    ...env,
    OPENCODE_DISABLE_PROJECT_CONFIG: "1",
    // The gate judges paths against the dir the run really spawned in. opencode takes
    // its project dir from $PWD (verified 2.2.7), not from the process cwd, so an
    // inherited PWD would put the session in the API's dir while the gate judges here.
    ZIBBY_GATE_CWD: spec.spawnCwd ?? spec.cwd,
    PWD: spec.spawnCwd ?? spec.cwd,
    // The `claude-agent/*` provider runs `claude`: the same binary the native engine
    // spawns (`CLAUDE_BIN` ?? PATH). Only the API's own env, never a project's.
    ...(claudePath ? { OPENCODE_CLAUDE_PATH: claudePath } : {}),
    ...(opencode ? { OPENCODE_CONFIG: opencode.config, ZIBBY_GATE_LOG: opencode.gateLog } : {}),
  };
}

/** Where an opencode run's config and gate decision log live (see {@link RunnerCore}). */
export interface OpencodeRunFiles {
  config: string;
  gateLog: string;
}
