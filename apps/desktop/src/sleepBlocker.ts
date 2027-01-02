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
  /** After this many unknown counts in a row the blocker is released. */
  maxUnknown: number;
}

export interface SleepBlocker {
  /** Ask once and start or release the blocker to match. */
  check(): Promise<void>;
  /** Release the blocker. */
  dispose(): void;
}

/**
 * Keeps the Mac from suspending the app while a download is transferring, and lets it sleep
 * again when none is. An unknown count changes nothing, until `maxUnknown` of them in a row: an API
 * that stopped answering holds no lock.
 */
export function createSleepBlocker({
  count,
  power,
  maxUnknown,
}: SleepBlockerOptions): SleepBlocker {
  let id: number | null = null;
  let unknown = 0;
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
        if (++unknown >= maxUnknown) release();
        return;
      }
      unknown = 0;
      if (active > 0 && id === null) id = power.start("prevent-app-suspension");
      else if (active === 0) release();
    },
    dispose: release,
  };
}
