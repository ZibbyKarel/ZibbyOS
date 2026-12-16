import { homedir } from "node:os";
import * as path from "node:path";
import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from "@nestjs/common";
import type {
  CreateDownloadBatch,
  DownloadBatch,
  DownloadItem,
  DownloadItemState,
  DownloadProviderInfo,
  DownloadReason,
  DownloadSearchHit,
  StartDownloadBatch,
} from "@zibby/contracts";
import { collisionResistantId } from "../shared/file-storage";
import { isPrimaryInstance } from "../shared/instance-role";
import { SystemConfigStore } from "../system/system-config.store";
import { assertWritable, prepareFolder, resolveFolder, sanitizeFileName } from "./destination";
import { DownloadError } from "./download-error";
import { DownloadEventsService } from "./download-events.service";
import { DownloadHttp, toNetworkError } from "./download-http";
import {
  DownloadConflictError,
  DownloadInvalidError,
  DownloadNotFoundError,
} from "./downloads.errors";
import { DownloadsStore } from "./downloads.store";
import { DOWNLOAD_PROVIDERS, type DownloadProvider } from "./providers/provider";
import { type FreeBytes, diskFreeBytes, removePart, transfer } from "./transfer";

export interface DownloadsOptions {
  /** The home folder every destination must lie in. */
  home: string;
  freeBytes: FreeBytes;
  /** Slots taken although none of our transfers runs (another program): wait this long, step by step. */
  slotBackoffMs: readonly number[];
  /** Slots taken by our own transfers: the latest re-check if none of them ends sooner. */
  slotRecheckMs: number;
  /** Waits before the automatic retries of a retryable failure; then the item fails. */
  retryBackoffMs: readonly number[];
  /** How long a shutdown waits for aborted transfers (the process is killed after 5 s). */
  shutdownGraceMs: number;
}
export const DOWNLOADS_OPTIONS = Symbol("DOWNLOADS_OPTIONS");
export const DEFAULT_DOWNLOADS_OPTIONS: DownloadsOptions = {
  home: homedir(),
  freeBytes: diskFreeBytes,
  slotBackoffMs: [30_000, 60_000, 120_000, 300_000],
  slotRecheckMs: 300_000,
  retryBackoffMs: [10_000, 30_000, 60_000],
  shutdownGraceMs: 3_000,
};

/** Wait for a provider that asked for one without saying how long. */
const UNSPECIFIED_WAIT_MS = 5 * 60_000;
const PROBE_PARALLEL = 4;
const SPEED_SAMPLE_MS = 1_000;
/** `setTimeout` cannot hold arbitrarily long waits; the queue just looks again. */
const MAX_TIMER_MS = 60 * 60_000;

const FINISHED: ReadonlySet<DownloadItemState> = new Set(["done", "failed", "cancelled"]);
const RETRYABLE: ReadonlySet<DownloadItemState> = new Set([
  "failed",
  "cancelled",
  "needs-operator",
]);
const PAUSABLE: ReadonlySet<DownloadItemState> = new Set([
  "queued",
  "resolving",
  "downloading",
  "waiting",
]);

/** A running attempt. Aborting it means someone else already set the item's next state. */
interface Attempt {
  batch: DownloadBatch;
  item: DownloadItem;
  abort: AbortController;
  settled: Promise<void>;
  /** The transfer request was sent, so the provider counts it as a running download. */
  transferring: boolean;
}

/** A provider that answered "no free slot": nothing new is asked of it before `until`. */
interface SlotHold {
  until: number;
  step: number;
}

const iso = (ms: number) => new Date(ms).toISOString();

/**
 * The download queue. The primary instance owns it: state lives in memory there and every
 * transition is written to the batch file. A secondary instance only reads the files.
 *
 * Nothing starts by itself: the queue takes only items with `acceptedAt`, and {@link start} is
 * the one place that sets it.
 */
