import { promises as fs } from "node:fs";
import * as path from "node:path";
import { type IntendedAction, IntendedActionSchema } from "@zibby/contracts";
import { writeFileAtomic } from "../shared/file-storage";
import type { ScopedLogger } from "../shared/logging/logger.service";
import type { BaseRun } from "./runner-core.types";
import { isAlive } from "./run-process";
import { RunDirFiles } from "./run-dir-files";

/** The decision file a paused child polls for, written into its sandbox `cwd`. */
const INTENT_DECISION_FILE = "intent-decision.json";

/**
 * Called when a live run announces a mid-run action with an external effect (a
 * `INTENT {json}` line on stdout — Variant B). The handler evaluates the action
 * and steers the run via {@link RunnerCore.allowIntent} / {@link RunnerCore.denyIntent}
 * / {@link RunnerCore.holdForApproval}; the child blocks on a decision file until it
 * does. Wired by the agent runner (the core is entity-agnostic); other runners omit it.
 */
export type IntentHandler = (
  runId: string,
  action: IntendedAction,
  cwd: string,
) => void | Promise<void>;

/**
 * The request file a real `claude -p` run's PreToolUse approval hook writes into the
 * coordination directory to announce a destructive action (the file-based equivalent
 * of the stdout `INTENT` line a demo child prints). {@link wire} watches that dir for
 * it and routes it through the same {@link IntentHandler}.
 */
const INTENT_REQUEST_FILE = "intent-request.json";

/** The hook's per-run lock: holds the pid of the hook currently waiting on a decision. */
const INTENT_LOCK_FILE = "intent.lock";

/** The pid in `lockFile`, or null when the lock is missing or unreadable. */
async function readGateLockHolder(lockFile: string): Promise<number | null> {
  const raw = await fs.readFile(lockFile, "utf8").catch(() => null);
  const pid = Number(raw?.trim());
  return Number.isInteger(pid) && pid > 0 ? pid : null;
}

/** What the intent channel needs of a live run. */
export interface IntentHandle {
  run: Pick<BaseRun, "runId" | "cwd">;
  intentTimer?: NodeJS.Timeout;
}

/** The file channel between a live run's approval hook and the core: requests in, decisions out. */
export class IntentChannel {
  constructor(
    private readonly files: RunDirFiles,
    private readonly onIntent?: IntentHandler,
    private readonly logger?: ScopedLogger,
  ) {}

  /**
   * Poll a live run's sandbox `cwd` for the approval hook's `intent-request.json`.
   * On appearance: consume it, parse it as an {@link IntendedAction}, and hand it to
   * the {@link IntentHandler} — the same path the stdout `INTENT` line takes. The
   * handler then writes the decision via {@link writeIntentDecision} (into `cwd`),
   * which the blocking hook polls for. Removing the request file lets a later
   * destructive command in the same run raise a fresh request.
   */
  watchIntentRequest(handle: IntentHandle): void {
    if (!this.onIntent) return;
    const reqFile = path.join(handle.run.cwd, INTENT_REQUEST_FILE);
    const lockFile = path.join(handle.run.cwd, INTENT_LOCK_FILE);
    const timer = setInterval(() => {
      void fs
        .readFile(reqFile, "utf8")
        .then(async (raw) => {
          const holder = await readGateLockHolder(lockFile);
          await fs.rm(reqFile, { force: true }).catch(() => {});
          if (holder === null || !isAlive(holder)) {
            // The hook that wrote this request is gone (it timed out, or died with the
            // previous API's run): nobody is waiting on a decision, so don't raise one.
            await fs.rm(lockFile, { force: true }).catch(() => {});
            this.logger?.info("dropped a stale intent request", { runId: handle.run.runId });
            return;
          }
          let action: IntendedAction | undefined;
          let data: unknown;
          try {
            data = JSON.parse(raw);
            const parsed = IntendedActionSchema.safeParse(data);
            if (parsed.success) action = parsed.data;
          } catch {
            // Malformed request → ignore; the hook will time out to a safe deny.
          }
          // The decision must echo the request's nonce (the schema strips it). Persisted
          // beside the sidecar so a decision made after an API restart still matches.
          const nonce =
            data && typeof data === "object" ? (data as { nonce?: unknown }).nonce : undefined;
          const nonceFile = this.files.intentNonceFile(handle.run.runId);
          await (
            typeof nonce === "string"
              ? writeFileAtomic(nonceFile, nonce, 0o600)
              : fs.rm(nonceFile, { force: true })
          ).catch(() => {});
          if (action) {
            this.logger?.info("run announced intent", {
              runId: handle.run.runId,
              action: action.action,
              tool: action.tool,
            });
            await this.onIntent?.(handle.run.runId, action, handle.run.cwd);
          }
        })
        .catch(() => {
          // No request file yet (ENOENT) — the common case between polls.
        });
    }, 200);
    timer.unref?.();
    handle.intentTimer = timer;
  }

  /** Stop the intent-request watcher for a run (on terminal status / teardown). */
  stopIntentWatch(handle: IntentHandle): void {
    if (handle.intentTimer) {
      clearInterval(handle.intentTimer);
      handle.intentTimer = undefined;
    }
  }

  /**
   * Write the decision a Variant B child is polling for, into its sandbox `cwd`, echoing
   * the pending request's nonce (the hook ignores any other). Atomic: the hook drops an
   * unreadable decision as malformed, so a torn write would lose the real one.
   */
  async writeIntentDecision(handle: IntentHandle, decision: "allow" | "deny"): Promise<void> {
    const nonceFile = this.files.intentNonceFile(handle.run.runId);
    const nonce = await fs.readFile(nonceFile, "utf8").catch(() => "");
    await writeFileAtomic(
      path.join(handle.run.cwd, INTENT_DECISION_FILE),
      JSON.stringify(nonce ? { decision, nonce } : { decision }),
    ).catch(() => {});
    await fs.rm(nonceFile, { force: true }).catch(() => {});
  }
}
