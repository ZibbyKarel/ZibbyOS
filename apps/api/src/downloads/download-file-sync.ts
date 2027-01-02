import { type FSWatcher, mkdirSync, watch } from "node:fs";
import { AsyncLocalStorage } from "node:async_hooks";
import type { Logger } from "@nestjs/common";

/** Wait this long after the last file event before reloading. */
const RELOAD_DEBOUNCE_MS = 150;

/**
 * The batch files are the source of truth: this watches them for hand edits and keeps a reload
 * and a change of the queue from running at once. What a reload takes in is the service's business.
 */
export class DownloadFileSync {
  /** Watches the batch files for hand edits ({@link reload}). */
  private watcher: FSWatcher | undefined;
  private reloadTimer: NodeJS.Timeout | undefined;
  /** Changes running now ({@link mutation}); a reload waits until none is. */
  private inflight = 0;
  private readonly idle: (() => void)[] = [];
  private reloadActive = false;
  /**
   * The mutation the current async context runs in. Continuations it leaves behind (an attempt the
   * pump started, a timer) inherit the store after it ended: `open` tells them apart.
   */
  private readonly mutationContext = new AsyncLocalStorage<{ open: boolean }>();
  /** The reload running now (reloads run one after another). */
  reloading: Promise<void> = Promise.resolve();

  constructor(
    private readonly logger: Logger,
    private readonly isRunning: () => boolean,
    private readonly reloadFiles: () => Promise<void>,
  ) {}

  watch(dir: string): void {
    try {
      mkdirSync(dir, { recursive: true });
      this.watcher = watch(dir, () => this.scheduleReload());
      this.watcher.on("error", (error) =>
        this.logger.warn(`Download state watch failed: ${String(error)}`),
      );
      this.watcher.unref();
    } catch (error) {
      this.logger.warn(`Cannot watch the download state files: ${String(error)}`);
    }
  }

  /** Stop watching; a reload already running is {@link reloading}. */
  close(): void {
    this.watcher?.close();
    clearTimeout(this.reloadTimer);
  }

  /** Run `fn` outside any mutation's async context: it outlives the change that started it. */
  outside<T>(fn: () => T): T {
    return this.mutationContext.exit(fn);
  }

  scheduleReload(): void {
    if (!this.isRunning()) return;
    clearTimeout(this.reloadTimer);
    // Outside any mutation's async context (a leaked one would skip the reload's exclusion).
    this.reloadTimer = this.mutationContext.exit(() =>
      setTimeout(() => {
        this.reloadTimer = undefined;
        void this.reload();
      }, RELOAD_DEBOUNCE_MS),
    );
    this.reloadTimer.unref();
  }

  /**
   * A reload a file event asked for runs now; then waits for the running one. Inside a mutation
   * (also a nested one, e.g. an approval handler called back from it) it returns at once: the
   * reload waits for the mutation, so waiting here would deadlock.
   */
  private async synced(): Promise<void> {
    if (this.inMutation()) return;
    if (this.reloadTimer) {
      clearTimeout(this.reloadTimer);
      this.reloadTimer = undefined;
      void this.reload();
    }
    await this.reloading;
  }

  /** Whether the caller runs inside a mutation that has not ended yet. */
  inMutation(): boolean {
    return this.mutationContext.getStore()?.open === true;
  }

  /**
   * Run an operator/approval change exclusive of a reload: a reload never merges a hand edit into
   * an item a change is working on (both would write the same objects).
   */
  async mutation<T>(fn: () => Promise<T>): Promise<T> {
    if (this.inMutation()) return fn();
    do await this.synced();
    while (this.reloadActive);
    this.inflight++;
    const context = { open: true };
    try {
      return await this.mutationContext.run(context, fn);
    } finally {
      context.open = false;
      if (--this.inflight === 0) for (const wake of this.idle.splice(0)) wake();
    }
  }

  /**
   * Take in what changed in the batch files by hand (the watcher calls this; tests may too).
   * ponytail: re-reads every batch file per reload; a per-file reload from the watch events'
   * file names if the history ever grows into thousands of files.
   */
  reload(): Promise<void> {
    if (!this.isRunning()) return this.reloading;
    this.reloading = this.reloading
      .then(() => this.mutationContext.exit(() => this.reloadNow()))
      .catch((error: unknown) =>
        this.logger.error(`Could not reload the download state: ${String(error)}`),
      );
    return this.reloading;
  }

  private async reloadNow(): Promise<void> {
    while (this.inflight > 0) await new Promise<void>((wake) => this.idle.push(wake));
    if (!this.isRunning()) return;
    this.reloadActive = true;
    try {
      await this.reloadFiles();
    } finally {
      this.reloadActive = false;
    }
  }
}
