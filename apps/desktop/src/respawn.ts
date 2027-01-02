import type { ChildProcess } from "node:child_process";

/** Waits before the restarts of a crashed API; one more crash gives up. */
const RESPAWN_DELAYS_MS = [1_000, 5_000, 15_000, 60_000];
/** After this long a crash is a new problem, not the same one again. */
const STABLE_MS = 10 * 60_000;

/** `delayMs: null` = give up. */
export function nextRespawn(crashes: number, uptimeMs: number) {
  const n = uptimeMs >= STABLE_MS ? 0 : crashes;
  return { delayMs: RESPAWN_DELAYS_MS[n] ?? null, crashes: n + 1 };
}

export interface SuperviseOptions {
  spawn(): ChildProcess;
  isQuitting(): boolean;
  onGiveUp(retry: () => void): void;
}

/** Keeps one child running: a new one only after the previous one ended, never while quitting. */
export function superviseChild(first: ChildProcess, o: SuperviseOptions): void {
  let crashes = 0;
  const start = () => {
    if (!o.isQuitting()) watch(o.spawn());
  };
  const watch = (child: ChildProcess) => {
    const since = Date.now();
    let ended = false;
    const onEnd = () => {
      if (ended || o.isQuitting()) return;
      ended = true;
      const next = nextRespawn(crashes, Date.now() - since);
      crashes = next.crashes;
      if (next.delayMs !== null) return void setTimeout(start, next.delayMs);
      o.onGiveUp(() => {
        crashes = 0;
        start();
      });
    };
    child.once("exit", onEnd);
    // `error` also means a failed kill of a living child; only a failed spawn (no pid) ended.
    child.on("error", () => {
      if (child.pid === undefined) onEnd();
    });
    if (child.exitCode !== null || child.signalCode !== null) onEnd();
  };
  watch(first);
}

/**
 * Spawns the first child and supervises it at once: a crash during a long startup (migrations,
 * indexing) is restarted too. Resolves as `waitHealthy` does.
 */
export function startSupervised(
  o: SuperviseOptions & { waitHealthy(): Promise<boolean> },
): Promise<boolean> {
  superviseChild(o.spawn(), o);
  return o.waitHealthy();
}
