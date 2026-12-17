/** The slice of Electron's `powerSaveBlocker` this needs. */
export interface PowerBlocker {
  start(type: "prevent-app-suspension"): number;
  stop(id: number): void;
  isStarted(id: number): boolean;
}

export interface SleepBlockerOptions {
  /** Files being transferred right now; rejects when that is unknown. */
  count: () => Promise<number>;
  power: PowerBlocker;
}

export interface SleepBlocker {
  /** Ask once and start or release the blocker to match. */
  check(): Promise<void>;
  /** Release the blocker. */
  dispose(): void;
}

/**
 * Keeps the Mac from suspending the app while a download is transferring, and lets it sleep
 * again when none is. An unknown count changes nothing: a flaky check must not drop the lock
 * mid-transfer, nor start one for nothing.
 */
export function createSleepBlocker({ count, power }: SleepBlockerOptions): SleepBlocker {
  let id: number | null = null;
  const release = () => {
    if (id !== null && power.isStarted(id)) power.stop(id);
    id = null;
  };
  return {
    async check() {
      let active: number;
      try {
        active = await count();
      } catch {
        return;
      }
      if (active > 0 && id === null) id = power.start("prevent-app-suspension");
      else if (active === 0) release();
    },
    dispose: release,
  };
}
