import { sandboxAgentCommand } from "../shared/agent-sandbox";
import { type ChildProcess, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import {
  type WriteStream,
  closeSync,
  createWriteStream,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { type IntendedAction, IntendedActionSchema } from "@zibby/contracts";
import { agentBaseEnv } from "../shared/agent-env";
import { dataDir } from "../shared/data-dir";
import { writeFileAtomic } from "../shared/file-storage";
import type { ScopedLogger } from "../shared/logging/logger.service";
import { spendsClaudeSubscription } from "./ai-engine";
import { detectLimit } from "./detect-limit";
import {
  extractOpencodeCost,
  extractOpencodeSessionId,
  formatOpencodeStreamLine,
} from "./opencode-stream-format";
import type {
  BaseRun,
  KindStrategy,
  RunLogChunk,
  RunSpec,
  RunnerRunStatus,
} from "./runner-core.types";
import { isPrimaryInstance } from "../shared/instance-role";
import { type Liveness, processFingerprint, processLiveness } from "../process/process-liveness";
import { tailFile } from "../process/tail-file";
import {
  type Completion,
  type RunTailState,
  observeCompletion,
  outputPath,
  readTailState,
  removeDurableFiles,
  verdictFor,
  writeTailState,
} from "./run-durable";

/**
 * Called when a live run announces a mid-run action with an external effect (a
 * `INTENT {json}` line on stdout — Variant B). The handler evaluates the action
 * and steers the run via {@link RunnerCore.allowIntent} / {@link RunnerCore.denyIntent}
 * / {@link RunnerCore.holdForApproval}; the child blocks on a decision file until it
 * does. Wired by the agent runner (the core is entity-agnostic); other runners omit it.
 */
export { agentBaseEnv };
export type IntentHandler = (
  runId: string,
  action: IntendedAction,
  cwd: string,
) => void | Promise<void>;

/** The decision file a paused child polls for, written into its sandbox `cwd`. */
/** An agent's own "I could not finish" line, at the start of a log line (OPERATING_CONTRACT). */
const BLOCKED_STATUS = /^ZIBBY_STATUS:\s*blocked\b(.*)$/m;

const INTENT_DECISION_FILE = "intent-decision.json";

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
 * dir (live chat MCP bearers). The approval hook denies agent reads of them (audit leads 8/9).
 */
export const SECRET_DIRS_ENV = "ZIBBY_SECRET_DIRS";

/**
 * The resolved {@link SECRET_DIRS_ENV} list. Mirrors each store's own resolver
 * (`resolveCredentialsDir`, `resolveMcpCredentialsDir`, `aiProvidersDir`,
 * `resolveProjectSecretsDir`, `resolveChatDir`, the KB token file); the module files are not
 * imported here, which would pull their Nest modules into the runner.
 */
export function storedSecretDirs(): string {
  return [
    process.env.CREDENTIALS_DIR ?? dataDir("credentials"),
    process.env.MCP_CREDENTIALS_DIR ?? dataDir("mcp-credentials"),
    process.env.AI_PROVIDERS_DIR ?? dataDir("ai-providers"),
    process.env.PROJECT_SECRETS_DIR ?? dataDir("project-secrets"),
    dataDir(".secrets"),
    process.env.CHAT_DIR ?? dataDir("chat"),
  ].join(path.delimiter);
}

/**
 * Env carrying a run's extra free-zone dirs (`path.delimiter`-separated). opencode has
 * no `--add-dir`, so its grants ride here and {@link freeDirs} folds them in.
 */
export const GRANT_DIRS_ENV = "ZIBBY_GRANT_DIRS";

/**
 * An opencode run with no stdout/stderr byte (and no gate decision) for this many
 * minutes is killed as hung (default 10). opencode's standalone mode was seen to
 * hang silently; without this a workflow would wait on such a stage forever.
 */
export const OPENCODE_IDLE_ENV = "ZIBBY_OPENCODE_IDLE_MINUTES";

function opencodeIdleMs(): number {
  const min = Number(process.env[OPENCODE_IDLE_ENV]);
  return (Number.isFinite(min) && min > 0 ? min : 10) * 60_000;
}

/** System dirs every run may freely use (scratch + `/etc`, which needs root anyway). */
const SHARED_FREE_DIRS = [os.tmpdir(), "/tmp", "/var/tmp", "/etc"];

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
    [SECRET_DIRS_ENV]: storedSecretDirs(),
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

/** A run id may only contain the safe characters our filenames are built from. */
const RUN_ID_REGEX = /^[a-zA-Z0-9._-]+$/;

/** Finished runs stay in the list (and in memory) for this long after they start. */
const RETENTION_MS = 30 * 60 * 1000;

/**
 * Conservative fallback for a limit pause's `resumeAt` when neither the run's
 * output nor LimitsService named a window reset (Phase 9). Half an hour out: long
 * enough that a same-window retry won't instantly re-exhaust, short enough that an
 * idle operator's run still finishes itself.
 */
const RESUME_FALLBACK_MS = 30 * 60 * 1000;

/** How often a reattached run's process group is probed (`kill(pgid, 0)`, no signal sent). */
const DEATH_PROBE_MS = 500;
/** How often a reattached run's pid fingerprint is re-verified (catches pid reuse). */
const LIVENESS_RECHECK_MS = 15_000;
/** While a reattach could not prove liveness (`ps` failed), how often it asks again. */
const UNKNOWN_RECHECK_MS = 5_000;

/** How often a live run's parser state is persisted (only when it changed). */
const SNAPSHOT_INTERVAL_MS = 1000;

/** Hard cap on how many runs the list returns, newest first. */
const MAX_LISTED = 50;

/** Thrown when a run id is unknown or unsafe — controllers map it to a 404. */
export class RunNotFoundError extends Error {
  constructor(runId: string) {
    super(`Run "${runId}" not found`);
    this.name = "RunNotFoundError";
  }
}

interface RunHandle<R extends BaseRun> {
  run: R;
  /** The live process, when this run was started in *this* backend process. A run
   * reconstructed from disk after a restart has no child (it cannot be resumed). */
  child?: ChildProcess;
  log?: WriteStream;
  /** For an `awaiting-approval` run: the spec to spawn once it is approved. */
  pendingSpec?: RunSpec;
  /**
   * The spec this run was spawned from, kept on the live handle (Phase 9). When the
   * child dies on a usage limit, classification stashes it as a `pendingSpec` so the
   * existing spawn-boundary machinery gives restart survival + respawn for free.
   */
  spec?: RunSpec;
  /**
   * Set when a run is being torn down on purpose (a denied / rejected mid-run
   * intent). The child exits non-zero in response, but its terminal state is
   * `interrupted`, not the `error` a non-zero exit normally means.
   */
  interrupting?: boolean;
  /** Poll timer watching `cwd` for the hook's `intent-request.json` (Variant B). */
  intentTimer?: ReturnType<typeof setInterval>;
  /**
   * True for a run adopted at boot whose process outlived the previous API: there is no
   * `ChildProcess`, only the output file and a death monitor. See {@link RunnerCore.isLive}.
   */
  attached?: boolean;
  /**
   * Set by {@link RunnerCore.shutdown}: this core has let go of the run (it keeps running
   * on its own). Every `exit` / timer callback of a detached handle is a no-op.
   */
  detached?: boolean;
  /** Resolves once a settled run's sidecar is written, status emitted and files removed. */
  settled?: Promise<void>;
  /** The opencode idle watchdog interval. */
  watchdogTimer?: ReturnType<typeof setInterval>;
  /** The reattach death monitor interval. */
  monitorTimer?: ReturnType<typeof setInterval>;
  /** Unhooks this core from the child's `exit`/`error` events (shutdown). */
  unhook?: () => void;
  /** Set when the opencode idle watchdog killed the run (see {@link OPENCODE_IDLE_ENV}). */
  idleKilled?: boolean;
  /** Absolute `<runId>.out`: the file the child's stdout + stderr go to. */
  outputFile?: string;
  /** Tails {@link outputFile} into the parser. */
  tailer?: { stop(): Promise<void>; drain(): Promise<void> };
  /** `ps` start time of the child at spawn ("" when ps failed then). */
  pidFingerprint?: string;
  /** Builds the parser's current {@link RunTailState}; set by {@link RunnerCore.attachOutput}. */
  tailState?: () => RunTailState;
  /** The 1 s timer that persists {@link tailState}. */
  snapshotTimer?: ReturnType<typeof setInterval>;
  /** Tail-state writes are chained so removal can wait for the last one. */
  tailWrites?: Promise<void>;
  /** JSON of the last persisted state (minus `savedAt`), to skip unchanged snapshots. */
  lastSnapshotKey?: string;
  /** Set once snapshotting stopped (process gone / run torn down): nothing more is written. */
  durableDone?: boolean;
  /**
   * Settle this run from its exit: `code` is the child's exit code, or `undefined` when
   * its death was observed without one (the stream then decides). Both the in-process
   * `exit` event and a reattach's death monitor call this one function.
   */
  onExit?: (code: number | null | undefined) => Promise<void>;
}

/**
 * The shared execution engine behind every run kind. Spawns a child process into
 * a per-run sandbox, captures its output to a `<runId>.log`, and persists the
 * run's metadata to a `<runId>.json` sidecar — the two together survive both a
 * frontend reload and a backend restart.
 *
 * On {@link init} the registry is rebuilt from the sidecars on disk. A run is durable:
 * its child writes to `<runId>.out` and outlives this process ({@link shutdown} signals
 * nothing). A sidecar still marked `running` / `awaiting-approval` with a `.tail.json`
 * is reattached when its process lives (replaying the output from the persisted
 * offset) or settled from the file when it died (`done` only on a successful result,
 * else `interrupted`). Without a tail state (a pre-durable sidecar) the old rules
 * apply: a live process group is polled, a dead one is reconciled to `interrupted`.
 * An `awaiting-approval` run with a stashed spawn spec (a spawn-boundary pause via
 * {@link createPending}) survives restart and can still be resumed once approved;
 * without a spec or tail state there is nothing to resume → `interrupted`.
 *
 * Variant B (mid-run gating): a live child may announce an external-effect action
 * via a `INTENT {json}` stdout line and then block on a decision file in its
 * sandbox. {@link wire} parses it and calls the {@link IntentHandler}, which steers
 * the run with {@link allowIntent} / {@link denyIntent} / {@link holdForApproval}.
 * A held run flips to `awaiting-approval` *without* killing its child; {@link resume}
 * (approve) writes an `allow` decision and the child proceeds, {@link cancel}
 * (reject) writes a `deny` and the child aborts.
 *
 * The class is deliberately a plain class, not a Nest provider: per-kind wrappers
 * own the DI surface and delegate here, so liveness/restart/approval logic lives
 * in exactly one place.
 */
/**
 * Upper bound on the bytes a single {@link RunnerCore.readLog} returns. A run's
 * `.log` can grow without limit (a chatty or runaway child writes megabytes), and
 * reading `offset..EOF` in one shot meant `Buffer.alloc(size - offset)` +
 * `buf.toString("utf8")` of the whole tail — an unbounded allocation that ran the
 * heap out of memory (a several-hundred-MB tail crashed the process; a >512MB one
 * exceeds V8's max string length outright). The streaming/poll callers already
 * loop on `nextOffset` until `done`, so capping each read just drains a large
 * backlog in 1 MiB steps instead of one fatal allocation.
 */
export const MAX_LOG_READ_BYTES = 1024 * 1024;

export class RunnerCore<R extends BaseRun> {
  private readonly dir: string;
  private readonly runs = new Map<string, RunHandle<R>>();
  /**
   * Push channel behind the SSE endpoints (logs + status). Plain Node events keep
   * the core DI-free: a `status` event fires the full record on every lifecycle
   * transition, a `log` event fires a run id whenever new bytes hit its log file.
   * Subscribers (the per-kind wrappers' controllers) turn these into one
   * `Observable<MessageEvent>` each, replacing the old per-client interval polls.
   */
  private readonly events = new EventEmitter();

  constructor(
    dir: string,
    private readonly strategy: KindStrategy<R>,
    /**
     * Layer 2 of the limit tracker: called the first time a run's output carries a
     * usage-limit signal (with its reset epoch ms when the output named one). The
     * agent runner wires this to bust the limits cache; other runners omit it.
     */
    private readonly onLimitHit?: (resetsAt: number | null) => void,
    /**
     * Variant B mid-run gate: called when a live run emits an `INTENT {json}` line.
     * The agent runner wires this to the gate evaluator; other runners omit it (any
     * INTENT line then just falls through as ordinary, unhandled output).
     */
    private readonly onIntent?: IntentHandler,
    /**
     * Per-run lifecycle logging (spawn / finish / intent / reconcile). Optional so
     * the core stays a plain, DI-free class: wrappers pass a context-scoped logger,
     * tests omit it. Every line carries an explicit `runId` because these fire from
     * child-process events outside any request scope — the runId *is* the
     * correlation key for background work.
     */
    private readonly logger?: ScopedLogger,
    /**
     * Optional per-line transform applied before writing a run's output to its log.
     * The agent runner passes a stream-json flattener so the log captures the whole
     * transcript in readable form; runners without it (and the demo/test path) write
     * output verbatim. Returning `null` omits the line from the log entirely. A line
     * that isn't a recognised event must be returned unchanged, so control signals
     * (`PROGRESS` / `INTENT`) — still parsed from the *raw* line — stay intact.
     */
    private readonly formatLine?: (raw: string) => string | null,
    /**
     * Phase 9: resolve the epoch ms a limit-paused run should auto-resume at, from
     * the reset the run's output named (or null when it named none). Wrappers back
     * this with LimitsService (detected → earliest live window reset → conservative
     * fallback); omitted in tests/runners that don't pause (the core then uses the
     * detected value or {@link RESUME_FALLBACK_MS}).
     */
    private readonly resolveResumeAt?: (detected: number | null) => Promise<number>,
    /**
     * Test seam for process liveness checks (used when reattaching to a live run) and
     * for the death monitor's cadences.
     */
    private readonly deps?: {
      liveness?: typeof processLiveness;
      /** Re-check interval while liveness is `unknown` (default 5 s). */
      recheckMs?: number;
      /** Fingerprint re-verification interval for a live reattached run (default 15 s). */
      livenessMs?: number;
    },
  ) {
    this.dir = path.resolve(dir);
    // One listener pair is added per open SSE connection; with many concurrent
    // log streams the default cap of 10 would log a false "leak" warning.
    this.events.setMaxListeners(0);
  }

  /**
   * Subscribe to every run's lifecycle transitions (start / pause / resume /
   * finish / reconcile). The listener gets the live record; the caller projects
   * it to its contract shape. Returns an unsubscribe to call on stream teardown.
   */
  onStatus(listener: (run: R) => void): () => void {
    this.events.on("status", listener);
    return () => this.events.off("status", listener);
  }

  /**
   * Subscribe to new-bytes-appended notifications for one run's log. The listener
   * carries no payload — it signals "read again from your last offset", so the
   * SSE layer reuses {@link readLog} and stays byte-identical to the poll path.
   * Returns an unsubscribe to call on stream teardown.
   */
  onLog(runId: string, listener: () => void): () => void {
    const scoped = (id: string) => {
      if (id === runId) listener();
    };
    this.events.on("log", scoped);
    return () => this.events.off("log", scoped);
  }

  /**
   * Subscribe to append notifications across ALL runs this core owns. A workflow
   * stage tail needs this: the tailed attempt can change mid-stream (a retry swaps
   * `currentStageRunId`), so the subscriber filters by the *currently resolved*
   * attempt on each signal instead of pinning one run id at subscribe time.
   */
  onLogAny(listener: (runId: string) => void): () => void {
    this.events.on("log", listener);
    return () => this.events.off("log", listener);
  }

  private emitStatus(run: R): void {
    this.events.emit("status", run);
  }

  private emitLog(runId: string): void {
    this.events.emit("log", runId);
  }

  /** Rebuild the registry from disk so runs survive a backend restart. */
  async init(): Promise<void> {
    await fs.mkdir(this.dir, { recursive: true });
    const entries = await fs.readdir(this.dir).catch(() => [] as string[]);
    for (const entry of entries) {
      if (
        !entry.endsWith(".json") ||
        entry.endsWith(".pending.json") ||
        entry.endsWith(".tail.json")
      )
        continue;
      const raw = await fs.readFile(path.join(this.dir, entry), "utf8").catch(() => null);
      if (raw === null) continue;
      let data: unknown;
      try {
        data = JSON.parse(raw);
      } catch {
        continue;
      }
      const parsed = this.strategy.schema.safeParse(data);
      if (!parsed.success) continue;
      let run = parsed.data;
      if (!isPrimaryInstance()) {
        // A secondary instance (shared/instance-role) shares this runs dir with the
        // primary, whose children may be alive right now. Mirror the records
        // read-only: no relabelling, no pgid monitor, no resumable spec — the
        // primary alone reconciles, monitors and resumes what it spawned.
        this.runs.set(run.runId, { run });
        continue;
      }
      if (run.status === "running") {
        const tail = await readTailState(this.dir, run.runId);
        if (tail) {
          await this.adoptDurable(run, tail);
          continue;
        }
        // Phase 6: a run left "running" may be a live orphan that survived a hard
        // crash (kill -9 reparents a detached child to init). Probe its process
        // group before relabelling — if it's still alive, DON'T mark it
        // interrupted; reattach exit-detection via pgid polling instead.
        if (run.pgid && isAlive(run.pgid)) {
          const handle: RunHandle<R> = { run };
          this.runs.set(run.runId, handle);
          this.monitorPgid(handle);
          continue;
        }
        run = {
          ...run,
          status: "interrupted",
          pct: await this.readLastProgress(run.logFile, run.pct),
        };
        await this.writeSidecar(run);
        this.runs.set(run.runId, { run });
        this.logger?.warn("run reconciled after restart", {
          runId: run.runId,
          from: "running",
          to: "interrupted",
        });
      } else if (run.status === "awaiting-approval") {
        const pendingSpec = await this.readPendingSpec(run.runId);
        if (pendingSpec) {
          // Spawn-boundary pause: the stashed spec lets it resume after a restart.
          this.runs.set(run.runId, { run, pendingSpec });
        } else {
          const tail = await readTailState(this.dir, run.runId);
          if (tail) {
            // Variant B mid-run pause whose blocking child outlived the API.
            await this.adoptDurable(run, tail);
            continue;
          }
          // No durable state: its blocking child was a child of the previous
          // backend and died with it; nothing to resume → reconcile to interrupted.
          run = { ...run, status: "interrupted" };
          await this.writeSidecar(run);
          this.runs.set(run.runId, { run });
          this.logger?.warn("run reconciled after restart", {
            runId: run.runId,
            from: "awaiting-approval",
            to: "interrupted",
          });
        }
      } else if (run.status === "paused-limit") {
        // Phase 9: a limit pause stashes its spawn spec exactly like an approval
        // pause, so it survives a restart and the resume tick can respawn it. A
        // paused-limit record WITHOUT a spec is a real orphan (its child died
        // unclassified mid-write) → reconcile to interrupted, same as a spec-less
        // approval pause.
        const pendingSpec = await this.readPendingSpec(run.runId);
        if (pendingSpec) {
          this.runs.set(run.runId, { run, pendingSpec, spec: pendingSpec });
        } else {
          run = { ...run, status: "interrupted", resumeAt: null };
          await this.writeSidecar(run);
          this.runs.set(run.runId, { run });
          this.logger?.warn("run reconciled after restart", {
            runId: run.runId,
            from: "paused-limit",
            to: "interrupted",
          });
        }
      } else {
        // A settled run keeps no durable output; drop what a crash left behind.
        await removeDurableFiles(this.dir, run.runId);
        this.runs.set(run.runId, { run });
      }
    }
  }

  /** The liveness probe (injectable for tests). */
  private liveness(): typeof processLiveness {
    return this.deps?.liveness ?? processLiveness;
  }

  /** A run this core can still steer: it spawned the child, or adopted its orphan at boot. */
  private isLive(handle: RunHandle<R>): boolean {
    return handle.child !== undefined || handle.attached === true;
  }

  /**
   * Boot: a sidecar says `running` / `awaiting-approval` and a tail state says where the
   * parser stood. A process that is alive (or whose liveness `ps` could not tell) is
   * reattached: the log is rewound to the snapshot, the output file is replayed from its
   * offset and a death monitor takes over the child's `exit`. A dead one is settled from
   * the file alone. Both converge on one `onExit(undefined)`, guarded to run once.
   */
  private async adoptDurable(run: R, tail: RunTailState): Promise<void> {
    const pgid = run.pgid ?? run.pid;
    const liveness = pgid > 1 ? await this.liveness()(pgid, tail.pidFingerprint) : "dead";
    const handle: RunHandle<R> = {
      run,
      outputFile: outputPath(this.dir, run.runId),
      pidFingerprint: tail.pidFingerprint,
    };
    this.runs.set(run.runId, handle);
    // Log bytes past the snapshot came from lines the replay is about to handle again.
    const size = (await fs.stat(run.logFile).catch(() => null))?.size;
    if (size !== undefined && size > tail.logSize) await fs.truncate(run.logFile, tail.logSize);
    handle.log = createWriteStream(run.logFile, { flags: "a" });
    if (liveness === "dead") {
      this.attachOutput(handle, { fromOffset: tail.offset, restored: tail, settleOnly: true });
      await handle.onExit?.(undefined);
      await handle.settled;
      return;
    }
    handle.attached = true;
    // A snapshot can be stale (a crash): its replay region may hold INTENT lines already
    // routed in the previous life, and a second gate request would double the approval.
    const replayedUntil = (await fs.stat(handle.outputFile ?? "").catch(() => null))?.size ?? 0;
    this.attachOutput(handle, { fromOffset: tail.offset, restored: tail, replayedUntil });
    this.monitorDeath(handle, liveness === "unknown");
    this.logger?.info("run reattached after restart", { runId: run.runId, pgid, liveness });
  }

  /**
   * Watch a reattached run's process. Alive: probe the group every 500 ms (`kill 0`),
   * re-verify the fingerprint every 15 s. A failed `ps` (`unknown`) proves nothing: only
   * the re-check every 5 s decides, and only a proven `dead` settles. Never signals.
   */
  private monitorDeath(handle: RunHandle<R>, startUnknown: boolean): void {
    const pgid = handle.run.pgid ?? handle.run.pid;
    const fingerprint = handle.pidFingerprint;
    const recheckMs = this.deps?.recheckMs ?? UNKNOWN_RECHECK_MS;
    const livenessMs = this.deps?.livenessMs ?? LIVENESS_RECHECK_MS;
    let unknown = startUnknown;
    let probing = false;
    let lastCheck = Date.now();
    const dead = () => {
      this.stopMonitor(handle);
      void handle.onExit?.(undefined);
    };
    const tick = async () => {
      if (handle.detached || probing) return;
      // ESRCH is definitive even when `ps` is not (a reused pid would show alive here).
      if (!isAlive(pgid)) return dead();
      if (Date.now() - lastCheck < (unknown ? recheckMs : livenessMs)) return;
      lastCheck = Date.now();
      probing = true;
      try {
        const verdict = await this.liveness()(pgid, fingerprint);
        if (handle.detached) return;
        if (verdict === "dead") dead();
        else unknown = verdict === "unknown";
      } catch {
        // a failed probe proves nothing
      } finally {
        probing = false;
      }
    };
    handle.monitorTimer = setInterval(
      () => void tick(),
      Math.min(DEATH_PROBE_MS, Math.max(10, recheckMs)),
    );
    handle.monitorTimer.unref?.();
  }

  private stopMonitor(handle: RunHandle<R>): void {
    if (handle.monitorTimer) clearInterval(handle.monitorTimer);
    handle.monitorTimer = undefined;
  }

  /**
   * The API is quitting: let go of every live run WITHOUT touching its process. A run
   * outlives this process (its output is a file, not a pipe); the next boot reattaches.
   * Per live handle: stop the tailer and every timer, unhook the child's events, flush
   * the log, then persist one last tail snapshot + sidecar so the next boot resumes
   * exactly here. Nothing is signalled and no `run.status` changes.
   */
  async shutdown(): Promise<void> {
    await Promise.all([...this.runs.values()].map((handle) => this.detach(handle)));
  }

  private async detach(handle: RunHandle<R>): Promise<void> {
    this.stopMonitor(handle); // also the legacy pgid poller's timer
    const running = handle.run.status === "running" || handle.run.status === "awaiting-approval";
    if (!running || !this.isLive(handle) || handle.detached || handle.durableDone) return;
    handle.detached = true;
    this.stopIntentWatch(handle);
    if (handle.watchdogTimer) clearInterval(handle.watchdogTimer);
    handle.watchdogTimer = undefined;
    this.stopSnapshots(handle);
    handle.unhook?.();
    await handle.tailer?.stop();
    await handle.tailWrites;
    const { log } = handle;
    if (log && !log.writableFinished) {
      await new Promise<void>((resolve) => {
        log.once("finish", resolve);
        log.once("error", () => resolve());
        log.end();
      });
    }
    // Unresolved fingerprint = unverifiable at boot: the sidecar alone then describes the run.
    if (handle.tailState && handle.pidFingerprint !== undefined) {
      this.queueTailWrite(handle, handle.tailState());
      await handle.tailWrites;
    }
    await this.writeSidecar(handle.run);
  }

  /**
   * Spawn one run from `spec` into a fresh sandbox immediately (no gate). The
   * returned record is the live in-memory object — a wrapper may project it down
   * to its contract shape before returning to a client.
   */
  async start(spec: RunSpec): Promise<R> {
    const startedMs = spec.startedMs ?? Date.now();
    await fs.mkdir(this.dir, { recursive: true });
    await fs.mkdir(spec.cwd, { recursive: true });
    const env = await this.spawnEnv(spec);

    // The child's stdout + stderr go to a per-run output file (not a pipe) that the API
    // tails, so a run can outlive this process. The runId needs the pid, so the file
    // starts under a temporary name and is renamed once the pid is known.
    const tmpOut = path.join(
      this.dir,
      `${spec.ownerId}_${startedMs}_${randomBytes(4).toString("hex")}.out`,
    );
    const child = this.spawnToFile(spec, env, tmpOut, "a");
    const pid = child.pid ?? 0;
    const runId = `${spec.ownerId}_${startedMs}_${pid}`;
    const outFile = outputPath(this.dir, runId);
    try {
      renameSync(tmpOut, outFile);
    } catch (err) {
      killGroup(pid);
      throw err;
    }
    const logFile = path.join(this.dir, `${runId}.log`);
    const log = createWriteStream(logFile, { flags: "a" });

    const base = this.baseRun(spec, runId, startedMs, pid, logFile);
    base.pgid = pid;
    const run = this.strategy.assemble(base, spec);
    const handle: RunHandle<R> = { run, child, log, spec, outputFile: outFile };
    this.runs.set(runId, handle);
    // Attach the child's exit/error listeners SYNCHRONOUSLY, before any await. A
    // trivially-fast child — e.g. a verify phase's `/bin/sh -c "true"` — can exit
    // during the sidecar write below; `exit` is a one-shot event, so wiring it
    // AFTER the await lost the event under CI timing and the run hung `running`
    // forever (the delivery-chain e2e's CI-only `until: timed out`, Phase 111 B).
    this.attachOutput(handle, { fromOffset: 0, child });
    await this.recordSpawn(handle);
    await this.writeSidecar(run);
    this.logger?.info("run spawned", {
      runId,
      kind: spec.kind,
      ownerId: spec.ownerId,
      pid,
      command: spec.command,
      cwd: spec.cwd,
    });
    this.emitStatus(run);
    return run;
  }

  /**
   * Create a run in the `awaiting-approval` state WITHOUT spawning (Phase 3). The
   * spawn `spec` is stashed (in memory and on disk) so {@link resume} can start it
   * once a decision arrives — even across a restart.
   */
  async createPending(spec: RunSpec): Promise<R> {
    const startedMs = spec.startedMs ?? Date.now();
    await fs.mkdir(this.dir, { recursive: true });
    // No pid yet; a short random suffix keeps the id unique and filename-safe.
    const runId = `${spec.ownerId}_${startedMs}_p${randomBytes(3).toString("hex")}`;
    const logFile = path.join(this.dir, `${runId}.log`);
    const base = this.baseRun(spec, runId, startedMs, 0, logFile);
    base.status = "awaiting-approval";
    const run = this.strategy.assemble(base, spec);
    this.runs.set(runId, { run, pendingSpec: spec });
    await this.writeSidecar(run);
    await this.writePendingSpec(runId, spec);
    this.emitStatus(run);
    return run;
  }

  /**
   * Resume an approved `awaiting-approval` run. Two shapes:
   * - Variant B (a live child blocking on its decision file): write an `allow`
   *   decision and flip back to `running` — the child proceeds, we never respawn.
   * - Spawn-boundary pause (a stashed spec, no child): spawn the spec now.
   */
  async resume(runId: string): Promise<R> {
    const handle = this.runs.get(runId);
    if (!handle) throw new RunNotFoundError(runId);
    // Phase 9: `paused-limit` resumes the same way an approval-parked run does —
    // its child died (no live process), so it always takes the stashed-spec respawn
    // path below, never the Variant-B "release the blocked child" branch.
    if (handle.run.status !== "awaiting-approval" && handle.run.status !== "paused-limit") {
      return handle.run;
    }

    if (this.isLive(handle)) {
      // Variant B: release the blocked child.
      await this.writeIntentDecision(handle, "allow");
      handle.run.status = "running";
      await this.writeSidecar(handle.run);
      this.emitStatus(handle.run);
      this.logger?.info("run resumed (intent released)", { runId });
      return handle.run;
    }

    if (!handle.pendingSpec) return handle.run;

    const spec = handle.pendingSpec;
    handle.pendingSpec = undefined;
    await this.clearPendingSpec(runId);

    await fs.mkdir(spec.cwd, { recursive: true });
    // Same per-run env + coordination-dir pin as the initial spawn (see {@link start});
    // an opencode run's config is rewritten here too, never reused from disk.
    const env = await this.spawnEnv(spec);
    // The respawn is a fresh session: its output starts a fresh `<runId>.out`.
    const outFile = outputPath(this.dir, runId);
    const child = this.spawnToFile(spec, env, outFile, "w");
    handle.outputFile = outFile;
    handle.attached = false;
    handle.pidFingerprint = undefined;
    handle.settled = undefined;
    handle.durableDone = false;
    handle.lastSnapshotKey = undefined;
    handle.tailWrites = undefined;
    handle.child = child;
    handle.log = createWriteStream(handle.run.logFile, { flags: "a" });
    handle.spec = spec;
    handle.run.pid = child.pid ?? 0;
    handle.run.pgid = child.pid ?? 0;
    handle.run.status = "running";
    // A respawn clears any prior limit-pause marker; a fresh pause re-stamps it.
    handle.run.resumeAt = null;
    // Wire before the await (see start()): a fast respawned child must not out-race
    // its exit listener during the sidecar write.
    this.attachOutput(handle, { fromOffset: 0, child });
    await this.recordSpawn(handle);
    await this.writeSidecar(handle.run);
    this.emitStatus(handle.run);
    this.logger?.info("run resumed (spawned)", { runId, pid: handle.run.pid });
    return handle.run;
  }

  /**
   * Cancel a run. An `awaiting-approval` run is terminated WITHOUT performing its
   * action (reject path) → `interrupted`; a live run is killed.
   */
  cancel(runId: string): R {
    const handle = this.runs.get(runId);
    if (!handle) throw new RunNotFoundError(runId);
    if (handle.run.status === "awaiting-approval") {
      if (this.isLive(handle)) {
        // Variant B: a live child is blocking on its decision file. Tell it to abort
        // (it exits non-zero); `interrupting` makes its exit reconcile to interrupted.
        // Then kill the group: a demo child exits on the `deny` itself, but a real
        // `claude` session may keep going (and could raise a *new* gate request via a
        // retried `rm`). Stop the watcher and the process so a cancelled run is truly
        // dead — no phantom approval on an already-rejected run.
        void this.writeIntentDecision(handle, "deny");
        this.stopIntentWatch(handle);
        void this.terminate(handle);
      } else {
        // Spawn-boundary pause: it never spawned, so just mark it interrupted.
        void this.clearPendingSpec(runId);
      }
      handle.run.status = "interrupted";
      handle.pendingSpec = undefined;
      void this.writeSidecar(handle.run);
      this.emitStatus(handle.run);
    } else if (this.isLive(handle) && handle.run.status === "running") {
      // The kill's `exit` lands in `finalize`. Flag it as a deliberate teardown so the
      // non-zero exit reconciles to `interrupted` (operator intent), not `error` — and,
      // Phase 9, so a run that printed a usage-limit line before the operator killed it
      // is NOT reclassified as `paused-limit` and auto-respawned (the watch-out).
      void this.terminate(handle);
    } else if (handle.run.status === "paused-limit") {
      // No live child — waiting on the usage window. Stop = never auto-resume it
      // (`discardPausedLimit` flips the status synchronously, persists async).
      void this.discardPausedLimit(runId);
    }
    this.logger?.info("run cancelled", { runId, status: handle.run.status });
    return handle.run;
  }

  /**
   * Variant B — let a mid-run intent through: write an `allow` decision so the
   * child unblocks and performs the action. The run stays `running`.
   */
  async allowIntent(runId: string): Promise<void> {
    const handle = this.runs.get(runId);
    if (!handle) return;
    await this.writeIntentDecision(handle, "allow");
  }

  /**
   * Variant B — refuse a mid-run intent with no human in the loop: write a `deny`
   * decision (the child aborts, exiting non-zero) and flag the run so its exit
   * reconciles to `interrupted` rather than `error`.
   */
  async denyIntent(runId: string): Promise<void> {
    const handle = this.runs.get(runId);
    if (!handle) return;
    if (!handle.attached) handle.interrupting = true;
    await this.writeIntentDecision(handle, "deny");
    // As with a reject: a real `claude` session won't necessarily exit on the deny,
    // so stop watching and kill the group to land on `interrupted` deterministically
    // and block any follow-up gate request from a retried destructive command.
    this.stopIntentWatch(handle);
    if (this.isLive(handle)) await this.terminate(handle);
  }

  /**
   * Tear down a live run's process group. A child this core spawned is ours: signal it.
   * A reattached one is only a pid we re-verify (boot and every 15 s), so a pid that was
   * never fingerprint-verified (liveness `unknown` at boot) or has since been reused
   * could be a stranger's: ask first, signal only on `alive`; `dead` settles the run
   * (unless `settleOnDead` is off); `unknown` signals nothing and leaves the run be.
   */
  private async terminate(
    handle: RunHandle<R>,
    opts: { settleOnDead?: boolean; interrupt?: boolean } = {},
  ): Promise<"signalled" | "dead" | "unknown"> {
    const pgid = handle.run.pgid ?? handle.run.pid;
    const interrupt = opts.interrupt ?? true;
    if (!handle.attached) {
      if (interrupt) handle.interrupting = true;
      killGroup(pgid);
      return "signalled";
    }
    let verdict: Liveness = "unknown";
    try {
      verdict = await this.liveness()(pgid, handle.pidFingerprint);
    } catch {
      // a failed probe proves nothing
    }
    if (handle.detached) return "unknown";
    if (verdict === "alive") {
      if (interrupt) handle.interrupting = true;
      killGroup(pgid);
      return "signalled";
    }
    if (verdict === "dead") {
      if (opts.settleOnDead !== false) {
        if (interrupt) handle.interrupting = true;
        void handle.onExit?.(undefined);
      }
      return "dead";
    }
    this.logger?.warn("not signalling a reattached run: its process could not be verified", {
      runId: handle.run.runId,
    });
    return "unknown";
  }

  /**
   * Variant B — pause a live run on a mid-run intent: flip it to `awaiting-approval`
   * while its child keeps blocking on the (not-yet-written) decision file. A later
   * {@link resume}/{@link cancel} writes the decision that unblocks or aborts it.
   */
  async holdForApproval(runId: string): Promise<void> {
    const handle = this.runs.get(runId);
    if (!handle) return;
    handle.run.status = "awaiting-approval";
    await this.writeSidecar(handle.run);
    this.emitStatus(handle.run);
  }

  /**
   * Phase 9 — the async tail of a limit pause (kicked off from {@link wire}'s
   * finalize). Resolve the window-reset epoch the run should auto-resume at, stash
   * the spawn spec as a `pendingSpec` (so restart survival + respawn come free, like
   * an approval pause), persist, and emit the paused status *with* its `resumeAt` —
   * so a subscriber never sees a `paused-limit` run that lacks its resume time.
   */
  private async completeLimitPause(handle: RunHandle<R>, detected: number | null): Promise<void> {
    const { run } = handle;
    let resumeAt: number;
    try {
      resumeAt = this.resolveResumeAt
        ? await this.resolveResumeAt(detected)
        : (detected ?? Date.now() + RESUME_FALLBACK_MS);
    } catch {
      resumeAt = detected ?? Date.now() + RESUME_FALLBACK_MS;
    }
    run.resumeAt = resumeAt;
    run.limitResumeCycles = run.limitResumeCycles ?? 0;
    if (handle.spec) {
      handle.pendingSpec = handle.spec;
      await this.writePendingSpec(run.runId, handle.spec);
    }
    await this.writeSidecar(run);
    this.emitStatus(run);
  }

  /**
   * Phase 9 (secondary classification, owner-driven). Flip a run that just landed
   * `error` to `paused-limit` when the owner's fresh LimitsService snapshot shows the
   * window exhausted even though no limit line was printed. No-op unless the run is
   * still `error` (idempotent against repeated status emissions).
   */
  async reclassifyErrorAsPausedLimit(
    runId: string,
    detected: number | null,
  ): Promise<R | undefined> {
    const handle = this.runs.get(runId);
    if (!handle || handle.run.status !== "error") return undefined;
    handle.run.status = "paused-limit";
    handle.child = undefined;
    await this.completeLimitPause(handle, detected);
    this.logger?.warn("run reclassified to paused-limit (window exhausted)", { runId });
    return handle.run;
  }

  /**
   * Phase 9 — increment a run's auto-resume cycle counter (persisted), returning the
   * new count. Called by the owner right before {@link resume} so the count survives a
   * re-pause (the re-pause's {@link completeLimitPause} preserves the existing value).
   */
  async markResumeCycle(runId: string): Promise<number> {
    const handle = this.runs.get(runId);
    if (!handle) return 0;
    handle.run.limitResumeCycles = (handle.run.limitResumeCycles ?? 0) + 1;
    await this.writeSidecar(handle.run);
    return handle.run.limitResumeCycles;
  }

  /**
   * Phase 9 — drop a stale `paused-limit` run to `interrupted` without respawning:
   * used when a higher-level resume path re-drives the work fresh (a workflow
   * re-enters its phase with resume-context), so the old paused record must not be
   * re-detected by the resume scan or resurrected after a restart. Clears the stashed
   * spec; leaves the sandbox (its handoff/marker files) untouched.
   */
  async discardPausedLimit(runId: string): Promise<void> {
    const handle = this.runs.get(runId);
    if (!handle || handle.run.status !== "paused-limit") return;
    handle.run.status = "interrupted";
    handle.run.resumeAt = null;
    handle.pendingSpec = undefined;
    await this.clearPendingSpec(runId);
    await this.writeSidecar(handle.run);
    this.emitStatus(handle.run);
  }

  /**
   * Phase 9 — fail a `paused-limit` run that flapped past its resume cap (agent runs
   * have no parked state, so the honest terminal is `error` with a readable reason).
   * Appends the reason to the log and clears the stashed spec.
   */
  async failLimit(runId: string, reason: string): Promise<R | undefined> {
    const handle = this.runs.get(runId);
    if (!handle || handle.run.status !== "paused-limit") return undefined;
    handle.run.status = "error";
    handle.run.resumeAt = null;
    handle.pendingSpec = undefined;
    await this.clearPendingSpec(runId);
    await fs.appendFile(handle.run.logFile, `\n${reason}\n`, "utf8").catch(() => {});
    await this.writeSidecar(handle.run);
    this.emitStatus(handle.run);
    this.logger?.warn("run failed after usage-limit flap", { runId, reason });
    return handle.run;
  }

  has(runId: string): boolean {
    return this.runs.has(runId);
  }

  /** Running runs, plus any finished within the retention window; newest first. */
  list(): R[] {
    const cutoff = Date.now() - RETENTION_MS;
    const out: R[] = [];
    for (const [id, handle] of this.runs) {
      const finished = handle.run.status === "done" || handle.run.status === "error";
      // Drop long-finished runs from memory (their files stay on disk). Keep
      // `awaiting-approval` (and `interrupted`) regardless of age.
      if (finished && Date.parse(handle.run.startedAt) < cutoff) {
        this.runs.delete(id);
        continue;
      }
      out.push(handle.run);
    }
    return out.sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, MAX_LISTED);
  }

  /**
   * Every run we can find — the full on-disk history (sidecars never deleted by the
   * retention sweep) overlaid with the in-memory copies (fresher `pct`/`status` for
   * a still-live run). No age cutoff and no cap: this backs the "all runs" history
   * view, whereas {@link list} backs the live panel. Newest first.
   */
  async listAll(): Promise<R[]> {
    const byId = new Map<string, R>();
    const entries = await fs.readdir(this.dir).catch(() => [] as string[]);
    for (const entry of entries) {
      if (
        !entry.endsWith(".json") ||
        entry.endsWith(".pending.json") ||
        entry.endsWith(".tail.json")
      )
        continue;
      const raw = await fs.readFile(path.join(this.dir, entry), "utf8").catch(() => null);
      if (raw === null) continue;
      let data: unknown;
      try {
        data = JSON.parse(raw);
      } catch {
        continue;
      }
      const parsed = this.strategy.schema.safeParse(data);
      if (!parsed.success) continue;
      byId.set(parsed.data.runId, parsed.data);
    }
    // In-memory wins: a live run's pct only hits disk on a state transition.
    for (const [id, handle] of this.runs) byId.set(id, handle.run);
    return [...byId.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }

  get(runId: string): R {
    const handle = this.runs.get(runId);
    if (!handle) throw new RunNotFoundError(runId);
    return handle.run;
  }

  stop(runId: string): R {
    return this.cancel(runId);
  }

  /**
   * Permanently erase a run: kill a still-live child, drop it from the registry,
   * and remove its sidecar (`<runId>.json`), log (`<runId>.log`), any stashed
   * pending spec, and the sandbox folder it ran in. The sandbox path is taken from
   * memory or recovered from the sidecar, so a run only on disk (after the
   * retention sweep) is removed just as fully. Throws {@link RunNotFoundError} if no
   * trace of the run exists.
   */
  async delete(runId: string): Promise<void> {
    if (typeof runId !== "string" || !RUN_ID_REGEX.test(runId)) throw new RunNotFoundError(runId);
    const handle = this.runs.get(runId);
    const sidecar = this.resolveInDir(`${runId}.json`);

    let cwd = handle?.run.cwd;
    let existed = handle !== undefined;

    const raw = await fs.readFile(sidecar, "utf8").catch(() => null);
    if (raw !== null) {
      existed = true;
      if (!cwd) {
        try {
          const parsed = this.strategy.schema.safeParse(JSON.parse(raw));
          if (parsed.success) cwd = parsed.data.cwd;
        } catch {
          // Malformed sidecar: still delete the files, just can't recover the cwd.
        }
      }
    }

    if (!existed) throw new RunNotFoundError(runId);

    if (handle) {
      // An `awaiting-approval` run (Variant B) still has a live child blocking on its
      // decision file — kill it too, or deleting the run would orphan the process.
      const live = handle.run.status === "running" || handle.run.status === "awaiting-approval";
      if (this.isLive(handle) && live) {
        await this.terminate(handle, { settleOnDead: false });
      }
      this.stopIntentWatch(handle);
      this.stopMonitor(handle);
      this.stopSnapshots(handle);
      await handle.tailer?.stop();
      await handle.tailWrites;
      handle.log?.end();
      this.runs.delete(runId);
    }
    await removeDurableFiles(this.dir, runId);

    await fs.rm(sidecar, { force: true }).catch(() => {});
    await fs.rm(this.resolveInDir(`${runId}.log`), { force: true }).catch(() => {});
    await fs.rm(this.resolveInDir(`${runId}.pending.json`), { force: true }).catch(() => {});
    if (cwd && this.isInsideDir(cwd)) {
      await fs.rm(cwd, { recursive: true, force: true }).catch(() => {});
    }
    if (cwd) this.removeOpencodeFiles({ cwd });
  }

  /**
   * Read a run's log from `offset`. The log file is the source of truth, so this
   * works whether or not the run is still in the registry (durable replay). A
   * still-empty file for a live (or pending) run yields an empty, not-done chunk.
   */
  async readLog(runId: string, offset: number): Promise<RunLogChunk> {
    const handle = this.runs.get(runId);
    const file = this.resolveLogFile(runId);

    let content = "";
    // Where this chunk ends — and so where the caller resumes next read. Capped to
    // at most MAX_LOG_READ_BYTES past `offset`, which may be short of EOF.
    let nextOffset = offset;
    let fileSize = offset;
    try {
      const fd = await fs.open(file, "r");
      try {
        const stat = await fd.stat();
        fileSize = stat.size;
        if (offset < fileSize) {
          // Read a bounded window, never the whole `offset..EOF` tail: an unbounded
          // Buffer/string of a large log is what OOM-crashed the process.
          const length = Math.min(fileSize - offset, MAX_LOG_READ_BYTES);
          const buf = Buffer.alloc(length);
          const { bytesRead } = await fd.read(buf, 0, length, offset);
          content = buf.toString("utf8", 0, bytesRead);
          nextOffset = offset + bytesRead;
        }
      } finally {
        await fd.close();
      }
    } catch (error) {
      if (isErrnoException(error) && error.code === "ENOENT") {
        if (handle) return { content: "", nextOffset: offset, done: false };
        throw new RunNotFoundError(runId);
      }
      throw error;
    }

    // Only "done" once the caller has actually reached EOF — a terminal (or
    // historical, handle-less) run with bytes still past this capped chunk must
    // keep the stream open so the rest drains, never truncate at the cap.
    const atEof = nextOffset >= fileSize;
    const runDone = handle ? handle.run.status === "done" || handle.run.status === "error" : true;
    return { content, nextOffset, done: atEof && runDone };
  }

  /**
   * An opencode run's config + gate log: `<runs dir>/.opencode/<hash of the sandbox>`.
   * The runs dir holds the sandboxes but is never itself in a run's free zone, so an
   * agent write there is gated like any write outside the project.
   */
  private opencodeFiles(spec: Pick<RunSpec, "cwd">): OpencodeRunFiles {
    const key = createHash("sha256").update(spec.cwd).digest("hex").slice(0, 16);
    const base = path.join(this.dir, ".opencode", key);
    return { config: `${base}.json`, gateLog: `${base}.gate.log` };
  }

  /** Drop an opencode run's config + gate log (no-op for other runs). */
  private removeOpencodeFiles(spec: Pick<RunSpec, "cwd">): void {
    const { config, gateLog } = this.opencodeFiles(spec);
    for (const f of [config, gateLog]) {
      try {
        rmSync(f, { force: true });
      } catch {
        // best-effort — finalize must not throw
      }
    }
  }

  /**
   * The child env for one spawn. For opencode, (re)writes the run's config from the
   * spec (0600) and truncates its gate log first — on start AND on every resume.
   * An opencode spec without a config is refused: without it the gate isn't loaded.
   */
  private async spawnEnv(spec: RunSpec): Promise<NodeJS.ProcessEnv> {
    if (spec.engine !== "opencode") return agentSpawnEnv(spec);
    if (!spec.opencodeConfig) throw new Error("an opencode run needs its config (opencodeConfig)");
    const files = this.opencodeFiles(spec);
    await fs.mkdir(path.dirname(files.config), { recursive: true, mode: 0o700 });
    await fs.writeFile(files.config, spec.opencodeConfig, { mode: 0o600 });
    await fs.writeFile(files.gateLog, "", { mode: 0o600 });
    return agentSpawnEnv(spec, files);
  }

  /** Build the kind-agnostic base fields for a run record. */
  private baseRun(
    spec: RunSpec,
    runId: string,
    startedMs: number,
    pid: number,
    logFile: string,
  ): BaseRun {
    return {
      runId,
      kind: spec.kind,
      status: "running",
      pct: 0,
      cwd: spec.cwd,
      startedAt: new Date(startedMs).toISOString(),
      pid,
      logFile,
      ...(spec.engine ? { engine: spec.engine } : {}),
      ...(spec.engineModel ? { engineModel: spec.engineModel } : {}),
    };
  }

  /**
   * Reattach exit-detection to a reconstructed orphan: we can't re-pipe its stdout
   * (the previous process owned the stream), so we poll its process group and
   * finalize when it dies — done if it reached 100%, else interrupted.
   */
  private monitorPgid(handle: RunHandle<R>): void {
    const pgid = handle.run.pgid ?? handle.run.pid;
    if (!pgid) return;
    const timer = setInterval(() => {
      if (isAlive(pgid)) return;
      clearInterval(timer);
      void this.readLastProgress(handle.run.logFile, handle.run.pct).then((pct) => {
        handle.run.pct = pct;
        handle.run.status = pct >= 100 ? "done" : "interrupted";
        void this.writeSidecar(handle.run);
        this.emitStatus(handle.run);
      });
    }, 200);
    timer.unref?.();
    handle.monitorTimer = timer;
  }

  /**
   * Vytáhne `total_cost_usd` z jednoho stream-json `result` řádku, nebo
   * `null`, pokud řádek není platný `result` event. Levný substring check
   * před `JSON.parse`, aby se neparsovaly všechny ostatní řádky výstupu.
   */
  private extractResultCost(raw: string): number | null {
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
  private extractSessionId(raw: string): string | null {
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

  /**
   * Attach output capture + exit handling to a live handle. The child's stdout and
   * stderr share one file ({@link outputPath}); a {@link tailFile} tailer feeds whole
   * lines to the parser, so the same code serves a child spawned by this process and
   * (Task 14) a reattach to one that outlived the previous API process: `fromOffset`
   * is where parsing starts, `restored` the parser state persisted at that offset, and
   * `child` is absent when there is no `ChildProcess` to listen to — whoever detects
   * the death then calls `handle.onExit`.
   */
  private attachOutput(
    handle: RunHandle<R>,
    opts: {
      fromOffset: number;
      restored?: RunTailState;
      child?: ChildProcess;
      /** Replay the output only to settle a run whose process is gone: no gate, timers or callbacks. */
      settleOnly?: boolean;
      /** Output lines ending at or before this offset were on disk at reattach: never re-route their INTENT. */
      replayedUntil?: number;
    },
  ): void {
    const { log, run } = handle;
    const { child, restored, settleOnly } = opts;
    const outputFile = handle.outputFile;
    if (!log || !outputFile) return;

    let limitSeen = restored?.limitSeen ?? false;
    // The reason from an agent's `ZIBBY_STATUS: blocked <why>` line (see OPERATING_CONTRACT):
    // exit 0 is not success when the agent says it could not finish for lack of permission.
    let blockedReason: string | null = restored?.blockedReason ?? null;
    // The reset epoch (ms) the first limit line named, stashed for classification.
    let limitResetsAt: number | null = restored?.limitResetsAt ?? null;
    let completion: Completion = restored?.completion ?? "unknown";
    // Byte offset just past the last line the parser fully handled.
    let handledOffset = opts.fromOffset;
    if (restored) {
      // The snapshot is authoritative at its offset: whatever the sidecar accumulated
      // after it (cost, session) is re-derived by the replay, never added twice.
      run.pct = restored.pct;
      if (restored.costUsd !== undefined) run.costUsd = restored.costUsd;
      else delete run.costUsd;
      if (restored.sessionId !== undefined) run.sessionId = restored.sessionId;
      else delete run.sessionId;
    }
    // The run's engine picks how its output is read: opencode emits its own JSONL
    // (cost per `step_finish`, `sessionID` on every event); everything else keeps the
    // core's formatter and the claude stream-json extractors.
    const opencode = run.engine === "opencode";
    // Claude's window applies to claude and to opencode's `claude-agent/*` (A18).
    const claudeWindow = spendsClaudeSubscription(run.engine, run.engineModel);
    const formatLine = opencode ? formatOpencodeStreamLine : this.formatLine;
    const costOf = opencode ? extractOpencodeCost : (raw: string) => this.extractResultCost(raw);
    const sessionOf = opencode
      ? extractOpencodeSessionId
      : (raw: string) => this.extractSessionId(raw);
    let lastActivity = Date.now();

    const onLine = (raw: string, endOffset: number) => {
      lastActivity = Date.now();
      if (formatLine) {
        const formatted = formatLine(raw);
        if (formatted !== null) {
          log.write(`${formatted}\n`);
          const blocked = BLOCKED_STATUS.exec(formatted);
          if (blocked) blockedReason = blocked[1]?.trim() || "blocked";
        }
        // Cena z `result` eventu se akumuluje přes respawny (limit-pause
        // resume spouští stejný runId znovu bez `--resume`). Jen na reálném
        // claude běhu (formatLine wired), ne na demo/test výstupu.
        const cost = costOf(raw);
        if (cost !== null) run.costUsd = (run.costUsd ?? 0) + cost;
        // Phase 49: capture the session id from the first `system/init` line, so an
        // errored/interrupted run can later be re-run with `--resume <sessionId>`.
        // First one wins (a session keeps its id across the run); finalize persists it.
        if (!run.sessionId) {
          const sid = sessionOf(raw);
          if (sid) run.sessionId = sid;
        }
      } else {
        log.write(`${raw}\n`);
      }
      completion = observeCompletion(raw, opencode, completion);
      // Layer 2: a usage-limit signal in the output busts the limits cache (once) and
      // — Phase 9 — is stashed so {@link finalize} can classify a child that dies on
      // it as `paused-limit` rather than `error`. Run detection whenever either
      // consumer is wired (the workflow runner now wires onLimitHit too).
      // Claude's usage window only: a non-Claude opencode run never pauses on it.
      if (claudeWindow && !limitSeen && (this.onLimitHit || this.resolveResumeAt)) {
        const { hit, resetsAt } = detectLimit(raw);
        if (hit) {
          limitSeen = true;
          limitResetsAt = resetsAt;
          if (!settleOnly) this.onLimitHit?.(resetsAt);
        }
      }
      const line = raw.trim();
      const progress = /^PROGRESS\s+(\d+)/.exec(line);
      if (progress?.[1] !== undefined) {
        run.pct = Math.min(100, Math.max(0, Number(progress[1])));
      } else {
        // Variant B: the child announced an external-effect action and is now
        // blocking on its decision file. Parse it as an IntendedAction and hand it
        // to the gate (which writes the file). A malformed line is ignored.
        const intent = /^INTENT\s+(\{.*\})$/.exec(line);
        if (intent?.[1] && this.onIntent && !settleOnly && endOffset > (opts.replayedUntil ?? 0)) {
          let action: IntendedAction | undefined;
          try {
            const parsed = IntendedActionSchema.safeParse(JSON.parse(intent[1]));
            if (parsed.success) action = parsed.data;
          } catch {
            // Not JSON / not an IntendedAction — leave it as ordinary output.
          }
          if (action) {
            this.logger?.info("run announced intent", {
              runId: run.runId,
              action: action.action,
              tool: action.tool,
            });
            void this.onIntent(run.runId, action, run.cwd);
          }
        }
      }
      handledOffset = endOffset;
      // Nudge any open log stream to read the freshly-appended bytes.
      this.emitLog(run.runId);
    };
    // The tailer emits whole lines only (a trailing partial one is held until its `\n`
    // or `drain()`), so a control line split across reads is always parsed whole — a
    // missed INTENT would strand the child blocking on its decision file indefinitely.
    handle.tailer = tailFile(outputFile, (l, end) => onLine(l.replace(/\r$/, ""), end), {
      fromOffset: opts.fromOffset,
    });

    // opencode: copy the gate plugin's decision log into the run log (subagent tool
    // calls never reach the JSONL stream) and kill a run that went silent.
    let watchdog: ReturnType<typeof setInterval> | undefined;
    const gateLog = opencode ? this.opencodeFiles(run).gateLog : null;
    let gateOffset = restored?.gateOffset ?? 0;
    let gateMtime = 0;
    const drainGateLog = () => {
      if (!gateLog) return;
      try {
        // The plugin touches the log while a tool runs (a long test suite writes
        // nothing to stdout until it finishes) — a new mtime is activity too.
        const mtime = statSync(gateLog).mtimeMs;
        if (mtime !== gateMtime) {
          gateMtime = mtime;
          lastActivity = Date.now();
        }
        const buf = readFileSync(gateLog);
        if (buf.length <= gateOffset) return;
        log.write(buf.subarray(gateOffset));
        gateOffset = buf.length;
        lastActivity = Date.now();
        this.emitLog(run.runId);
      } catch {
        // no decisions yet
      }
    };
    if (gateLog && !settleOnly) {
      const idleMs = opencodeIdleMs();
      watchdog = setInterval(
        () => {
          drainGateLog();
          // Waiting on the operator is not idling.
          if (run.status !== "running") lastActivity = Date.now();
          if (handle.idleKilled || Date.now() - lastActivity < idleMs) return;
          handle.idleKilled = true;
          void this.terminate(handle, { interrupt: false }).then((r) => {
            // Not verified: nothing was signalled, so it was not "killed as hung".
            if (r === "unknown") handle.idleKilled = false;
          });
        },
        Math.min(30_000, Math.max(50, idleMs / 4)),
      );
      watchdog.unref?.();
      handle.watchdogTimer = watchdog;
    }

    // Variant B (real claude): the gate is a PreToolUse hook that writes an
    // `intent-request.json` into the sandbox rather than printing an INTENT line
    // (a hook's stdout never reaches the output file). Watch for it alongside the
    // output path so both demo and real runs route through the same {@link IntentHandler}.
    if (!settleOnly) this.watchIntentRequest(handle);

    // The parser's current state as of the last handled line. Only meaningful to
    // persist while `log` holds no unflushed bytes (see {@link snapshotTailState}).
    handle.tailState = () => ({
      outputFile,
      offset: handledOffset,
      logSize: statSync(run.logFile, { throwIfNoEntry: false })?.size ?? 0,
      gateOffset,
      pidFingerprint: handle.pidFingerprint ?? "",
      pct: run.pct,
      ...(run.costUsd !== undefined ? { costUsd: run.costUsd } : {}),
      ...(run.sessionId ? { sessionId: run.sessionId } : {}),
      limitSeen,
      limitResetsAt,
      blockedReason,
      completion,
      savedAt: new Date().toISOString(),
    });
    if (!settleOnly) {
      handle.snapshotTimer = setInterval(
        () => this.snapshotTailState(handle),
        SNAPSHOT_INTERVAL_MS,
      );
      handle.snapshotTimer.unref?.();
    }

    const finalize = (status: RunnerRunStatus) => {
      if (handle.detached) return; // this core let go of the run (shutdown)
      if (watchdog) clearInterval(watchdog);
      this.stopMonitor(handle);
      handle.attached = false;
      drainGateLog();
      // The config holds MCP secrets; a resume rewrites both files before it spawns.
      if (opencode) this.removeOpencodeFiles(run);
      // A child that exits while the run is still `awaiting-approval` ended without
      // the gate ever being decided (e.g. its blocking hook died) — that must never
      // surface as `done`, which would read as "completed as if approved".
      if (run.status === "awaiting-approval") status = "interrupted";
      // Phase 9: a child that died on the error path AND saw a usage-limit line is a
      // *pause*, not a failure. An operator cancel routes here as `interrupted`
      // (handle.interrupting) and is left untouched above — intent wins over a limit.
      // A run that finished `done` despite a transient 429 line also stays done (only
      // the error path reclassifies). The async tail resolves `resumeAt`, stashes the
      // spawn spec (restart survival + respawn), and emits the paused status.
      // (Only with the spawn spec in hand: a reattached run has none — it holds project
      // secrets and is never persisted — so it cannot respawn and stays `error`.)
      if (status === "error" && limitSeen && handle.spec) {
        run.status = "paused-limit";
        this.stopIntentWatch(handle);
        log.end(() => this.emitLog(run.runId));
        // The child is dead; clear it so {@link resume} respawns from the stashed spec
        // (the Variant-B "release a live blocked child" branch must not fire here).
        handle.child = undefined;
        void this.completeLimitPause(handle, limitResetsAt).then(() => {
          // A resume() may already have respawned into the same `.out` / `.tail.json`.
          if (handle.child || handle.run.status === "running") return;
          return this.removeDurable(handle);
        });
        this.logger?.warn("run paused on usage limit", { runId: run.runId });
        return;
      }
      run.status = status;
      if (status === "done") run.pct = 100;
      this.stopIntentWatch(handle);
      // Signal the final log read only once the stream has flushed and closed, so a
      // tail the child emitted right before exit can't be lost to the done event
      // racing the buffered write to disk.
      log.end(() => this.emitLog(run.runId));
      if (child) {
        handle.settled = this.writeSidecar(run).then(() => this.removeDurable(handle));
        // Status is already terminal in memory, so the channel can fire immediately
        // (it doesn't depend on the log file being flushed).
        this.emitStatus(run);
      } else {
        // A boot-time settle: the sidecar is on disk before anyone hears about it
        // (a subscriber's sweep reads the record, not the event).
        handle.settled = this.writeSidecar(run)
          .then(() => this.emitStatus(run))
          .then(() => this.removeDurable(handle));
      }
      const meta = { runId: run.runId, status, pct: run.pct };
      if (status === "error") this.logger?.error("run finished", meta);
      else this.logger?.info("run finished", meta);
    };

    /** Parse everything the child wrote (incl. an unterminated last line), then stop tailing. */
    const closeOutput = async () => {
      this.stopMonitor(handle);
      await handle.tailer?.drain();
      await handle.tailer?.stop();
      this.stopSnapshots(handle);
    };
    let exited = false;
    const onExit = async (code: number | null | undefined) => {
      if (exited || handle.detached) return;
      exited = true;
      // Drain BEFORE the exit logic so the last `result` / `blocked` line is parsed.
      await closeOutput();
      run.exitCode = code;
      if (handle.idleKilled) {
        log.write(
          `✖ opencode produced no output for ${opencodeIdleMs() / 60_000} min — killed as hung (${OPENCODE_IDLE_ENV})\n`,
        );
        return finalize("error");
      }
      // A run torn down on purpose (denied / rejected mid-run intent) exits non-zero
      // but its terminal state is `interrupted`, not `error`.
      if (handle.interrupting) return finalize("interrupted");
      // No exit code (a death observed without a ChildProcess): the stream decides.
      const status =
        code === undefined
          ? verdictFor({ completion, pct: run.pct, blockedReason, limitSeen })
          : code === 0
            ? "done"
            : "error";
      const blocked =
        blockedReason !== null && (code === 0 || (code === undefined && status === "error"));
      if (blocked) {
        log.write(`✖ blocked: ${blockedReason}\n`);
        return finalize("error");
      }
      finalize(status);
    };
    handle.onExit = onExit;
    const onChildError = () => {
      if (exited || handle.detached) return;
      exited = true;
      void closeOutput().then(() => finalize("error"));
    };
    const onChildExit = (code: number | null) => void onExit(code);
    child?.on("error", onChildError);
    child?.on("exit", onChildExit);
    // Shutdown lets go of the child: stop listening, but keep an `error` sink so a late
    // one cannot crash the process as an unhandled event.
    handle.unhook = () => {
      child?.off("error", onChildError);
      child?.off("exit", onChildExit);
      child?.on("error", () => {});
    };
  }

  /**
   * Persist the parser state when it changed. Only while the log holds no unflushed
   * bytes, so `logSize` and `offset` describe the same instant; a skipped tick just
   * leaves the previous (self-consistent) snapshot in place.
   */
  private snapshotTailState(handle: RunHandle<R>): void {
    const { log, tailState } = handle;
    if (!log || !tailState || handle.durableDone || log.writableLength !== 0) return;
    // An empty fingerprint would be unverifiable at boot; wait for `ps` to answer.
    if (handle.pidFingerprint === undefined) return;
    const state = tailState();
    const key = JSON.stringify({ ...state, savedAt: "" });
    if (key === handle.lastSnapshotKey) return;
    handle.lastSnapshotKey = key;
    this.queueTailWrite(handle, state);
  }

  /** Serialise tail-state writes per run so removal can wait for the last one. */
  private queueTailWrite(handle: RunHandle<R>, state: RunTailState): void {
    handle.tailWrites = (handle.tailWrites ?? Promise.resolve())
      .then(() => writeTailState(this.dir, handle.run.runId, state))
      .catch(() => {
        handle.lastSnapshotKey = undefined; // retry on the next tick
      });
  }

  /** Stop snapshotting (the process is gone or the run is being torn down). */
  private stopSnapshots(handle: RunHandle<R>): void {
    handle.durableDone = true;
    if (handle.snapshotTimer) clearInterval(handle.snapshotTimer);
    handle.snapshotTimer = undefined;
  }

  /** Remove a settled run's `.out` + `.tail.json`, after any in-flight tail write lands. */
  private async removeDurable(handle: RunHandle<R>): Promise<void> {
    this.stopSnapshots(handle);
    await handle.tailWrites;
    await removeDurableFiles(this.dir, handle.run.runId);
    await fs.rm(this.intentNonceFile(handle.run.runId), { force: true }).catch(() => {});
  }

  /**
   * Record a freshly spawned child: its `ps` start time (the pid-reuse guard) and the
   * first tail state. `attachOutput` already ran synchronously, so nothing is lost
   * while `ps` runs; a child that settled meanwhile has nothing left to persist.
   */
  private async recordSpawn(handle: RunHandle<R>): Promise<void> {
    const pid = handle.run.pid;
    handle.pidFingerprint = pid > 0 ? ((await processFingerprint(pid)) ?? "") : "";
    // Unflushed log bytes would make offset and logSize disagree; the snapshot timer
    // writes the first state on its next tick instead.
    if (handle.durableDone || handle.detached || !handle.tailState || handle.log?.writableLength)
      return;
    const state = handle.tailState();
    handle.lastSnapshotKey = JSON.stringify({ ...state, savedAt: "" });
    this.queueTailWrite(handle, state);
    await handle.tailWrites;
  }

  /** Spawn `spec` with stdout and stderr (one shared fd, `2>&1`) appended to `outFile`. */
  private spawnToFile(spec: RunSpec, env: NodeJS.ProcessEnv, outFile: string, flags: "a" | "w") {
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

  /**
   * Poll a live run's sandbox `cwd` for the approval hook's `intent-request.json`.
   * On appearance: consume it, parse it as an {@link IntendedAction}, and hand it to
   * the {@link IntentHandler} — the same path the stdout `INTENT` line takes. The
   * handler then writes the decision via {@link writeIntentDecision} (into `cwd`),
   * which the blocking hook polls for. Removing the request file lets a later
   * destructive command in the same run raise a fresh request.
   */
  private watchIntentRequest(handle: RunHandle<R>): void {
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
          const nonceFile = this.intentNonceFile(handle.run.runId);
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
  private stopIntentWatch(handle: RunHandle<R>): void {
    if (handle.intentTimer) {
      clearInterval(handle.intentTimer);
      handle.intentTimer = undefined;
    }
  }

  /**
   * Persist a run's metadata next to its log so it survives a backend restart.
   * Atomic (temp + rename): a torn `<runId>.json` would break restart reconciliation
   * (the registry is rebuilt from these sidecars) — that, not interleaving, is the
   * real failure mode (Phase 8.2).
   */
  private async writeSidecar(run: R): Promise<void> {
    await writeFileAtomic(path.join(this.dir, `${run.runId}.json`), JSON.stringify(run)).catch(
      () => {},
    );
  }

  /** Where the pending gate request's nonce is kept (not `.json`: never read as a run). */
  private intentNonceFile(runId: string): string {
    return path.join(this.dir, `${runId}.intent-nonce`);
  }

  /**
   * Write the decision a Variant B child is polling for, into its sandbox `cwd`, echoing
   * the pending request's nonce (the hook ignores any other). Atomic: the hook drops an
   * unreadable decision as malformed, so a torn write would lose the real one.
   */
  private async writeIntentDecision(
    handle: RunHandle<R>,
    decision: "allow" | "deny",
  ): Promise<void> {
    const nonceFile = this.intentNonceFile(handle.run.runId);
    const nonce = await fs.readFile(nonceFile, "utf8").catch(() => "");
    await writeFileAtomic(
      path.join(handle.run.cwd, INTENT_DECISION_FILE),
      JSON.stringify(nonce ? { decision, nonce } : { decision }),
    ).catch(() => {});
    await fs.rm(nonceFile, { force: true }).catch(() => {});
  }

  private async writePendingSpec(runId: string, spec: RunSpec): Promise<void> {
    // Atomic for the same reason as the sidecar — a torn pending spec strands an
    // approval-parked run that can't be resumed after a restart.
    // 0600: the spec carries the per-run opencode config, which can hold a provider key.
    await writeFileAtomic(
      path.join(this.dir, `${runId}.pending.json`),
      JSON.stringify(spec),
      0o600,
    ).catch(() => {});
  }

  private async readPendingSpec(runId: string): Promise<RunSpec | undefined> {
    const raw = await fs
      .readFile(path.join(this.dir, `${runId}.pending.json`), "utf8")
      .catch(() => null);
    if (raw === null) return undefined;
    try {
      return JSON.parse(raw) as RunSpec;
    } catch {
      return undefined;
    }
  }

  private async clearPendingSpec(runId: string): Promise<void> {
    await fs.rm(path.join(this.dir, `${runId}.pending.json`), { force: true }).catch(() => {});
  }

  /** Last `PROGRESS <n>` seen in a log, or `fallback` if none/unreadable. */
  private async readLastProgress(logFile: string, fallback: number): Promise<number> {
    const content = await fs.readFile(logFile, "utf8").catch(() => null);
    if (content === null) return fallback;
    let pct = fallback;
    for (const line of content.split(/\r?\n/)) {
      const match = /^PROGRESS\s+(\d+)/.exec(line.trim());
      if (match?.[1] !== undefined) pct = Math.min(100, Math.max(0, Number(match[1])));
    }
    return pct;
  }

  /**
   * Map a run id to its log file path *inside* the runs directory, rejecting any
   * id that could escape it — same defense-in-depth as the storage layer.
   */
  private resolveLogFile(runId: string): string {
    if (typeof runId !== "string" || !RUN_ID_REGEX.test(runId)) {
      throw new RunNotFoundError(runId);
    }
    const file = path.resolve(this.dir, `${runId}.log`);
    if (path.dirname(file) !== this.dir) {
      throw new RunNotFoundError(runId);
    }
    return file;
  }

  /** Resolve a sidecar file name directly inside the runs dir, rejecting escapes. */
  private resolveInDir(name: string): string {
    const file = path.resolve(this.dir, name);
    if (path.dirname(file) !== this.dir) throw new RunNotFoundError(name);
    return file;
  }

  /** Is `target` the runs dir itself or a path nested inside it? (rm guard) */
  private isInsideDir(target: string): boolean {
    const resolved = path.resolve(target);
    return resolved === this.dir || resolved.startsWith(this.dir + path.sep);
  }
}

function isErrnoException(error: unknown): error is NodeJS.ErrnoException {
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
