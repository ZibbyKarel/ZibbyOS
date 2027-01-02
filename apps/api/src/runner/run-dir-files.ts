import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import { promises as fs } from "node:fs";
import * as path from "node:path";
import { withPathLock, writeFileAtomic } from "../shared/file-storage";
import type { RunSpec } from "./runner-core.types";
import { type OpencodeRunFiles, agentSpawnEnv } from "./spawn-env";
import { RunNotFoundError } from "./run-errors";

/** A run id may only contain the safe characters our filenames are built from. */
export const RUN_ID_REGEX = /^[a-zA-Z0-9._-]+$/;

/** The files a run keeps in the runs dir (beside its sidecar), every path contained in it. */
export class RunDirFiles {
  constructor(private readonly dir: string) {}

  /**
   * An opencode run's config + gate log: `<runs dir>/.opencode/<hash of the sandbox>`.
   * The runs dir holds the sandboxes but is never itself in a run's free zone, so an
   * agent write there is gated like any write outside the project.
   */
  opencodeFiles(spec: Pick<RunSpec, "cwd">): OpencodeRunFiles {
    const key = createHash("sha256").update(spec.cwd).digest("hex").slice(0, 16);
    const base = path.join(this.dir, ".opencode", key);
    return { config: `${base}.json`, gateLog: `${base}.gate.log` };
  }

  /** Drop an opencode run's config + gate log (no-op for other runs). */
  removeOpencodeFiles(spec: Pick<RunSpec, "cwd">): void {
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
  async spawnEnv(spec: RunSpec): Promise<NodeJS.ProcessEnv> {
    if (spec.engine !== "opencode") return agentSpawnEnv(spec);
    if (!spec.opencodeConfig) throw new Error("an opencode run needs its config (opencodeConfig)");
    const files = this.opencodeFiles(spec);
    await fs.mkdir(path.dirname(files.config), { recursive: true, mode: 0o700 });
    await fs.writeFile(files.config, spec.opencodeConfig, { mode: 0o600 });
    await fs.writeFile(files.gateLog, "", { mode: 0o600 });
    return agentSpawnEnv(spec, files);
  }

  /** Where the pending gate request's nonce is kept (not `.json`: never read as a run). */
  intentNonceFile(runId: string): string {
    return path.join(this.dir, `${runId}.intent-nonce`);
  }

  async writePendingSpec(runId: string, spec: RunSpec): Promise<void> {
    // Atomic for the same reason as the sidecar — a torn pending spec strands an
    // approval-parked run that can't be resumed after a restart.
    // 0600: the spec carries the per-run opencode config, which can hold a provider key.
    const file = path.join(this.dir, `${runId}.pending.json`);
    await withPathLock(file, () => writeFileAtomic(file, JSON.stringify(spec), 0o600)).catch(
      () => {},
    );
  }

  async readPendingSpec(runId: string): Promise<RunSpec | undefined> {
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

  /** Waits for a write in flight: landing later, it would bring the run back after a restart. */
  async clearPendingSpec(runId: string): Promise<void> {
    const file = path.join(this.dir, `${runId}.pending.json`);
    await withPathLock(file, () => fs.rm(file, { force: true })).catch(() => {});
  }

  /** Last `PROGRESS <n>` seen in a log, or `fallback` if none/unreadable. */
  async readLastProgress(logFile: string, fallback: number): Promise<number> {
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
  resolveLogFile(runId: string): string {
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
  resolveInDir(name: string): string {
    const file = path.resolve(this.dir, name);
    if (path.dirname(file) !== this.dir) throw new RunNotFoundError(name);
    return file;
  }

  /** Is `target` the runs dir itself or a path nested inside it? (rm guard) */
  isInsideDir(target: string): boolean {
    const resolved = path.resolve(target);
    return resolved === this.dir || resolved.startsWith(this.dir + path.sep);
  }
}
