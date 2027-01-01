import { type DownloadsOptions } from "./downloads-options";
import { type DownloadProvider } from "./providers/provider";

/** Wait for a provider that asked for one without saying how long. */
export const UNSPECIFIED_WAIT_MS = 5 * 60_000;

/** A provider that answered "no free slot": nothing new is asked of it before `until`. */
interface SlotHold {
  until: number;
  step: number;
}

/**
 * When each provider takes another transfer: slots that ended transfers still occupy, and the
 * back-off after a "no free slot" answer. Which transfers run is the queue's business.
 */
export class ProviderSlots {
  /** Provider id -> times at which slots of ended transfers become free again. */
  private readonly cooling = new Map<string, number[]>();
  private readonly holds = new Map<string, SlotHold>();

  /** Whether one more transfer fits beside the `inUse` running ones. */
  hasRoom(provider: DownloadProvider, now: number, inUse: number, maxParallel: number): boolean {
    if ((this.holds.get(provider.id)?.until ?? 0) > now) return false;
    return inUse + this.coolingSlots(provider, now).length < maxParallel;
  }

  /** Moments at which a slot may open, for the queue's timer. */
  times(): number[] {
    return [...[...this.cooling.values()].flat(), ...[...this.holds.values()].map((h) => h.until)];
  }

  clearHold(providerId: string): void {
    this.holds.delete(providerId);
  }

  /** "No free slot": decide when to ask this provider again. */
  hold(
    provider: DownloadProvider,
    ours: boolean,
    options: Pick<DownloadsOptions, "slotRecheckMs" | "slotBackoffMs">,
  ): number {
    const now = Date.now();
    const hold = this.holds.get(provider.id);
    // A parallel attempt got the same answer a moment ago.
    if (hold && hold.until > now) return hold.until;
    const cooling = this.coolingSlots(provider, now);
    let step = 0;
    let until: number;
    if (cooling.length > 0) until = Math.min(...cooling);
    else if (ours) until = now + options.slotRecheckMs;
    else {
      step = hold?.step ?? 0;
      const backoff = options.slotBackoffMs;
      until = now + (backoff[Math.min(step, backoff.length - 1)] ?? UNSPECIFIED_WAIT_MS);
      step += 1;
    }
    this.holds.set(provider.id, { until, step });
    return until;
  }

  /** A transfer ended; returns when its slot is free again. */
  release(provider: DownloadProvider): number {
    const free = Date.now() + provider.capabilities.slotReleaseMs;
    this.cooling.set(provider.id, [...this.coolingSlots(provider, Date.now()), free]);
    const hold = this.holds.get(provider.id);
    if (hold) this.holds.set(provider.id, { until: Math.min(hold.until, free), step: 0 });
    return free;
  }

  private coolingSlots(provider: DownloadProvider, now: number): number[] {
    const left = (this.cooling.get(provider.id) ?? []).filter((t) => t > now);
    this.cooling.set(provider.id, left);
    return left;
  }
}