@Injectable()
export class DownloadsService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(DownloadsService.name);
  private readonly batches = new Map<string, DownloadBatch>();
  private readonly active = new Map<DownloadItem, Attempt>();
  /** Provider id -> times at which slots of ended transfers become free again. */
  private readonly cooling = new Map<string, number[]>();
  private readonly holds = new Map<string, SlotHold>();
  private readonly writes = new Set<Promise<void>>();
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  private unsubscribe: () => void = () => undefined;

  constructor(
    private readonly store: DownloadsStore,
    private readonly config: SystemConfigStore,
    private readonly events: DownloadEventsService,
    private readonly http: DownloadHttp,
    @Inject(DOWNLOAD_PROVIDERS) private readonly providers: readonly DownloadProvider[],
    @Inject(DOWNLOADS_OPTIONS) private readonly options: DownloadsOptions,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (!isPrimaryInstance()) return;
    for (const batch of await this.store.readAll()) {
      this.batches.set(batch.id, batch);
      let changed = false;
      for (const item of batch.items) changed = (await this.recover(item)) || changed;
      if (changed) this.save(batch);
    }
    this.running = true;
    this.unsubscribe = this.config.onChange(() => this.pump());
    this.pump();
  }

  /** Abort every transfer, put it back in the queue and flush the files. */
  async onModuleDestroy(): Promise<void> {
    if (!this.running) return;
    this.running = false;
    this.unsubscribe();
    clearTimeout(this.timer);
    const attempts = [...this.active.values()];
    for (const { batch, item, abort } of attempts) {
      if (item.state === "resolving" || item.state === "downloading") {
        this.set(item, { state: "queued", bytesPerSec: null });
        this.save(batch);
      }
      abort.abort();
    }
    let grace: NodeJS.Timeout | undefined;
    await Promise.race([
      Promise.all(attempts.map((a) => a.settled)).then(() => this.flush()),
      new Promise<void>((resolve) => {
        grace = setTimeout(resolve, this.options.shutdownGraceMs);
      }),
    ]);
    clearTimeout(grace);
  }

  // --- reads ---

  async list(): Promise<DownloadBatch[]> {
    const all = this.running ? [...this.batches.values()] : await this.store.readAll();
    return structuredClone(all).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async get(id: string): Promise<DownloadBatch> {
    const batch = (await this.list()).find((b) => b.id === id);
    if (!batch) throw new DownloadNotFoundError(`Download batch "${id}" not found`);
    return batch;
  }

  listProviders(): DownloadProviderInfo[] {
    return this.providers.map((p) => ({
      id: p.id,
      name: p.name,
      canSearch: p.search !== undefined,
      ...p.capabilities.anonymous,
    }));
  }

  async search(providerId: string, query: string): Promise<DownloadSearchHit[]> {
    const provider = this.provider(providerId);
    if (!provider?.search)
      throw new DownloadNotFoundError(`No searchable provider "${providerId}"`);
    return provider.search(query);
  }

  // --- operations ---

  /** Look the links up and store them as a proposal. Starts nothing. */
  async create(input: CreateDownloadBatch): Promise<DownloadBatch> {
    this.assertOwner();
    const urls = [...new Set(input.urls)].map((url) => {
      const provider = this.providers.find((p) => p.matches(new URL(url)));
      if (!provider) throw new DownloadInvalidError(`No download provider supports ${url}`);
      return { url, provider };
    });
    const destination = await this.folder(
      input.destination ?? this.config.current().defaultDownloadDir,
    );
    const items: DownloadItem[] = new Array(urls.length);
    let next = 0;
    const worker = async () => {
      for (let i = next++; i < urls.length; i = next++) {
        const { url, provider } = urls[i] as (typeof urls)[number];
        items[i] = await this.propose(String(i + 1), url, provider, destination);
      }
    };
    await Promise.all(Array.from({ length: PROBE_PARALLEL }, worker));
    const first = (items[0] as DownloadItem).name;
    const batch: DownloadBatch = {
      id: collisionResistantId("dl"),
      title:
        input.title ?? (items.length === 1 ? first : `${first} +${items.length - 1}`).slice(0, 200),
      destination,
      createdAt: iso(Date.now()),
      startedAt: null,
      items,
    };
    this.assertOwner();
    await this.store.write(batch);
    this.batches.set(batch.id, batch);
    this.events.changed(batch.id);
    return structuredClone(batch);
  }

  /** The explicit start: accept the selected (default: all) proposed items into the queue. */
  async start(id: string, input: StartDownloadBatch): Promise<DownloadBatch> {
    const batch = this.owned(id);
    const pick = () => {
      const items = input.itemIds
        ? input.itemIds.map((itemId) => this.itemOf(batch, itemId))
        : batch.items.filter((i) => i.state === "proposed");
      if (items.length === 0 || items.some((i) => i.state !== "proposed"))
        throw new DownloadConflictError("Only proposed items can be started");
      if (input.destination !== undefined && batch.startedAt !== null)
        throw new DownloadConflictError("The folder is fixed once the batch was started");
      return items;
    };
    pick();
    const destination = await this.folder(input.destination ?? batch.destination);
    await prepareFolder(destination, this.options.home).catch(rethrowInvalid);
    // Another request may have changed the batch while the folder was checked.
    const items = pick();
    if (batch.startedAt !== null && destination !== batch.destination)
      throw new DownloadConflictError("The batch folder changed, try again");
    const now = iso(Date.now());
    batch.destination = destination;
    batch.startedAt ??= now;
    for (const item of items) {
      item.acceptedAt = now;
      this.enqueue(item);
    }
    return this.commit(batch);
  }

  async cancelBatch(id: string): Promise<DownloadBatch> {
    const batch = this.owned(id);
    const open = batch.items.filter((i) => !FINISHED.has(i.state));
    if (open.length === 0) throw new DownloadConflictError("Nothing left to cancel");
    await Promise.all(open.map((item) => this.halt(item, "cancelled")));
    return this.commit(batch);
  }

  async pauseItem(id: string, itemId: string): Promise<DownloadItem> {
    return this.changeItem(id, itemId, PAUSABLE, (item) => this.halt(item, "paused"));
  }

  async resumeItem(id: string, itemId: string): Promise<DownloadItem> {
    return this.changeItem(id, itemId, new Set(["paused"]), (item) => this.enqueue(item));
  }

  async cancelItem(id: string, itemId: string): Promise<DownloadItem> {
    const open = (item: DownloadItem) => !FINISHED.has(item.state);
    return this.changeItem(id, itemId, open, (item) => this.halt(item, "cancelled"));
  }

  /** Only for items that were started before: a retry must not be a way around the start. */
  async retryItem(id: string, itemId: string): Promise<DownloadItem> {
    const allowed = (item: DownloadItem) => item.acceptedAt !== null && RETRYABLE.has(item.state);
    return this.changeItem(id, itemId, allowed, (item) => this.enqueue(item));
  }

  private async changeItem(
    id: string,
    itemId: string,
    allowed: ReadonlySet<DownloadItemState> | ((item: DownloadItem) => boolean),
    change: (item: DownloadItem) => Promise<void> | void,
  ): Promise<DownloadItem> {
    const batch = this.owned(id);
    const item = this.itemOf(batch, itemId);
    if (!(typeof allowed === "function" ? allowed(item) : allowed.has(item.state)))
      throw new DownloadConflictError(`Not possible while the item is "${item.state}"`);
    await change(item);
    await this.commit(batch);
    return structuredClone(item);
  }

  // --- item state ---

  private set(item: DownloadItem, patch: Partial<DownloadItem>): void {
    Object.assign(item, patch, { updatedAt: iso(Date.now()) });
  }

  private enqueue(item: DownloadItem): void {
    if (item.acceptedAt === null)
      throw new DownloadConflictError("The item was never started, start its batch");
    this.set(item, { state: "queued", wait: null, error: null, retries: 0, finishedAt: null });
  }

  /** Move an item out of the queue and stop its attempt; returns once its files are settled. */
  private async halt(item: DownloadItem, state: "paused" | "cancelled"): Promise<void> {
    const attempt = this.active.get(item);
    this.set(item, {
      state,
      wait: null,
      bytesPerSec: null,
      finishedAt: state === "cancelled" ? iso(Date.now()) : null,
    });
    attempt?.abort.abort();
    await attempt?.settled;
    // An attempt that finished in the same moment stays `done`.
    if (!attempt && item.state === state) await this.dropPart(item);
  }

  /** Delete the partial file unless a later attempt can continue it. */
  private async dropPart(item: DownloadItem): Promise<void> {
    const resumable = this.provider(item.providerId)?.capabilities.anonymous.resumable ?? false;
    const keep = resumable && item.state !== "cancelled" && item.state !== "failed";
    if (keep && item.partPath !== null) return;
    const { partPath } = item;
    this.set(item, { receivedBytes: 0, partPath: null });
    if (partPath !== null)
      await removePart(partPath).catch((error: unknown) =>
        this.logger.warn(`Could not remove a partial download: ${String(error)}`),
      );
  }

  /** Bring an item read from disk back to a state that is true after a restart. */
  private async recover(item: DownloadItem): Promise<boolean> {
    if (item.acceptedAt === null) {
      if (FINISHED.has(item.state) || item.state === "proposed") return false;
      this.set(item, { state: "proposed", wait: null });
      return true;
    }
    const interrupted = item.state === "resolving" || item.state === "downloading";
    if (interrupted) this.set(item, { state: "queued", bytesPerSec: null });
    if (item.state === "queued" && (interrupted || item.partPath !== null)) {
      await this.dropPart(item);
      return true;
    }
    return false;
  }

  private async propose(
    id: string,
    url: string,
    provider: DownloadProvider,
    destination: string,
  ): Promise<DownloadItem> {
    const now = iso(Date.now());
    const item: DownloadItem = {
      id,
      providerId: provider.id,
      url,
      name: "download",
      size: null,
      state: "proposed",
      acceptedAt: null,
      receivedBytes: 0,
      bytesPerSec: null,
      wait: null,
      error: null,
      retries: 0,
      partPath: null,
      path: null,
      createdAt: now,
      updatedAt: now,
      finishedAt: null,
    };
    try {
      await this.probe(item, provider, destination);
    } catch (error) {
      const { reason, message, retryable } = toNetworkError(error);
      // A passing problem leaves a proposal whose file is looked up again when it runs.
      this.set(item, {
        error: { reason, message },
        ...(retryable ? {} : { state: "failed" as const, finishedAt: now }),
      });
    }
    return item;
  }

  /** Fill in name and size; throws when the file is gone, refused or no longer the same. */
  private async probe(
    item: DownloadItem,
    provider: DownloadProvider,
    destination: string,
    signal?: AbortSignal,
  ): Promise<void> {
    const found = await provider.probe(item.url, signal);
    if (found.kind === "failed")
      throw new DownloadError(found.reason, found.message, found.retryable);
    if (item.size !== null && found.size !== item.size)
      throw new DownloadError("file-changed", "the file changed since it was proposed", false);
    if (item.size === null)
      this.set(item, { name: sanitizeFileName(found.name), size: found.size });
    await assertWritable(path.join(destination, item.name), this.options.home);
  }

  // --- queue ---

  /** Start whatever may start now and set a timer for the next moment something could. */
  private pump(): void {
    if (!this.running) return;
    const now = Date.now();
    const queued: { batch: DownloadBatch; item: DownloadItem }[] = [];
    for (const batch of this.batches.values()) {
      let changed = false;
      for (const item of batch.items) {
        if (item.state === "waiting" && Date.parse(item.wait?.until ?? "") > now) continue;
        if (item.state === "waiting") {
          this.set(item, { state: "queued", wait: null });
          changed = true;
        }
        if (item.state === "queued" && item.acceptedAt !== null && !this.active.has(item))
          queued.push({ batch, item });
      }
      if (changed) this.announce(batch);
    }
    queued.sort((a, b) => (a.item.acceptedAt ?? "").localeCompare(b.item.acceptedAt ?? ""));
    for (const { batch, item } of queued) {
      if (this.active.size >= this.config.current().maxConcurrentDownloads) break;
      const provider = this.provider(item.providerId);
      if (!provider) {
        this.fail(item, new DownloadError("provider-error", "the provider is gone", false));
        this.announce(batch);
      } else if (this.hasSlot(provider, now)) this.run(batch, item, provider);
    }
    this.schedule(now);
  }

  private schedule(now: number): void {
    clearTimeout(this.timer);
    const times = [
      ...[...this.batches.values()].flatMap((b) =>
        b.items.flatMap((i) => (i.state === "waiting" && i.wait ? [Date.parse(i.wait.until)] : [])),
      ),
      ...[...this.cooling.values()].flat(),
      ...[...this.holds.values()].map((h) => h.until),
    ].filter((t) => t > now);
    if (times.length === 0) return;
    this.timer = setTimeout(() => this.pump(), Math.min(...times, now + MAX_TIMER_MS) - now);
    this.timer.unref();
  }

  private coolingSlots(provider: DownloadProvider, now: number): number[] {
    const left = (this.cooling.get(provider.id) ?? []).filter((t) => t > now);
    this.cooling.set(provider.id, left);
    return left;
  }

  private hasSlot(provider: DownloadProvider, now: number): boolean {
    if ((this.holds.get(provider.id)?.until ?? 0) > now) return false;
    const inUse = [...this.active.values()].filter((a) => a.item.providerId === provider.id);
    return (
      inUse.length + this.coolingSlots(provider, now).length <
      provider.capabilities.anonymous.maxParallel
    );
  }

  private run(batch: DownloadBatch, item: DownloadItem, provider: DownloadProvider): void {
    const attempt: Attempt = {
      batch,
      item,
      abort: new AbortController(),
      settled: Promise.resolve(),
      transferring: false,
    };
    this.active.set(item, attempt);
    this.set(item, { state: "resolving", bytesPerSec: null });
    this.announce(batch);
    attempt.settled = this.attempt(attempt, provider)
      .catch(async (error: unknown) => {
        // Aborted: pause, cancel or shutdown already decided the state.
        if (!attempt.abort.signal.aborted) this.fail(item, toNetworkError(error));
        await this.dropPart(item);
      })
      .catch((error: unknown) => this.logger.error(`Download attempt failed: ${String(error)}`))
      .finally(() => {
        this.active.delete(item);
        if (attempt.transferring) this.coolDown(provider);
        this.announce(batch);
        this.pump();
      });
  }

  private async attempt(attempt: Attempt, provider: DownloadProvider): Promise<void> {
    const { batch, item, abort } = attempt;
    const { signal } = abort;
    await this.probe(item, provider, batch.destination, signal);
    signal.throwIfAborted();
    const link = await provider.resolve(item.url, undefined, signal);
    signal.throwIfAborted();
    if (link.kind === "failed") throw new DownloadError(link.reason, link.message, link.retryable);
    if (link.kind === "needs-operator") {
      const { reason, message } = link;
      return this.set(item, { state: "needs-operator", error: { reason, message } });
    }
    if (link.kind === "wait") {
      const until =
        link.until?.getTime() ??
        (link.reason === "slots"
          ? this.holdSlots(provider, item)
          : Date.now() + UNSPECIFIED_WAIT_MS);
      return this.waitUntil(item, until, link.reason);
    }
    this.holds.delete(provider.id);
    attempt.transferring = true;
    this.set(item, { state: "downloading" });
    this.announce(batch);
    const result = await transfer({
      http: this.http,
      url: link.url,
      headers: link.headers,
      hosts: provider.capabilities.transferHosts,
      resumable: link.resumable,
      size: item.size,
      folder: batch.destination,
      home: this.options.home,
      name: item.name,
      partPath: item.partPath,
      freeBytes: this.options.freeBytes,
      reservedBytes: this.outstandingBytes(item),
      signal,
      onPart: (partPath) => {
        this.set(item, { partPath });
        this.save(batch);
      },
      onBytes: this.meter(attempt),
    });
    this.set(item, {
      state: "done",
      path: result.path,
      size: result.size,
      receivedBytes: result.size,
      bytesPerSec: null,
      wait: null,
      error: null,
      finishedAt: iso(Date.now()),
    });
  }

  /** Live progress: bytes on every chunk, speed and the (throttled) signal once a second. */
  private meter({ batch, item, abort }: Attempt): (received: number) => void {
    let sampleAt = Date.now();
    let sampleBytes: number | null = null;
    return (received) => {
      if (abort.signal.aborted) return;
      sampleBytes ??= item.receivedBytes;
      item.receivedBytes = received;
      const elapsed = Date.now() - sampleAt;
      if (elapsed < SPEED_SAMPLE_MS) return;
      item.bytesPerSec = Math.max(0, Math.round(((received - sampleBytes) * 1000) / elapsed));
      sampleAt = Date.now();
      sampleBytes = received;
      this.events.progressed(batch.id);
    };
  }

  private outstandingBytes(except: DownloadItem): number {
    return [...this.active.values()]
      .filter((a) => a.transferring && a.item !== except)
      .reduce((sum, { item }) => sum + Math.max(0, (item.size ?? 0) - item.receivedBytes), 0);
  }

  /** "No free slot": decide when to ask this provider again. */
  private holdSlots(provider: DownloadProvider, item: DownloadItem): number {
    const now = Date.now();
    const hold = this.holds.get(provider.id);
    // A parallel attempt got the same answer a moment ago.
    if (hold && hold.until > now) return hold.until;
    const cooling = this.coolingSlots(provider, now);
    const ours = [...this.active.values()].some(
      (a) => a.transferring && a.item !== item && a.item.providerId === provider.id,
    );
    let step = 0;
    let until: number;
    if (cooling.length > 0) until = Math.min(...cooling);
    else if (ours) until = now + this.options.slotRecheckMs;
    else {
      step = hold?.step ?? 0;
      const backoff = this.options.slotBackoffMs;
      until = now + (backoff[Math.min(step, backoff.length - 1)] ?? UNSPECIFIED_WAIT_MS);
      step += 1;
    }
    this.holds.set(provider.id, { until, step });
    return until;
  }

  /** One of our transfers ended: its slot frees shortly, so wake whoever waits for one. */
  private coolDown(provider: DownloadProvider): void {
    const free = Date.now() + provider.capabilities.slotReleaseMs;
    this.cooling.set(provider.id, [...this.coolingSlots(provider, Date.now()), free]);
    const hold = this.holds.get(provider.id);
    if (hold) this.holds.set(provider.id, { until: Math.min(hold.until, free), step: 0 });
    for (const batch of this.batches.values())
      for (const item of batch.items)
        if (
          item.providerId === provider.id &&
          item.wait?.reason === "slots" &&
          Date.parse(item.wait.until) > free
        ) {
          this.waitUntil(item, free, "slots");
          this.announce(batch);
        }
  }

  private waitUntil(item: DownloadItem, until: number, reason: DownloadReason): void {
    this.set(item, { state: "waiting", wait: { until: iso(until), reason }, bytesPerSec: null });
  }

  private fail(item: DownloadItem, { reason, message, retryable }: DownloadError): void {
    this.set(item, { error: { reason, message }, bytesPerSec: null });
    const backoff = this.options.retryBackoffMs[item.retries];
    if (retryable && backoff !== undefined) {
      item.retries += 1;
      this.waitUntil(item, Date.now() + backoff, reason);
    } else this.set(item, { state: "failed", wait: null, finishedAt: iso(Date.now()) });
  }

  // --- helpers ---

  private provider(id: string): DownloadProvider | undefined {
    return this.providers.find((p) => p.id === id);
  }

  private assertOwner(): void {
    if (!this.running)
      throw new DownloadConflictError("Downloads are managed by the primary ZibbyOS instance");
  }

  private owned(id: string): DownloadBatch {
    this.assertOwner();
    const batch = this.batches.get(id);
    if (!batch) throw new DownloadNotFoundError(`Download batch "${id}" not found`);
    return batch;
  }

  private itemOf(batch: DownloadBatch, itemId: string): DownloadItem {
    const item = batch.items.find((i) => i.id === itemId);
    if (!item) throw new DownloadNotFoundError(`Download item "${itemId}" not found`);
    return item;
  }

  private async folder(folder: string): Promise<string> {
    return resolveFolder(folder, this.options.home).catch(rethrowInvalid);
  }

  /** Write the batch, tell the clients and let the queue react; returns a snapshot. */
  private async commit(batch: DownloadBatch): Promise<DownloadBatch> {
    await this.store.write(batch);
    this.events.changed(batch.id);
    this.pump();
    return structuredClone(batch);
  }

  private announce(batch: DownloadBatch): void {
    this.save(batch);
    this.events.changed(batch.id);
  }

  private save(batch: DownloadBatch): void {
    const write = this.store
      .write(batch)
      .catch((error: unknown) =>
        this.logger.error(`Could not save download batch ${batch.id}: ${String(error)}`),
      )
      .finally(() => this.writes.delete(write));
    this.writes.add(write);
  }

  private async flush(): Promise<void> {
    while (this.writes.size > 0) await Promise.all(this.writes);
  }
}

function rethrowInvalid(error: unknown): never {
  if (error instanceof DownloadError)
    throw new DownloadInvalidError(`Folder not allowed: ${error.message}`);
  throw error;
}
