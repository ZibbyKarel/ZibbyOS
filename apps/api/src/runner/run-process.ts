import { sandboxAgentCommand } from "../shared/agent-sandbox";
import { spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import type { RunSpec } from "./runner-core.types";

/**
 * Vytáhne `total_cost_usd` z jednoho stream-json `result` řádku, nebo
 * `null`, pokud řádek není platný `result` event. Levný substring check
 * před `JSON.parse`, aby se neparsovaly všechny ostatní řádky výstupu.
 */
export function extractResultCost(raw: string): number | null {
  const line = raw.trim();
  if (!line.startsWith("{") || !line.includes('"total_cost_usd"')) return null;
  try {
    const evt = JSON.parse(line);
    return evt?.type === "result" && typeof evt.total_cost_usd === "number"
      ? evt.total_cost_usd
      : null;
  } catch {
    return null; // not JSON / malformed — ignore
  }
}

/**
 * Phase 49: pull the `claude` session id out of a single stream-json `system/init`
 * line (`{"type":"system","subtype":"init","session_id":"…"}`), or `null` when the
 * line isn't that event. A cheap substring guard keeps `JSON.parse` off every other
 * output line (mirrors {@link extractResultCost}); the captured id lets an
 * errored/interrupted run be re-run with `--resume` instead of reloading context.
 */
export function extractSessionId(raw: string): string | null {
  const line = raw.trim();
  if (!line.startsWith("{") || !line.includes('"session_id"')) return null;
  try {
    const evt = JSON.parse(line);
    return evt?.type === "system" && evt?.subtype === "init" && typeof evt.session_id === "string"
      ? evt.session_id
      : null;
  } catch {
    return null; // not JSON / malformed — ignore
  }
}

/** Spawn `spec` with stdout and stderr (one shared fd, `2>&1`) appended to `outFile`. */
export function spawnToFile(
  spec: RunSpec,
  env: NodeJS.ProcessEnv,
  outFile: string,
  flags: "a" | "w",
) {
  const fd = openSync(outFile, flags, 0o600);
  try {
    // `detached` puts the child in its own process group (pgid === pid on Linux),
    // so Phase 6 can probe/kill the whole group and an orphan survives a crash.
    // `stdin: "ignore"` (= `< /dev/null`) stops `claude -p` from waiting 3s for
    // piped input it will never get — its prompt arrives via `-p`, not stdin.
    // Opt-in OS sandbox (lead 3): the agent and its children can't read the token files.
    const cli = sandboxAgentCommand(spec.command, spec.args);
    const child = spawn(cli.command, cli.args, {
      // A project-targeted stage spawns inside the project checkout (context
      // loads from cwd); everything else spawns in its sandbox.
      cwd: spec.spawnCwd ?? spec.cwd,
      // Per-run env (project env/secrets) layered over process.env; the gate's
      // coordination-dir pin is applied AFTER spec.env so a project can never
      // override it (the hook must write its request where {@link watchIntentRequest}
      // watches — not into whatever `--add-dir` target the destructive command runs in).
      env,
      detached: true,
      stdio: ["ignore", fd, fd],
    });
    // The API must not be kept alive by (nor tied to) a run that may outlive it.
    child.unref();
    return child;
  } finally {
    closeSync(fd);
  }
}

export function isErrnoException(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}

/** Is a process (group leader) still alive? `kill(pid, 0)` probes without signalling. */
export function isAlive(pid: number): boolean {
  if (!pid || pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // ESRCH = no such process; EPERM = exists but not ours (still "alive").
    return isErrnoException(error) && error.code === "EPERM";
  }
}

/** Terminate a whole detached process group (negative pid targets the group). */
export function killGroup(pgid: number): void {
  if (!pgid || pgid <= 1) return;
  try {
    process.kill(-pgid, "SIGTERM");
  } catch {
    try {
      process.kill(pgid, "SIGTERM");
    } catch {
      // Already gone.
    }
  }
}
