import { EventEmitter } from "node:events";
import { Injectable } from "@nestjs/common";

/** Progress of one batch is announced at most this often. */
const PROGRESS_INTERVAL_MS = 1_000;

/** "This batch changed": a thin signal for `/api/events`, the client refetches the batch. */
@Injectable()
export class DownloadEventsService {
  private readonly events = new EventEmitter().setMaxListeners(0);
  private readonly lastEmit = new Map<string, number>();

  onChange(listener: (batchId: string) => void): () => void {
    this.events.on("change", listener);
    return () => this.events.off("change", listener);
  }

  /** The link collector changed: a signal without content, the client refetches it. */
  collectorChanged(): void {
    this.events.emit("collector");
  }

  onCollectorChange(listener: () => void): () => void {
    this.events.on("collector", listener);
    return () => this.events.off("collector", listener);
  }

  /** A state change: always announced. */
  changed(batchId: string): void {
    this.lastEmit.set(batchId, Date.now());
    this.events.emit("change", batchId);
  }

  /** New bytes: announced when the last signal of the batch is old enough. */
  progressed(batchId: string): void {
    if (Date.now() - (this.lastEmit.get(batchId) ?? 0) >= PROGRESS_INTERVAL_MS)
      this.changed(batchId);
  }
}
