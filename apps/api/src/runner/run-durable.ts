import { promises as fs } from "node:fs";
import * as path from "node:path";
import { writeFileAtomic } from "../shared/file-storage";

/** What the run's own output says about how it ended (independent of the exit code). */
export type Completion = "unknown" | "success" | "failed";

/**
 * Parser state persisted next to a live run so a restarted API can resume tailing its
 * output file from `offset` without double-applying events. Lives in a core-owned
 * `<runId>.tail.json` — never in the run sidecar, whose per-kind schemas strip unknown keys.
 */
export interface RunTailState {
  /** Absolute `<runs dir>/<runId>.out`. */
  outputFile: string;
  /** Byte offset after the last line the parser fully handled (a line boundary). */
  offset: number;
  /** Size of `<runId>.log` at snapshot time. */
  logSize: number;
  /** opencode gate-log copy offset (0 otherwise). */
  gateOffset: number;
  /** `ps` start time of the child at spawn; "" when ps failed then. */
  pidFingerprint: string;
  pct: number;
  costUsd?: number;
  sessionId?: string;
  limitSeen: boolean;
  limitResetsAt: number | null;
  blockedReason: string | null;
  completion: Completion;
  savedAt: string;
}

export const outputPath = (dir: string, runId: string): string => path.join(dir, `${runId}.out`);
export const tailStatePath = (dir: string, runId: string): string =>
  path.join(dir, `${runId}.tail.json`);

export async function readTailState(dir: string, runId: string): Promise<RunTailState | null> {
  try {
    const parsed: unknown = JSON.parse(await fs.readFile(tailStatePath(dir, runId), "utf8"));
    if (!isTailState(parsed)) return null;
    return parsed;
  } catch {
    return null; // missing or torn
  }
}

export async function writeTailState(dir: string, runId: string, s: RunTailState): Promise<void> {
  await writeFileAtomic(tailStatePath(dir, runId), JSON.stringify(s), 0o600);
}

export async function removeDurableFiles(dir: string, runId: string): Promise<void> {
  await fs.rm(outputPath(dir, runId), { force: true }).catch(() => {});
  await fs.rm(tailStatePath(dir, runId), { force: true }).catch(() => {});
}

function isTailState(v: unknown): v is RunTailState {
  if (typeof v !== "object" || v === null) return false;
  const s = v as Record<string, unknown>;
  return (
    typeof s.outputFile === "string" &&
    typeof s.offset === "number" &&
    typeof s.logSize === "number" &&
    typeof s.gateOffset === "number" &&
    typeof s.pidFingerprint === "string" &&
    typeof s.pct === "number" &&
    typeof s.limitSeen === "boolean" &&
    typeof s.blockedReason !== "undefined" &&
    (s.completion === "unknown" || s.completion === "success" || s.completion === "failed")
  );
}

function parseEvent(raw: string): Record<string, unknown> | null {
  const line = raw.trim();
  if (!line.startsWith("{")) return null;
  try {
    const evt: unknown = JSON.parse(line);
    return typeof evt === "object" && evt !== null ? (evt as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * Fold one output line into the completion the stream has shown so far. Claude: the
 * `result` event decides. opencode: `step_finish` with reason `stop` is success (any
 * other reason is mid-run), an `error` event is failure. Any other line keeps `prev`.
 */
export function observeCompletion(raw: string, opencode: boolean, prev: Completion): Completion {
  // Cheap substring guards keep JSON.parse off the bulk of the stream.
  if (opencode) {
    if (!raw.includes('"step_finish"') && !raw.includes('"error"')) return prev;
    const evt = parseEvent(raw);
    if (!evt) return prev;
    if (evt.type === "error") return "failed";
    if (evt.type === "step_finish") {
      const part = evt.part as { reason?: unknown } | undefined;
      return part?.reason === "stop" ? "success" : prev;
    }
    return prev;
  }
  if (!raw.includes('"result"')) return prev;
  const evt = parseEvent(raw);
  if (evt?.type !== "result") return prev;
  return evt.subtype === "success" && evt.is_error !== true ? "success" : "failed";
}

/** The terminal status a run settles to when its process is gone and only the file remains. */
export function verdictFor(
  s: Pick<RunTailState, "completion" | "pct" | "blockedReason" | "limitSeen">,
): "done" | "error" | "interrupted" {
  if (s.completion === "success") return s.blockedReason ? "error" : "done";
  // A limit-struck run has no spec after a restart (Task 14), so it cannot pause: interrupted.
  if (s.limitSeen || s.completion === "failed") return "interrupted";
  if (s.completion === "unknown" && s.pct >= 100) return "done";
  return "interrupted";
}
