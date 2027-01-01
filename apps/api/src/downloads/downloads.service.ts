import { type FSWatcher, mkdirSync, watch } from "node:fs";
import { cp, lstat, rm } from "node:fs/promises";
import { AsyncLocalStorage } from "node:async_hooks";
import { homedir } from "node:os";
import * as path from "node:path";
import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
  type OnModuleInit,
  Optional,
} from "@nestjs/common";
import {
  type CreateDownloadBatch,
  DEFAULT_FINISHED_BATCHES,
  DOWNLOAD_APPROVAL_TTL_MS,
  type DownloadBatch,
  type DownloadControl,
  type DownloadItem,
  type DownloadItemState,
  type DownloadProviderInfo,
  type DownloadReason,
  type DownloadSearchHit,
  type DownloadSelection,
  MAX_OPEN_PROPOSALS,
  MAX_OPEN_PROPOSALS_PER_REQUESTER,
  MAX_PROPOSALS_PER_WINDOW,
  PROPOSAL_WINDOW_MS,
  type TorrentInspection,
  parseMagnet,
  trackerHosts,
} from "@zibby/contracts";
import { ActivityLogService } from "../activity/activity-log.service";
import { ApprovalsService } from "../approvals/approvals.service";
import { AutonomyService } from "../autonomy/autonomy.service";
import { agentSandboxActive } from "../shared/agent-sandbox";
import { collisionResistantId } from "../shared/file-storage";
import { isPrimaryInstance } from "../shared/instance-role";
import { KbRegistryService } from "../memory/kb-registry.service";
import { SystemConfigStore } from "../system/system-config.store";
import {
  assertWritableFile,
  numberedName,
  prepareFolder,
  resolveFolder,
  sanitizeFileName,
} from "./destination";
import { DownloadAccountsService } from "./accounts/download-accounts.service";
import { linkKey } from "./collector-url";
import { DownloadError } from "./download-error";
import { DownloadEventsService } from "./download-events.service";
import { DownloadHttp, toNetworkError } from "./download-http";
import {
  DownloadConflictError,
  DownloadInvalidError,
  DownloadNotFoundError,
} from "./downloads.errors";
import { DownloadsStore } from "./downloads.store";
import {
  DOWNLOAD_PROVIDERS,
  type DownloadProvider,
  type ProbeResult,
  type ResolveResult,
} from "./providers/provider";
import {
  InvalidTorrentError,
  TORRENT_ENGINE,
  type TorrentEngine,
  TorrentEngineCrashedError,
  type TorrentMeta,
} from "./torrent/torrent-engine";
import { readTorrentFile } from "./torrent/torrent-file";
import { type TorrentLayout, planLayout } from "./torrent/torrent-layout";
import { type TorrentSelection, planSelection } from "./torrent/torrent-selection";
import {
  TorrentStalledError,
  createStaging,
  planStaging,
  savedMeta,
  stableFileName,
  transferTorrent,
} from "./torrent/torrent-transfer";
import { magnetOf } from "./torrent/uploaded-torrent";
import { urlFileName } from "./remote-file";
import {
  type FreeBytes,
  MAX_NAME_TRIES,
  ResumeRejectedError,
  assertSpace,
  diskFreeBytes,
  removePart,
  transfer,
} from "./transfer";
import { quarantineFile, quarantineTree } from "./quarantine";
import { unverifiedNote } from "./unverified-magnet";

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
  /** The longest an item keeps waiting for its link (busy provider, no free slot) before it fails. */
  maxWaitMs: number;
  /** How long one attempt looks for a torrent's metadata; it holds a download slot meanwhile. */
  torrentMetadataMs: number;
  /** A torrent without a new verified byte for this long gives its slot back. */
  torrentStallMs: number;
  /** The first wait before peers of a torrent are looked for again; it doubles with every miss. */
  torrentRetryMs: number;
  /** The first wait after a site's free limit; it doubles with every miss, up to 12 times this. */
  freeLimitRetryMs: number;
  /** Whether agents are sandboxed, so that they cannot have written the state files. */
  sandboxed: () => boolean;
}
export const DOWNLOADS_OPTIONS = Symbol("DOWNLOADS_OPTIONS");
export const DEFAULT_DOWNLOADS_OPTIONS: DownloadsOptions = {
  home: homedir(),
  freeBytes: diskFreeBytes,
  slotBackoffMs: [30_000, 60_000, 120_000, 300_000],
  slotRecheckMs: 300_000,
  // 3 quick tries, then 12 more 5 minutes apart (about an hour); each attempt probes the file first.
  retryBackoffMs: [10_000, 30_000, 60_000, ...Array<number>(12).fill(300_000)],
  shutdownGraceMs: 3_000,
  maxWaitMs: 24 * 60 * 60_000,
  torrentMetadataMs: 90_000,
  torrentStallMs: 300_000,
  torrentRetryMs: 300_000,
  freeLimitRetryMs: 300_000,
  sandboxed: () => agentSandboxActive(),
};

/** Wait for a provider that asked for one without saying how long. */
const UNSPECIFIED_WAIT_MS = 5 * 60_000;
/** Most lookups at once per provider; a provider that allows fewer transfers gets that many. */
const PROBE_PARALLEL = 4;
/** Restarts from byte 0 of a file that cannot be resumed; each one downloads it all again. */
const MAX_ZERO_RESTARTS = 3;
const SPEED_SAMPLE_MS = 1_000;
/** The longest wait for peers, in `torrentRetryMs` (an hour by default). */
const MAX_PEER_WAIT_FACTOR = 12;
/** The longest wait for a site's free limit, in `freeLimitRetryMs` (an hour by default). */
const MAX_FREE_LIMIT_WAIT_FACTOR = 12;
/** So many crashes of the torrent engine without new data in between fail the item. */
const MAX_ENGINE_CRASHES = 3;
/** `setTimeout` cannot hold arbitrarily long waits; the queue just looks again. */
const MAX_TIMER_MS = 60 * 60_000;

const FINISHED: ReadonlySet<DownloadItemState> = new Set(["done", "failed", "cancelled"]);
/** Waits for the operator, has ended or is gone: nothing but the operator sets it running. */
const isStopped = (state: DownloadItemState | undefined) =>
  state === undefined || state === "paused" || state === "needs-operator" || FINISHED.has(state);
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
  /** Whether the transfer link can continue a part; unset before there is one. */
  resumable?: boolean;
  batch: DownloadBatch;
  item: DownloadItem;
  abort: AbortController;
  settled: Promise<void>;
  /** The transfer request was sent, so the provider counts it as a running download. */
  transferring: boolean;
  /** The restart entry of this attempt being written; `settled` waits for it. */
  logging?: Promise<void>;
  /** Host of the transfer link once the provider resolved one (for the restart log). */
  host?: string;
}

/** A provider that answered "no free slot": nothing new is asked of it before `until`. */
interface SlotHold {
  until: number;
  step: number;
}

/** Host of a link, or `""` when it is not a URL. */
function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

/** Human-readable size. */
export function formatSize(bytes: number | null): string {
  if (bytes === null) return "unknown size";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const step = Math.min(Math.floor(Math.log10(Math.max(bytes, 1)) / 3), units.length - 1);
  return `${(bytes / 1000 ** step).toFixed(step === 0 ? 0 : 1)} ${units[step]}`;
}

const isProposed = (item: DownloadItem) => item.state === "proposed";

const iso = (ms: number) => new Date(ms).toISOString();

/** Wait this long after the last file event before reloading. */
const RELOAD_DEBOUNCE_MS = 150;

/** JSON with sorted keys: equal content compares equal whatever the key order. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v !== null && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  );
}

/** Make `target` hold exactly `source`'s fields, keeping the object (others hold references to it). */
function replaceContent<T extends object>(target: T, source: T): void {
  for (const key of Object.keys(target))
    if (!(key in source)) delete (target as Record<string, unknown>)[key];
  Object.assign(target, source);
}

/** `was` with the fields a hand edit may change without touching a running attempt. */
const withEditable = (was: DownloadItem, edited: DownloadItem): DownloadItem => {
  const next = { ...was, position: edited.position, restarts: edited.restarts };
  if (!next.restarts) delete next.restarts;
  return next;
};

/** Queue order: the lowest starts first ({@link DownloadItem.position}, else the start time). */
const queueOrder = (item: DownloadItem) => item.position ?? Date.parse(item.acceptedAt ?? "");

/**
 * The download queue. The batch files are the source of truth: the primary instance runs the queue
 * from live objects, writes every transition to the batch file, and watches the files, so a hand
 * edit (an item or a whole batch removed, a state or `position` changed, a new batch file) takes
 * effect at once ({@link reload}). A write never lands over a hand edit (`DownloadsStore.write`).
 * A secondary instance only reads the files.
 *
 * Nothing starts by itself: the queue takes only items with `acceptedAt`, {@link start} is the one
 * place that sets it, and only `DownloadApprovalService` calls that: on an approved `download-batch`
 * approval, or for the operator's own add, which leaves an approval that is approved from the start. While ZIBBY is paused no transfer starts; running ones finish.
 * The operator's global stop ({@link setStopped}, persisted in `queue.control.json`) holds the queue
 * the same way but also sends running transfers back to it; play lets it go on.
 */
@Injectable()
export class DownloadsService implements OnModuleInit, OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(DownloadsService.name);
  private readonly batches = new Map<string, DownloadBatch>();
  private readonly active = new Map<DownloadItem, Attempt>();
  /** Items whose file is being copied to another folder: nothing starts or changes them. */
  private readonly moving = new Set<DownloadItem>();
  /** Provider id -> times at which slots of ended transfers become free again. */
  private readonly cooling = new Map<string, number[]>();
  private readonly holds = new Map<string, SlotHold>();
  /**
   * When an item began waiting for its link (the wait is capped from there,
   * {@link DownloadsOptions.maxWaitMs}) and how many times in a row it was sent to wait. From
   * `idleFrom` on nobody asks for it (held, or queued behind others): {@link run} moves `since` on
   * by that time, so it does not count.
   */
  private readonly waitingSince = new Map<
    DownloadItem,
    { since: number; misses: number; idleFrom: number }
  >();
  /** Crashes of the torrent engine since an item's last new data; in memory only. */
  private readonly engineCrashes = new WeakMap<DownloadItem, number>();
  /** Broken transfers of an item that cost all its bytes; see {@link MAX_ZERO_RESTARTS}. */
  private readonly zeroRestarts = new WeakMap<DownloadItem, number>();
  private readonly writes = new Set<Promise<void>>();
  /** Agent proposals being looked up right now (not stored yet), per requester. */
  private readonly proposing = new Map<string, string[]>();
  /** When each agent last proposed, for the rate limit. */
  private readonly proposedAt = new Map<string, number[]>();
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  /** The operator stopped every download ({@link setStopped}). */
  private stopped = false;
  /**
   * Items the operator started by hand while stopped: the stop does not hold them. In memory only,
   * so a hand edit or a restart never lifts the stop; a new stop or play empties it.
   */
  private released = new WeakSet<DownloadItem>();
  private unsubscribe: () => void = () => undefined;
  /** Watches the batch files for hand edits ({@link reload}). */
  private watcher: FSWatcher | undefined;
  private reloadTimer: NodeJS.Timeout | undefined;
  /** Batches whose first write is on its way ({@link createBatch}); a reload leaves them alone. */
  private readonly creating = new Set<string>();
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
  private reloading: Promise<void> = Promise.resolve();

  constructor(
    private readonly store: DownloadsStore,
    private readonly config: SystemConfigStore,
    private readonly events: DownloadEventsService,
    private readonly http: DownloadHttp,
    @Inject(DOWNLOAD_PROVIDERS) private readonly providers: readonly DownloadProvider[],
    @Inject(DOWNLOADS_OPTIONS) private readonly options: DownloadsOptions,
    private readonly approvals: ApprovalsService,
    // Optional for bare unit tests; the global AutonomyModule supplies it live.
    @Optional() private readonly autonomy?: AutonomyService,
    // Optional likewise: without it every download is anonymous.
    @Optional() private readonly accounts?: DownloadAccountsService,
    // Optional likewise: its roots are folders a download may never land in.
    @Optional() private readonly kbs?: KbRegistryService,
    // Optional likewise; the global ActivityLogModule supplies it live (one entry per failed file).
    @Optional() private readonly activity?: ActivityLogService,
    // Optional likewise: only an uploaded `.torrent` file needs it here (links bring their own).
    @Optional() @Inject(TORRENT_ENGINE) private readonly torrents?: TorrentEngine,
  ) {}

  /** Whether an agent cannot have written the state and approval files (the macOS sandbox). */
  trustsFiles(): boolean {
    return this.options.sandboxed();
  }

  /** Load the state; the queue itself starts once every module is ready. */
  async onModuleInit(): Promise<void> {
    if (!isPrimaryInstance()) return;
    await this.accounts?.load();
    for (const [id, file] of await this.store.readFiles()) {
      if (file === "invalid") continue;
      await this.store.adopt(id, file.raw);
      const { batch } = file;
      this.batches.set(batch.id, batch);
      // A state file is only a claim: nothing in it is trusted before it is checked again.
      let changed = await this.revalidate(batch);
      if (!this.trustsFiles()) changed = this.pauseAccepted(batch) || changed;
      for (const item of batch.items) changed = (await this.recover(item, batch)) || changed;
      if (changed) this.save(batch);
    }
    this.stopped = (await this.store.readControl()).stopped;
    this.running = true;
  }

  /** A file proves no start without the sandbox: what was unfinished waits for the operator. */
  private pauseAccepted(batch: DownloadBatch): boolean {
    const items = batch.items.filter(
      (i) =>
        i.acceptedAt !== null &&
        !FINISHED.has(i.state) &&
        i.state !== "paused" &&
        i.state !== "needs-operator",
    );
    for (const item of items) this.set(item, { state: "paused", wait: null, bytesPerSec: null });
    if (items.length > 0)
      this.logger.warn(
        `Download batch ${batch.id}: no agent sandbox, ${items.length} unfinished file(s) paused`,
      );
    return items.length > 0;
  }

  onApplicationBootstrap(): void {
    if (!this.running) return;
    const unsubscribers = [
      this.config.onChange(() => this.pump()),
      this.autonomy?.onChange(() => this.pump()),
    ];
    this.unsubscribe = () => unsubscribers.forEach((off) => off?.());
    this.watch();
    this.pump();
  }

  /** Abort every transfer, put it back in the queue and flush the files. */
  async onModuleDestroy(): Promise<void> {
    if (!this.running) return;
    this.running = false;
    this.unsubscribe();
    this.watcher?.close();
    clearTimeout(this.reloadTimer);
    await this.reloading;
    clearTimeout(this.timer);
    const attempts = this.requeueActive();
    let grace: NodeJS.Timeout | undefined;
    await Promise.race([
      Promise.all(attempts.map((a) => a.settled)).then(() => this.flush()),
      new Promise<void>((resolve) => {
        grace = setTimeout(resolve, this.options.shutdownGraceMs);
      }),
    ]);
    clearTimeout(grace);
  }

  /** Abort every running attempt and put its item back in the queue; returns the attempts. */
  private requeueActive(): Attempt[] {
    const attempts = [...this.active.values()];
    for (const { batch, item, abort } of attempts) {
      if (item.state === "resolving" || item.state === "downloading") {
        this.set(item, { state: "queued", bytesPerSec: null });
        this.save(batch);
      }
      abort.abort(this.running ? "stopped" : "shutdown");
    }
    return attempts;
  }

  // --- global stop ---

  async control(): Promise<DownloadControl> {
    return this.running ? { stopped: this.stopped } : this.store.readControl();
  }

  /**
   * Stop: running transfers go back to the queue and every accepted, unfinished item is held
   * (`downloads-stopped`). Play: held items go on; items paused one by one stay paused. What the
   * operator starts by hand while stopped runs anyway ({@link release}).
   */
  async setStopped(stopped: boolean): Promise<DownloadControl> {
    this.assertOwner();
    return this.mutation(async () => {
      await this.store.writeControl({ stopped });
      this.applyStopped(stopped);
      this.pump();
      return { stopped };
    });
  }

  private applyStopped(stopped: boolean): void {
    this.stopped = stopped;
    this.released = new WeakSet();
    if (stopped) {
      this.requeueActive();
      // The time stopped is the operator's, not the provider's: it does not count toward maxWaitMs.
      this.waitingSince.clear();
    }
  }

  // --- the files are the source of truth ---

  private watch(): void {
    try {
      mkdirSync(this.store.path, { recursive: true });
      this.watcher = watch(this.store.path, () => this.scheduleReload());
      this.watcher.on("error", (error) =>
        this.logger.warn(`Download state watch failed: ${String(error)}`),
      );
      this.watcher.unref();
    } catch (error) {
      this.logger.warn(`Cannot watch the download state files: ${String(error)}`);
    }
  }

  private scheduleReload(): void {
    if (!this.running) return;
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
  private inMutation(): boolean {
    return this.mutationContext.getStore()?.open === true;
  }

  /**
   * Run an operator/approval change exclusive of a reload: a reload never merges a hand edit into
   * an item a change is working on (both would write the same objects).
   */
  private async mutation<T>(fn: () => Promise<T>): Promise<T> {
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
    if (!this.running) return this.reloading;
    this.reloading = this.reloading
      .then(() => this.mutationContext.exit(() => this.reloadNow()))
      .catch((error: unknown) =>
        this.logger.error(`Could not reload the download state: ${String(error)}`),
      );
    return this.reloading;
  }

  private async reloadNow(): Promise<void> {
    while (this.inflight > 0) await new Promise<void>((wake) => this.idle.push(wake));
    if (!this.running) return;
    this.reloadActive = true;
    try {
      await this.reloadFiles();
    } finally {
      this.reloadActive = false;
    }
  }

  private async reloadFiles(): Promise<void> {
    // Only batches live before the directory was read can be missing from it by hand.
    const before = new Set(this.batches.keys());
    const files = await this.store.readFiles();
    let touched = false;
    for (const id of new Set([...before, ...files.keys()])) {
      if (this.creating.has(id)) continue;
      const file = files.get(id);
      const live = this.batches.get(id);
      // A broken hand edit: the last good state stays (the store logged it, and never writes over it).
      if (file === "invalid") continue;
      if (!file) {
        // Gone by hand.
        if (live) await this.drop(live);
        touched ||= live !== undefined;
        continue;
      }
      if (!file.changed) continue;
      touched = true;
      if (live) await this.merge(live, file.batch, this.store.known(id));
      else await this.adoptNew(file.batch);
      await this.store.adopt(id, file.raw);
      const current = this.batches.get(id);
      if (current) this.announce(current);
    }
    // The global stop is a file too.
    const { stopped } = await this.store.readControl();
    // Without the sandbox a file may set the stop, never lift it: only the operator's play does.
    if (stopped !== this.stopped && (stopped || this.trustsFiles())) {
      this.applyStopped(stopped);
      touched = true;
    }
    if (touched) this.pump();
  }

  /** A batch file deleted by hand: stop its transfers, drop its partial files, forget it. */
  private async drop(batch: DownloadBatch): Promise<void> {
    this.batches.delete(batch.id);
    this.store.forget(batch.id);
    for (const item of batch.items)
      if (!FINISHED.has(item.state) || this.active.has(item)) await this.halt(item, "cancelled");
      else await this.deleteKept(item);
    // Not awaited: the approval's cancel handler calls back into this service.
    void this.approvals
      .cancelPendingForRun(batch.id)
      .catch((error: unknown) =>
        this.logger.warn(`Could not cancel the approval of ${batch.id}: ${String(error)}`),
      );
    this.events.changed(batch.id);
  }

  /**
   * A batch file written by hand: checked like any file read at boot, and only then queued. Nothing
   * in it starts without an approval: proposed items get one asked for.
   */
  private async adoptNew(batch: DownloadBatch): Promise<void> {
    // A start is never written by hand, also not with the approval of a batch that once had this id.
    for (const item of batch.items) if (item.acceptedAt !== null) this.refuseHandStart(item);
    // Whatever approval or start a copied file names belongs to another batch.
    Object.assign(batch, { approvalId: null, expiresAt: null, startedAt: null });
    delete batch.endRecordedAt;
    await this.revalidate(batch);
    for (const item of batch.items) await this.recover(item);
    this.batches.set(batch.id, batch);
    if (batch.approvalId === null && batch.items.some(isProposed))
      // Not awaited: an approval decided at once calls back into this service.
      void this.requestApproval(batch.id).catch((error: unknown) =>
        this.logger.warn(`Could not ask to approve ${batch.id}: ${String(error)}`),
      );
  }

  /**
   * A hand edit of a live batch, merged in place (running attempts hold the batch and item
   * objects), 3-way against the last known content. Batch fields: the file's value where the edit
   * changed it, else the live one. Items: one the edit did not touch stays the live one; one whose
   * edit is only `position` and/or `restarts` keeps running with those taken over; any other touched item takes the
   * file's version (its attempt is stopped first); an item removed from the file is cancelled.
   * A start (`acceptedAt`) is never taken from the edit: an item added by hand, or whose link or
   * acceptance changed, is refused. The whole batch is revalidated like a file read at boot.
   */
  private async merge(
    live: DownloadBatch,
    edited: DownloadBatch,
    base: DownloadBatch | undefined,
  ): Promise<void> {
    const baseItems = new Map(base?.items.map((i) => [i.id, i]));
    const before = new Map(base?.items.map((i) => [i.id, canonical(i)]));
    const liveStates = new Map(live.items.map((i) => [i.id, i.state]));
    for (const item of edited.items) {
      const was = baseItems.get(item.id);
      // New unfinished items, new acceptances, changed links, and items put back to `proposed`
      // (a pending approval would start them unseen) are never taken from the edit.
      const handStart =
        was === undefined
          ? item.acceptedAt !== null || !FINISHED.has(item.state)
          : (item.acceptedAt !== null &&
              (was.acceptedAt === null ||
                was.url !== item.url ||
                was.providerId !== item.providerId)) ||
            (item.state === "proposed" && was.state !== "proposed") ||
            // Without the sandbox an edit may only stop an item. `base` can lag behind a pause
            // not yet written, or hold a forged one, so an edited item that is stopped now counts too.
            (!this.trustsFiles() &&
              item.acceptedAt !== null &&
              item.state !== "paused" &&
              !FINISHED.has(item.state) &&
              (item.state !== was.state ||
                (canonical(item) !== before.get(item.id) && isStopped(liveStates.get(item.id)))));
      if (handStart) this.refuseHandStart(item);
    }
    const asRead = new Map(edited.items.map((i) => [i.id, canonical(i)]));
    await this.revalidate(edited);
    const liveItems = new Map(live.items.map((i) => [i.id, i]));
    const items: DownloadItem[] = [];
    for (const item of edited.items) {
      const current = liveItems.get(item.id);
      liveItems.delete(item.id);
      const keptByRevalidate = canonical(item) === asRead.get(item.id);
      if (current && keptByRevalidate && before.get(item.id) === asRead.get(item.id)) {
        items.push(current);
        continue;
      }
      const was = baseItems.get(item.id);
      if (
        current &&
        was &&
        keptByRevalidate &&
        canonical(withEditable(was, item)) === asRead.get(item.id)
      ) {
        this.set(current, { position: item.position });
        // `restarts` is a record, not state: deleting or trimming it never touches the attempt.
        if (item.restarts) this.set(current, { restarts: item.restarts });
        else delete current.restarts;
        items.push(current);
        continue;
      }
      let lost = 0;
      if (current) {
        const attempt = this.active.get(current);
        lost = attempt ? current.receivedBytes : 0;
        attempt?.abort.abort("hand-edit");
        await attempt?.settled;
        // The aborted attempt may have dropped the partial file: the machine knows better than the copy.
        if (current.partPath === null && item.partPath !== null)
          Object.assign(item, { partPath: null, receivedBytes: 0 });
        replaceContent(current, item);
        this.released.delete(current);
        this.waitingSince.delete(current);
        this.engineCrashes.delete(current); // an edit can be a retry by hand
        this.zeroRestarts.delete(current);
        if (current.state === "cancelled" || current.state === "failed")
          await this.dropPart(current);
      }
      const target = current ?? item;
      await this.recover(target);
      // The aborted attempt could not log it (the edit may even leave `downloading` in the file;
      // recover has queued it by now): the item still ran when it stopped.
      if (
        lost > 0 &&
        target.partPath === null &&
        (target.state === "queued" || target.state === "waiting")
      )
        await this.recordRestart(live, target, {
          reason: "hand-edit",
          resumeAttempted: false,
          bytesBefore: lost,
        });
      items.push(target);
    }
    for (const removed of liveItems.values()) await this.halt(removed, "cancelled");
    const fields: Record<string, unknown> = { items };
    const keys = new Set([...Object.keys(live), ...Object.keys(edited)]);
    for (const key of keys) {
      if (key === "items") continue;
      const fromFile = (edited as Record<string, unknown>)[key];
      const fromBase = (base as Record<string, unknown> | undefined)?.[key];
      const value =
        base === undefined || canonical(fromFile) !== canonical(fromBase)
          ? fromFile
          : (live as Record<string, unknown>)[key];
      if (value !== undefined) fields[key] = value;
    }
    replaceContent(live, fields as DownloadBatch);
  }

  /** An item that claims a start nobody approved: kept as `failed`, never queued. */
  private refuseHandStart(item: DownloadItem): void {
    this.logger.warn(`Download item ${item.id}: a start written by hand is refused`);
    const keep = FINISHED.has(item.state) && item.state !== "done";
    this.set(item, {
      state: keep ? item.state : "failed",
      acceptedAt: null,
      wait: null,
      bytesPerSec: null,
      error: { reason: "start-failed", message: "started by hand without an approval" },
      finishedAt: item.finishedAt ?? iso(Date.now()),
    });
  }

  // --- reads ---

  async list(): Promise<DownloadBatch[]> {
    if (this.running && !this.inMutation()) await this.reloading;
    const all = this.running ? [...this.batches.values()] : await this.store.readAll();
    return structuredClone(all).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /**
   * What the live views poll: every batch that still has something to decide or do, plus the
   * newest `finished` ones. The history grows without bound and every progress event re-reads
   * this, so it must not clone all of it.
   */
  async listRecent(finished: number = DEFAULT_FINISHED_BATCHES): Promise<DownloadBatch[]> {
    if (this.running && !this.inMutation()) await this.reloading;
    const all = this.running ? [...this.batches.values()] : await this.store.readAll();
    const open = (b: DownloadBatch) => b.items.some((i) => !FINISHED.has(i.state));
    const byNewest = (a: DownloadBatch, b: DownloadBatch) => b.createdAt.localeCompare(a.createdAt);
    const done = all.filter((b) => !open(b)).sort(byNewest);
    return structuredClone([...all.filter(open), ...done.slice(0, finished)]).sort(byNewest);
  }

  async get(id: string): Promise<DownloadBatch> {
    const batch = (await this.list()).find((b) => b.id === id);
    if (!batch) throw new DownloadNotFoundError(`Download batch "${id}" not found`);
    return batch;
  }

  /** Files being resolved or transferred right now; queued and waiting ones do not count. */
  activeCount(): number {
    let count = 0;
    for (const { item } of this.active.values())
      if (item.state === "resolving" || item.state === "downloading") count++;
    return count;
  }

  /**
   * The links of every item that is not finished (proposed, queued, running, waiting, paused or needing the
   * operator), for the link collector to skip. Primary instance only.
   */
  openUrls(): string[] {
    this.assertOwner();
    return [...this.batches.values()].flatMap((b) =>
      b.items.filter((i) => !FINISHED.has(i.state)).map((i) => i.url),
    );
  }

  /** Equal for two links to the same file, however they are spelled ({@link linkKey}). */
  linkKey(url: string): string {
    return linkKey(this.providers, url);
  }

  /** The earliest deadline of an undecided proposal, in ms; `null` = none. */
  nextExpiry(): number | null {
    const times = [...this.batches.values()]
      .filter((b) => b.expiresAt !== null && b.items.some((i) => i.state === "proposed"))
      .map((b) => Date.parse(b.expiresAt ?? ""));
    return times.length > 0 ? Math.min(...times) : null;
  }

  listProviders(): DownloadProviderInfo[] {
    return this.providers.map((p) => ({
      id: p.id,
      name: p.name,
      canSearch: p.search !== undefined,
      linkHosts: [...p.linkHosts],
      ...(p.linkSchemes ? { linkSchemes: [...p.linkSchemes] } : {}),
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

  /**
   * Look the links up, store them as a proposal and park the approval that decides it. Starts
   * nothing. `requestedBy` names the run that asked, for the approval text.
   */
  async propose(
    input: CreateDownloadBatch,
    requestedBy?: string,
    /** Set for an agent (a run id, or `chat`): its proposals are capped and rate-limited. */
    agent?: string,
  ): Promise<DownloadBatch> {
    const release = agent ? this.reserveProposal(input.urls, agent) : () => undefined;
    let id: string;
    try {
      ({ id } = await this.createBatch(input, agent));
    } finally {
      release();
    }
    try {
      await this.requestApproval(id, requestedBy);
    } catch (error) {
      // Without an approval nobody could ever decide it.
      await this.cancelBatch(id, { reason: "start-failed", message: "no approval was created" });
      throw error;
    }
    return this.get(id);
  }

  /** Park the batch's approval; nothing to decide when no link could be proposed. */
  async requestApproval(id: string, requestedBy?: string): Promise<void> {
    const batch = this.owned(id);
    const items = batch.items.filter((i) => i.state === "proposed");
    if (items.length === 0) return;
    const approval = await this.approvals.requestApproval({
      runId: batch.id,
      kind: "download-batch",
      skill: "downloads",
      action: "downloads.start",
      risk: "medium",
      detail: [
        `Download ${items.length} file(s) to ${batch.destination}`,
        ...items.flatMap((i) => this.approvalLines(i)),
        ...(requestedBy ? [`Requested by run ${requestedBy}`] : []),
      ].join("\n"),
    });
    this.linkApproval(batch, approval);
  }

  /** Remember which approval decides the batch (also after a crash right after parking it). */
  linkApproval(batch: Pick<DownloadBatch, "id">, approval: { id: string; requestedAt: string }) {
    const owned = this.owned(batch.id);
    owned.approvalId = approval.id;
    owned.expiresAt = iso(Date.parse(approval.requestedAt) + DOWNLOAD_APPROVAL_TTL_MS);
    this.announce(owned);
  }

  /**
   * Admit one more proposal of an agent or refuse it with a message the agent can act on. The
   * returned function ends the reservation once the batch is stored (or failed).
   */
  private reserveProposal(urls: readonly string[], agent: string): () => void {
    const keyOf = (links: readonly string[]) =>
      [...new Set(links.map((url) => this.linkKey(url)))].sort().join("\n");
    const key = keyOf(urls);
    const open = [...this.batches.values()].filter(
      (b) => b.requestedBy !== undefined && b.startedAt === null && b.items.some(isProposed),
    );
    const ours = open.filter((b) => b.requestedBy === agent);
    const inFlight = this.proposing.get(agent) ?? [];
    const same = open.find((b) => keyOf(b.items.map((i) => i.url)) === key);
    if (same || inFlight.includes(key))
      throw new DownloadConflictError(
        same
          ? `These links are already proposed (batch ${same.id}) and wait for the operator. Do not propose them again.`
          : "These links are being proposed right now. Do not propose them again.",
      );
    const all = [...this.proposing.values()].reduce((n, keys) => n + keys.length, open.length);
    if (ours.length + inFlight.length >= MAX_OPEN_PROPOSALS_PER_REQUESTER)
      throw new DownloadConflictError(
        `You already have ${MAX_OPEN_PROPOSALS_PER_REQUESTER} download proposals waiting for the operator. ` +
          "Do not propose more until the operator has decided some of them.",
      );
    if (all >= MAX_OPEN_PROPOSALS)
      throw new DownloadConflictError(
        "Too many download proposals are waiting for the operator. Try again after they decided some.",
      );
    const now = Date.now();
    const recent = (this.proposedAt.get(agent) ?? []).filter((t) => t > now - PROPOSAL_WINDOW_MS);
    if (recent.length >= MAX_PROPOSALS_PER_WINDOW)
      throw new DownloadConflictError(
        "You propose downloads too fast. Wait a few minutes before proposing again.",
      );
    this.proposedAt.set(agent, [...recent, now]);
    this.proposing.set(agent, [...inFlight, key]);
    return () => {
      const left = (this.proposing.get(agent) ?? []).filter((k) => k !== key);
      if (left.length > 0) this.proposing.set(agent, left);
      else this.proposing.delete(agent);
    };
  }

  /**
   * Look the links up and store them as a batch of proposed items. Starts nothing. `approve`, when
   * given, runs after every check and probe and right before the first write (only when some item
   * is still `proposed`); the id it returns is
   * stored as the batch's `approvalId` in that write (no deadline: it is decided already). When it
   * throws nothing is written. Only {@link propose} and `DownloadApprovalService.add` call this.
   */
  async createBatch(
    input: CreateDownloadBatch,
    agent?: string,
    opts: { approve?: (batch: DownloadBatch) => Promise<string> } = {},
  ): Promise<DownloadBatch> {
    this.assertOwner();
    const links = new Map<string, string>();
    for (const url of input.urls) {
      const key = this.linkKey(url);
      if (!links.has(key)) links.set(key, url);
    }
    const urls = [...links.values()].map((url) => {
      const provider = this.providers.find((p) => p.matches(new URL(url)));
      if (!provider)
        throw new DownloadInvalidError(
          // A magnet's `dn` is a stranger's text and this message reaches agents outside the envelope.
          new URL(url).protocol === "magnet:"
            ? "No download provider supports this magnet link (it needs a BitTorrent v1 hash)"
            : `No download provider supports ${url}`,
        );
      return { url, provider };
    });
    const destination = await this.folder(
      input.destination ?? this.config.current().defaultDownloadDir,
    );
    const items: DownloadItem[] = new Array(urls.length);
    // ponytail: the limit holds within one batch; parallel batches can still add up.
    const lookUp = async (provider: DownloadProvider) => {
      const mine = urls.flatMap((link, i) => (link.provider === provider ? [i] : []));
      const worker = async () => {
        for (let i = mine.shift(); i !== undefined; i = mine.shift()) {
          const { url } = urls[i] as (typeof urls)[number];
          items[i] = await this.proposeItem(String(i + 1), url, provider, destination, agent);
        }
      };
      const parallel = Math.min(PROBE_PARALLEL, provider.capabilities.anonymous.maxParallel);
      await Promise.all(Array.from({ length: parallel }, worker));
    };
    await Promise.all([...new Set(urls.map((link) => link.provider))].map(lookUp));
    const first = (items[0] as DownloadItem).name;
    const batch: DownloadBatch = {
      id: collisionResistantId("dl"),
      title: (input.title ?? (items.length === 1 ? first : `${first} +${items.length - 1}`)).slice(
        0,
        200,
      ),
      destination,
      createdAt: iso(Date.now()),
      startedAt: null,
      approvalId: null,
      expiresAt: null,
      ...(agent ? { requestedBy: agent } : {}),
      items,
    };
    // Nothing to start, nothing to approve: no record is left for a batch of dead links.
    if (opts.approve && items.some(isProposed))
      batch.approvalId = await opts.approve(structuredClone(batch));
    this.assertOwner();
    // A reload in between must not take the new file for a hand-made one.
    this.creating.add(batch.id);
    try {
      await this.store.write(batch);
      this.batches.set(batch.id, batch);
    } finally {
      this.creating.delete(batch.id);
    }
    this.events.changed(batch.id);
    return structuredClone(batch);
  }

  /** Throws when {@link start} would refuse the operator's choices. Changes nothing. */
  async checkStart(id: string, input: DownloadSelection): Promise<void> {
    return this.mutation(async () => {
      const batch = this.owned(id);
      this.pick(batch, input);
      await this.folder(input.destination ?? batch.destination);
    });
  }

  /**
   * Start an approved batch, once: the selected (default: all) proposed items go into the queue,
   * the others are cancelled. Reserved for `DownloadApprovalService`; it has no route and no tool.
   */
  async start(id: string, input: DownloadSelection): Promise<DownloadBatch> {
    return this.mutation(async () => {
      const batch = this.owned(id);
      this.pick(batch, input);
      const destination = await this.folder(input.destination ?? batch.destination);
      await prepareFolder(destination, this.options.home, await this.deniedRoots()).catch(
        rethrowInvalid,
      );
      // Another call may have changed the batch while the folder was checked.
      const items = this.pick(batch, input);
      const now = iso(Date.now());
      batch.destination = destination;
      batch.startedAt = now;
      batch.expiresAt = null;
      for (const item of batch.items) {
        if (items.includes(item)) {
          item.acceptedAt = now;
          this.enqueue(item);
          this.release(item);
        } else if (item.state === "proposed") {
          const error = { reason: "not-selected" as const, message: "not selected" };
          this.set(item, { state: "cancelled", error, finishedAt: now });
        }
      }
      return this.commit(batch);
    });
  }

  /**
   * Read an uploaded `.torrent` file. Stores nothing. Throws `DownloadInvalidError` for a file that
   * cannot be downloaded and `DownloadConflictError` when an unfinished item has the same torrent.
   */
  async readTorrent(
    bytes: Uint8Array,
    selectedFiles?: readonly number[],
  ): Promise<{
    magnet: string;
    name: string;
    torrentFile: Uint8Array;
    meta: TorrentMeta;
    layout: TorrentLayout;
    selection: TorrentSelection;
  }> {
    this.assertOwner();
    if (!this.torrents) throw new Error("no torrent engine");
    try {
      const { torrentFile, trackers, isPrivate } = readTorrentFile(bytes);
      // Private trackers count upload. This client never uploads, so they would ban the account.
      if (isPrivate)
        throw new DownloadInvalidError("Private torrents are not supported: ZIBBY never uploads");
      const meta = await this.torrents.parse(torrentFile);
      const layout = planLayout(meta);
      const selection = planSelection(meta, selectedFiles);
      const name = stableFileName(layout.name);
      const magnet = magnetOf(meta, trackers);
      const key = this.linkKey(magnet);
      if (this.openUrls().some((url) => this.linkKey(url) === key))
        throw new DownloadConflictError("This torrent is already in the download queue");
      return { magnet, name, torrentFile, meta, layout, selection };
    } catch (error) {
      if (error instanceof InvalidTorrentError || error instanceof DownloadError)
        throw new DownloadInvalidError(`Torrent not accepted: ${error.message}`);
      throw error;
    }
  }

  /** What an uploaded `.torrent` file holds, to choose from. Stores nothing; throws as {@link readTorrent}. */
  async inspectTorrent(bytes: Uint8Array): Promise<TorrentInspection> {
    const { meta, layout, selection, name } = await this.readTorrent(bytes);
    return {
      name,
      size: selection.size,
      files: selection.files.map((index) => ({
        index,
        // A single file is published by the name itself.
        path: layout.isFolder ? (layout.paths[index] as string).slice("content/".length) : name,
        length: meta.files[index]?.length ?? 0,
      })),
    };
  }

  /**
   * Put an uploaded file's metadata into the staging folder of the (one) item it became, before its
   * start: no attempt then needs the swarm for it.
   */
  async seedTorrent(
    id: string,
    name: string,
    torrentFile: Uint8Array,
    selection: TorrentSelection,
    /** Set when only some files are wanted. */
    selectedFiles?: number[],
  ): Promise<void> {
    return this.mutation(async () => {
      const batch = this.owned(id);
      const [item] = this.pick(batch, {});
      const cancelled = () => new DownloadConflictError("The download was cancelled");
      if (!item) throw cancelled();
      const partPath = await planStaging({
        folder: this.folderOf(batch, item),
        home: this.options.home,
        denied: await this.deniedRoots(),
        name,
      }).catch(rethrowInvalid);
      const isCancelled = () => item.state !== "proposed" || this.batches.get(id) !== batch;
      if (isCancelled()) throw cancelled();
      // Write-ahead: a crash from here on leaves a folder some item knows of.
      const { size, fileCount } = selection;
      this.set(item, { partPath, name, size, fileCount, selectedFiles });
      await this.commit(batch);
      try {
        await createStaging(partPath, torrentFile);
      } catch (error) {
        this.set(item, { partPath: null });
        await this.commit(batch);
        rethrowInvalid(error);
      }
      // Cancelled meanwhile: the cancel may have looked for the folder before it was there.
      if (isCancelled()) {
        await removePart(partPath, { folder: true });
        this.set(item, { partPath: null });
        await this.commit(batch);
        throw cancelled();
      }
    });
  }

  private pick(batch: DownloadBatch, { selectedItemIds }: DownloadSelection): DownloadItem[] {
    if (batch.startedAt !== null) throw new DownloadConflictError("The batch was already started");
    const items = selectedItemIds
      ? selectedItemIds.map((itemId) => this.itemOf(batch, itemId))
      : batch.items.filter((i) => i.state === "proposed");
    if (items.length === 0 || items.some((i) => i.state !== "proposed"))
      throw new DownloadConflictError("Only proposed items can be started");
    return items;
  }

  /**
   * The end of a started batch (every file done, failed or cancelled) is recorded in the activity log
   * exactly once: this claims it. Returns the batch the first time it is called for an end, and
   * `null` otherwise (not ended, already claimed, unknown). The claim is stored before the caller
   * writes the entry, so a restart cannot record it twice. When a retry or resume reopens a claimed
   * batch the claim is dropped, so its next end is recorded again.
   */
  async claimEnd(id: string): Promise<DownloadBatch | null> {
    const batch = this.running ? this.batches.get(id) : undefined;
    if (!batch) return null;
    const ended =
      batch.startedAt !== null &&
      batch.items.some((i) => i.acceptedAt !== null) &&
      batch.items.every((i) => FINISHED.has(i.state));
    if (!ended) {
      if (batch.endRecordedAt) {
        delete batch.endRecordedAt;
        this.save(batch);
      }
      return null;
    }
    if (batch.endRecordedAt) return null;
    batch.endRecordedAt = iso(Date.now());
    let written = false;
    try {
      written = await this.store.write(batch, this.isLive(batch));
    } finally {
      if (!written) delete batch.endRecordedAt;
    }
    if (!written) {
      // A hand edit came first: it is reloaded, and the end is claimed on the next change.
      this.scheduleReload();
      return null;
    }
    return structuredClone(batch);
  }

  /** Cancel everything unfinished; `error` says why when it was not the operator's own cancel. */
  async cancelBatch(id: string, error: DownloadItem["error"] = null): Promise<DownloadBatch> {
    return this.mutation(async () => {
      const batch = this.owned(id);
      const open = batch.items.filter((i) => !FINISHED.has(i.state));
      if (open.length === 0) throw new DownloadConflictError("Nothing left to cancel");
      await Promise.all(open.map((item) => this.halt(item, "cancelled", error)));
      return this.commit(batch);
    });
  }

  async pauseItem(id: string, itemId: string): Promise<DownloadItem> {
    return this.changeItem(id, itemId, PAUSABLE, (item) => this.halt(item, "paused"));
  }

  async resumeItem(id: string, itemId: string): Promise<DownloadItem> {
    const held = (item: DownloadItem) =>
      item.state === "paused" ||
      (item.state === "waiting" && item.wait?.reason === "downloads-stopped");
    return this.changeItem(id, itemId, held, (item) => {
      this.enqueue(item);
      this.release(item);
    });
  }

  async cancelItem(id: string, itemId: string): Promise<DownloadItem> {
    const open = (item: DownloadItem) => !FINISHED.has(item.state);
    return this.changeItem(id, itemId, open, (item) => this.halt(item, "cancelled"));
  }

  /** Only for items that were started before: a retry must not be a way around the start. */
  async retryItem(id: string, itemId: string): Promise<DownloadItem> {
    const allowed = (item: DownloadItem) => item.acceptedAt !== null && RETRYABLE.has(item.state);
    return this.changeItem(id, itemId, allowed, (item) => {
      this.engineCrashes.delete(item);
      this.zeroRestarts.delete(item);
      this.enqueue(item);
      this.release(item);
    });
  }

  /**
   * Move an item to the end of the queue: a running attempt goes back to `queued` (a resumable
   * partial file is kept), and its `position` becomes now. A paused item stays paused.
   */
  async skipItem(id: string, itemId: string): Promise<DownloadItem> {
    const skippable = (item: DownloadItem) =>
      item.acceptedAt !== null && (PAUSABLE.has(item.state) || item.state === "paused");
    return this.changeItem(id, itemId, skippable, async (item) => {
      // First, so the pump after the aborted attempt already sees it at the end.
      this.set(item, { position: Date.now() });
      const attempt = this.active.get(item);
      if (attempt) {
        this.set(item, { state: "queued", wait: null, error: null, retries: 0, bytesPerSec: null });
        attempt.abort.abort("skipped");
        await attempt.settled;
      } else if (item.state !== "paused") this.enqueue(item);
    });
  }

  /** Cancel every unfinished item of every batch (they stay as history); returns how many. */
  async clearQueue(): Promise<number> {
    return this.mutation(async () => {
      this.assertOwner();
      let count = 0;
      for (const batch of [...this.batches.values()]) {
        const open = batch.items.filter((i) => !FINISHED.has(i.state)).length;
        if (open === 0) continue;
        await this.cancelBatch(batch.id);
        count += open;
      }
      return count;
    });
  }

  /** Delete the file of every batch with nothing unfinished; returns how many. */
  async clearHistory(): Promise<number> {
    return this.mutation(async () => {
      this.assertOwner();
      // An attempt still settling would lose the batch's end record.
      const finished = [...this.batches.values()].filter((b) =>
        b.items.every((i) => FINISHED.has(i.state) && !this.active.has(i)),
      );
      for (const batch of finished) {
        for (const item of batch.items) await this.deleteKept(item);
        this.batches.delete(batch.id);
        await this.store.remove(batch.id);
        this.events.changed(batch.id);
      }
      return finished.length;
    });
  }

  /**
   * Change an item's folder. A finished file and a partial one are copied there (the originals
   * stay) and the item then points at the copy; a running item goes back to the queue meanwhile.
   */
  async setItemDestination(id: string, itemId: string, folder: string): Promise<DownloadItem> {
    return this.mutation(async () => {
      const batch = this.owned(id);
      const item = this.itemOf(batch, itemId);
      this.assertNotMoving(item);
      if (item.acceptedAt === null)
        throw new DownloadConflictError("A proposal's folder is chosen when you approve it");
      const resolved = await this.folder(folder);
      if (this.folderOf(batch, item) === resolved) return structuredClone(item);
      this.assertMovable(item);
      await prepareFolder(resolved, this.options.home, await this.deniedRoots()).catch(
        rethrowInvalid,
      );
      this.assertNotMoving(item);
      this.moving.add(item);
      try {
        await this.moveItem(batch, item, resolved);
      } finally {
        this.moving.delete(item);
        // Also after a failed copy: a running item went back to the queue and starts again.
        this.save(batch);
        this.pump();
      }
      await this.commit(batch);
      return structuredClone(item);
    });
  }

  private async moveItem(batch: DownloadBatch, item: DownloadItem, folder: string) {
    const attempt = this.active.get(item);
    if (attempt) {
      if (item.state === "resolving" || item.state === "downloading")
        this.set(item, { state: "queued", wait: null, bytesPerSec: null });
      attempt.abort.abort("moved");
      await attempt.settled;
      // The attempt may have created a staging folder or finished before it stopped.
      this.assertMovable(item);
    }
    const isTorrent = item.providerId === "torrent";
    const done = item.state === "done" && item.path !== null;
    const source = done ? item.path : item.partPath;
    const present = source !== null && (await lstat(source).catch(() => null)) !== null;
    if (done && !present) throw new DownloadConflictError("The downloaded file is no longer there");
    const copy = present
      ? await this.copyInto(item, source as string, folder, done && isTorrent)
      : null;
    // Cancelled or cleared while the copy ran: nobody would own the copy.
    if (this.batches.get(batch.id) !== batch || (!done && item.state === "cancelled")) {
      if (copy) await rm(copy, { recursive: true, force: true });
      throw new DownloadConflictError("The download was cancelled");
    }
    if (done && copy)
      await (isTorrent ? quarantineTree : quarantineFile)(copy).catch((error: unknown) =>
        this.logger.warn(`Could not mark a copy as downloaded: ${String(error)}`),
      );
    this.set(item, {
      destination: folder,
      ...(done ? { path: copy } : { partPath: copy }),
      // A part that is gone starts again from zero.
      ...(!done && !copy ? { receivedBytes: 0 } : {}),
    });
  }

  /** Copy `source` under the first free name in `folder`; never overwrites. */
  private async copyInto(
    item: DownloadItem,
    source: string,
    folder: string,
    recursive: boolean,
  ): Promise<string> {
    await assertSpace(
      {
        folder,
        freeBytes: this.options.freeBytes,
        reservedBytes: this.outstandingBytes(item),
      },
      item.state === "done" ? (item.size ?? item.receivedBytes) : item.receivedBytes,
    ).catch((error: unknown) => {
      if (error instanceof DownloadError) throw new DownloadConflictError(error.message);
      throw error;
    });
    const denied = await this.deniedRoots();
    for (let n = 0; n < MAX_NAME_TRIES; n++) {
      const target = path.join(folder, numberedName(path.basename(source), n));
      await assertWritableFile(target, this.options.home, denied).catch(rethrowInvalid);
      if ((await lstat(target).catch(() => null)) !== null) continue;
      try {
        await cp(source, target, { recursive, errorOnExist: true, force: false });
        return target;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code ?? "error";
        if (code === "EEXIST" || code === "ERR_FS_CP_EEXIST") continue;
        // Half a copy is ours to remove; the source is never touched.
        await rm(target, { recursive: true, force: true }).catch(() => undefined);
        throw new DownloadConflictError(`The file could not be copied (${code})`);
      }
    }
    throw new DownloadConflictError("No free file name found");
  }

  /** A started torrent's staging folder belongs to the engine until it is done. */
  private assertMovable(item: DownloadItem): void {
    if (item.providerId === "torrent" && item.partPath !== null && item.state !== "done")
      throw new DownloadConflictError(
        "A started torrent cannot change its folder until it is done",
      );
  }

  private assertNotMoving(item: DownloadItem): void {
    if (this.moving.has(item))
      throw new DownloadConflictError("The file is being copied to another folder");
  }

  private async changeItem(
    id: string,
    itemId: string,
    allowed: ReadonlySet<DownloadItemState> | ((item: DownloadItem) => boolean),
    change: (item: DownloadItem) => Promise<void> | void,
  ): Promise<DownloadItem> {
    return this.mutation(async () => {
      const batch = this.owned(id);
      const item = this.itemOf(batch, itemId);
      this.assertNotMoving(item);
      if (!(typeof allowed === "function" ? allowed(item) : allowed.has(item.state)))
        throw new DownloadConflictError(`Not possible while the item is "${item.state}"`);
      await change(item);
      await this.commit(batch);
      return structuredClone(item);
    });
  }

  // --- item state ---

  private set(item: DownloadItem, patch: Partial<DownloadItem>): void {
    Object.assign(item, patch, { updatedAt: iso(Date.now()) });
    if (item.state !== "downloading") delete item.peers;
  }

  private enqueue(item: DownloadItem): void {
    if (item.acceptedAt === null) throw new DownloadConflictError("The item was never approved");
    this.waitingSince.delete(item);
    this.set(item, { state: "queued", wait: null, error: null, retries: 0, finishedAt: null });
  }

  /** The operator asked for this very item: the global stop no longer holds it. */
  private release(item: DownloadItem): void {
    if (this.stopped) this.released.add(item);
  }

  /** Move an item out of the queue and stop its attempt; returns once its files are settled. */
  private async halt(
    item: DownloadItem,
    state: "paused" | "cancelled",
    error: DownloadItem["error"] = null,
  ): Promise<void> {
    const attempt = this.active.get(item);
    this.set(item, {
      state,
      wait: null,
      error,
      bytesPerSec: null,
      finishedAt: state === "cancelled" ? iso(Date.now()) : null,
    });
    attempt?.abort.abort("operator");
    await attempt?.settled;
    // An attempt that finished in the same moment stays `done`.
    if (!attempt && item.state === state) await this.dropPart(item);
  }

  /** Delete the partial file unless a later attempt can continue it. */
  private async dropPart(item: DownloadItem): Promise<void> {
    const resumable =
      this.provider(item.providerId)?.capabilities.anonymous.resumable ||
      this.accounts?.canResume(item.providerId);
    const keep = resumable && item.state !== "cancelled" && item.state !== "failed";
    if (keep && item.partPath !== null) return;
    await this.deletePart(item);
  }

  /**
   * Delete what a failed item kept ({@link engineCrashed}) when its batch goes. Only for an
   * accepted one: in a batch file that was refused, `partPath` is a stranger's claim.
   */
  private async deleteKept(item: DownloadItem): Promise<void> {
    if (item.acceptedAt !== null && item.partPath !== null) await this.deletePart(item);
  }

  private async deletePart(item: DownloadItem): Promise<void> {
    const { partPath } = item;
    this.set(item, { receivedBytes: 0, partPath: null });
    if (partPath !== null)
      await removePart(partPath, { folder: item.providerId === "torrent" }).catch(
        (error: unknown) =>
          this.logger.warn(`Could not remove a partial download: ${String(error)}`),
      );
  }

  /**
   * Check a batch read from disk as if it came from a stranger (a run agent may have written the
   * file): acceptance needs an approved `download-batch` approval of this very batch, and every
   * item must still be one the proposal could have produced. What fails is parked as `failed`
   * and never accepted. Returns whether anything changed.
   */
  private async revalidate(batch: DownloadBatch): Promise<boolean> {
    const now = iso(Date.now());
    let changed = false;
    const reject = (item: DownloadItem, reason: DownloadReason, message: string) => {
      const keep = FINISHED.has(item.state) && item.state !== "done";
      this.set(item, {
        state: keep ? item.state : "failed",
        acceptedAt: null,
        wait: null,
        bytesPerSec: null,
        error: { reason, message },
        finishedAt: item.finishedAt ?? now,
      });
      changed = true;
    };
    const refuseAll = (reason: DownloadReason, message: string) => {
      for (const item of batch.items)
        if (item.acceptedAt !== null || !FINISHED.has(item.state)) reject(item, reason, message);
    };

    const denied = await this.deniedRoots();
    const destination = await resolveFolder(batch.destination, this.options.home, denied).catch(
      () => null,
    );
    if (destination !== batch.destination) {
      this.logger.warn(`Download batch ${batch.id}: the stored folder is not allowed`);
      refuseAll("destination-denied", "the stored folder is not an allowed one");
      return changed;
    }
    if (batch.items.some((i) => i.acceptedAt !== null) && !(await this.approvedBatch(batch))) {
      this.logger.warn(`Download batch ${batch.id} claims a start no approval backs, parked`);
      refuseAll("start-failed", "no approved approval of this batch was found");
      return changed;
    }
    for (const item of batch.items) {
      if (item.destination !== undefined) {
        const own = await resolveFolder(item.destination, this.options.home, denied).catch(
          () => null,
        );
        if (own !== item.destination) {
          this.logger.warn(
            `Download batch ${batch.id}, item ${item.id}: its folder is not allowed`,
          );
          reject(item, "destination-denied", "the item's folder is not an allowed one");
          continue;
        }
      }
      const problem = this.itemProblem(batch, item);
      if (problem === null) continue;
      this.logger.warn(`Download batch ${batch.id}, item ${item.id}: ${problem}`);
      reject(item, "start-failed", problem);
    }
    return changed;
  }

  /** Where an item's files live: its own folder, else the batch's. */
  private folderOf(batch: DownloadBatch, item: DownloadItem): string {
    return item.destination ?? batch.destination;
  }

  /** Why a stored item cannot be one this service wrote, or `null`. */
  private itemProblem(batch: DownloadBatch, item: DownloadItem): string | null {
    if (item.name !== sanitizeFileName(item.name)) return "the stored file name is not a safe one";
    const provider = this.provider(item.providerId);
    if (provider) {
      let matches = false;
      try {
        matches = provider.matches(new URL(item.url));
      } catch {
        // not a URL
      }
      if (!matches) return "the stored link does not belong to its provider";
    }
    const { partPath, path: finished } = item;
    const folder = this.folderOf(batch, item);
    if (partPath !== null && (path.dirname(partPath) !== folder || !partPath.endsWith(".part")))
      return "the partial file lies outside the folder";
    if (finished !== null && path.dirname(finished) !== folder)
      return "the finished file lies outside the folder";
    return null;
  }

  /** Whether the batch's own approval exists, is of this batch and was approved. */
  private async approvedBatch(batch: DownloadBatch): Promise<boolean> {
    if (batch.approvalId === null) return false;
    const approval = await this.approvals.get(batch.approvalId).catch(() => null);
    return (
      approval !== null &&
      approval.id === batch.approvalId &&
      approval.kind === "download-batch" &&
      approval.runId === batch.id &&
      approval.status === "approved" &&
      approval.decidedAt !== undefined
    );
  }

  /**
   * Bring an item read from disk back to a state that is true after a restart. With `bootBatch`
   * (the boot), a partial file that cannot be continued is a restart that lost its bytes: logged.
   */
  private async recover(item: DownloadItem, bootBatch?: DownloadBatch): Promise<boolean> {
    if (item.acceptedAt === null) {
      if (FINISHED.has(item.state) || item.state === "proposed") return false;
      this.set(item, { state: "proposed", wait: null });
      return true;
    }
    const interrupted = item.state === "resolving" || item.state === "downloading";
    if (interrupted) this.set(item, { state: "queued", bytesPerSec: null });
    if (item.state === "queued" && (interrupted || item.partPath !== null)) {
      const bytesBefore =
        bootBatch && item.partPath !== null
          ? await lstat(item.partPath).then(
              (stat) => stat.size,
              () => 0,
            )
          : 0;
      await this.dropPart(item);
      if (bootBatch && item.partPath === null && bytesBefore > 0)
        await this.recordRestart(bootBatch, item, {
          reason: "process-restart",
          resumeAttempted: false,
          bytesBefore,
        });
      return true;
    }
    return false;
  }

  private async proposeItem(
    id: string,
    url: string,
    provider: DownloadProvider,
    destination: string,
    agent: string | undefined,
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
    // A lookup would send a request to an address the agent chose, a way to send data out: it waits
    // for the approval (every attempt looks the file up first).
    if (agent !== undefined && provider.anyHost)
      return { ...item, name: stableFileName(urlFileName(url)) };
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
  ): Promise<Extract<ProbeResult, { kind: "file" }>> {
    const found = await provider.probe(item.url, signal);
    if (found.kind === "failed")
      throw new DownloadError(
        found.reason,
        found.message,
        found.retryable,
        false,
        found.maxRetries,
      );
    if (item.size !== null && found.size !== null && found.size !== item.size)
      throw new DownloadError("file-changed", "the file changed since it was proposed", false);
    if (item.size === null)
      this.set(item, {
        name: stableFileName(found.name),
        size: found.size,
        ...(found.size === null && found.approxSize ? { approxSize: found.approxSize } : {}),
      });
    await assertWritableFile(
      path.join(destination, item.name),
      this.options.home,
      await this.deniedRoots(),
    );
    return found;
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
        const hold = this.held(item);
        if (item.state === "waiting" && this.stillWaiting(item, now, hold)) continue;
        if (item.state === "waiting" && !hold) {
          this.set(item, { state: "queued", wait: null });
          changed = true;
        }
        if (hold) {
          if ((item.state !== "queued" && item.state !== "waiting") || item.acceptedAt === null)
            continue;
          // The attempt of a just resumed item may still be settling.
          this.waitUntil(item, null, hold);
          changed = true;
          continue;
        }
        if (
          item.state === "queued" &&
          item.acceptedAt !== null &&
          !this.active.has(item) &&
          !this.moving.has(item)
        )
          queued.push({ batch, item });
      }
      if (changed) this.announce(batch);
    }
    queued.sort((a, b) => queueOrder(a.item) - queueOrder(b.item));
    for (const { batch, item } of queued) {
      if (this.active.size >= this.config.current().maxConcurrentDownloads) break;
      const provider = this.provider(item.providerId);
      if (!provider) {
        this.fail(batch, item, new DownloadError("provider-error", "the provider is gone", false));
        this.announce(batch);
      } else if (this.hasSlot(provider, now)) this.run(batch, item, provider);
    }
    this.schedule(now);
  }

  /** Why the item may not start now: the operator's global stop or ZIBBY's pause; `null` = nothing holds. */
  private held(item: DownloadItem): "downloads-stopped" | "zibby-paused" | null {
    if (this.stopped && !this.released.has(item)) return "downloads-stopped";
    return this.autonomy?.isPaused() ? "zibby-paused" : null;
  }

  private stillWaiting({ wait }: DownloadItem, now: number, hold: DownloadReason | null): boolean {
    // A stop holds timed waits (retry, slots, provider wait) at once; play runs their next attempt.
    if (hold === "downloads-stopped") return wait?.reason === hold;
    // A held item stays held, relabelled when the other hold takes over.
    if (wait?.reason === "zibby-paused" || wait?.reason === "downloads-stopped")
      return wait.reason === hold;
    return wait?.until != null && Date.parse(wait.until) > now;
  }

  private schedule(now: number): void {
    clearTimeout(this.timer);
    const times = [
      ...[...this.batches.values()].flatMap((b) =>
        b.items.flatMap((i) =>
          i.state === "waiting" && i.wait?.until ? [Date.parse(i.wait.until)] : [],
        ),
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
    const { anonymous, account } = provider.capabilities;
    const mode = (this.accounts?.isUsed(provider.id) && account) || anonymous;
    return inUse.length + this.coolingSlots(provider, now).length < mode.maxParallel;
  }

  private run(batch: DownloadBatch, item: DownloadItem, provider: DownloadProvider): void {
    const attempt: Attempt = {
      batch,
      item,
      abort: new AbortController(),
      settled: Promise.resolve(),
      transferring: false,
    };
    const abortSignal = attempt.abort.signal;
    this.active.set(item, attempt);
    const waiting = this.waitingSince.get(item);
    if (waiting) {
      waiting.since += Math.max(0, Date.now() - waiting.idleFrom);
      waiting.idleFrom = Infinity;
    }
    this.set(item, { state: "resolving", bytesPerSec: null });
    this.announce(batch);
    // Outside any mutation's async context: the attempt outlives the change that started it.
    attempt.settled = this.mutationContext.exit(() =>
      this.attempt(attempt, provider)
        .catch(async (error: unknown) => {
          const before = item.receivedBytes;
          let why = { reason: String(abortSignal.reason), message: "the transfer was interrupted" };
          let resumeAttempted = false;
          // Aborted: pause, cancel or shutdown already decided the state.
          if (!abortSignal.aborted) {
            // Not a failure: the same item simply starts over, without its partial file.
            if (error instanceof ResumeRejectedError) {
              this.set(item, { state: "queued" });
              why = { reason: "resume-rejected", message: error.message };
              resumeAttempted = true;
            } else {
              const failure =
                error instanceof TorrentEngineCrashedError
                  ? this.engineCrashed(item)
                  : toNetworkError(error);
              this.fail(batch, item, failure, attempt.resumable === false && before > 0);
              if (failure.keepPart) return;
              why = { reason: failure.reason, message: failure.message };
            }
          }
          await this.dropPart(item);
          // Bytes really lost and the item runs again (never a pause, cancel or final failure).
          if (
            before > 0 &&
            item.partPath === null &&
            (item.state === "queued" || item.state === "waiting")
          )
            await this.recordRestart(batch, item, { ...why, resumeAttempted, bytesBefore: before });
        })
        .catch((error: unknown) => this.logger.error(`Download attempt failed: ${String(error)}`))
        .then(() => attempt.logging)
        .catch((error: unknown) =>
          this.logger.error(`Download restart log failed: ${String(error)}`),
        )
        .finally(() => {
          this.active.delete(item);
          if (item.state !== "waiting") this.waitingSince.delete(item);
          if (attempt.transferring) this.coolDown(provider);
          this.announce(batch);
          this.pump();
        }),
    );
  }

  private async attempt(attempt: Attempt, provider: DownloadProvider): Promise<void> {
    const { batch, item, abort } = attempt;
    const { signal } = abort;
    const { approxSize: approx, unavailable } = await this.probe(
      item,
      provider,
      this.folderOf(batch, item),
      signal,
    );
    signal.throwIfAborted();
    if (unavailable) {
      // It grows, or a site that stays limited would be asked every few minutes all day.
      const misses = this.waitingSince.get(item)?.misses ?? 0;
      const factor = Math.min(2 ** misses, MAX_FREE_LIMIT_WAIT_FACTOR);
      return this.waitForLink(item, provider, {
        until: new Date(Date.now() + factor * this.options.freeLimitRetryMs),
        reason: unavailable,
      });
    }
    const account = (await this.accounts?.acquire(provider.id, signal)) ?? undefined;
    signal.throwIfAborted();
    const link = await provider.resolve(item.url, account, signal);
    signal.throwIfAborted();
    if (link.kind === "failed") {
      // An unexpected answer to a request that carried the login: the next try logs in again.
      if (account && link.retryable && link.reason === "provider-error")
        await this.accounts?.invalidate(provider.id, account);
      throw new DownloadError(link.reason, link.message, link.retryable, false, link.maxRetries);
    }
    if (link.kind === "needs-operator") {
      const { reason, message } = link;
      this.set(item, { state: "needs-operator", error: { reason, message } });
      return this.recordProblem(batch, item);
    }
    if (link.kind === "wait") return this.waitForLink(item, provider, link);
    if (link.kind === "torrent") return this.attemptTorrent(attempt, provider, link);
    this.waitingSince.delete(item);
    this.holds.delete(provider.id);
    // Paused or stopped while the link was looked up: the next attempt gets a fresh one.
    const hold = this.held(item);
    if (hold) return this.waitUntil(item, null, hold);
    attempt.transferring = true;
    attempt.resumable = link.resumable;
    attempt.host = hostOf(link.url);
    this.set(item, { state: "downloading", error: null });
    this.announce(batch);
    const result = await transfer({
      http: this.http,
      url: link.url,
      headers: link.headers,
      hosts:
        (account && provider.capabilities.account?.transferHosts) ??
        provider.capabilities.transferHosts,
      resumable: link.resumable,
      size: item.size,
      folder: this.folderOf(batch, item),
      home: this.options.home,
      denied: await this.deniedRoots(),
      name: item.name,
      partPath: item.partPath,
      // Direct links only: a hoster may serve one file from mirrors with different tags.
      etag: provider.anyHost ? item.etag : undefined,
      freeBytes: this.options.freeBytes,
      reservedBytes: this.outstandingBytes(item),
      signal,
      onPart: (partPath, etag) => {
        this.set(item, { partPath, etag: provider.anyHost ? etag : undefined });
        this.save(batch);
      },
      onBytes: this.meter(attempt),
      onSize: (size) => {
        if (approx && (size < approx / 2 || size > approx * 2))
          throw new DownloadError(
            "provider-changed",
            "the server sends a file of a very different size than its page shows",
            false,
          );
        this.set(item, { size });
      },
      onRestart: (reason, resumeAttempted) => {
        attempt.logging = this.recordRestart(batch, item, {
          reason,
          resumeAttempted,
          message:
            reason === "range-ignored"
              ? "the server ignored the range request"
              : "resume was not possible, no range was sent",
        });
      },
      onResume: (worked) => {
        if (account)
          this.accounts
            ?.recordResume(provider.id, worked)
            .catch((error: unknown) =>
              this.logger.warn(`Could not store the resume result: ${String(error)}`),
            );
      },
    });
    this.finish(item, result);
  }

  /** The torrent half of {@link attempt}: metadata (stored or from the swarm), then the transfer. */
  private async attemptTorrent(
    attempt: Attempt,
    provider: DownloadProvider,
    { engine, source }: Extract<ResolveResult, { kind: "torrent" }>,
  ): Promise<void> {
    const { batch, item, abort } = attempt;
    const { signal } = abort;
    // `waitingSince` stays: only new data ends the wait for peers, not mere metadata.
    // It grows, or a few dead magnets would keep every slot from newer items.
    const waitForPeers = () => {
      const misses = this.waitingSince.get(item)?.misses ?? 0;
      const factor = Math.min(2 ** misses, MAX_PEER_WAIT_FACTOR);
      this.waitForLink(item, provider, {
        until: new Date(Date.now() + factor * this.options.torrentRetryMs),
        reason: "no-peers",
      });
    };
    const lostData = (message: string) => {
      attempt.logging = this.recordRestart(batch, item, {
        reason: "resume-unavailable",
        resumeAttempted: false,
        message,
      });
    };
    let meta = await savedMeta(engine, source, item.partPath);
    signal.throwIfAborted();
    if (!meta) {
      const timeout = AbortSignal.timeout(this.options.torrentMetadataMs);
      const found = await engine
        .metadata(source, AbortSignal.any([signal, timeout]))
        .catch((error: unknown): TorrentMeta | null => {
          if (error instanceof InvalidTorrentError)
            throw new DownloadError("invalid-torrent", error.message, false);
          if (timeout.aborted) return null;
          throw error;
        });
      signal.throwIfAborted();
      if (!found) return waitForPeers();
      meta = found;
    }
    const hold = this.held(item);
    if (hold) return this.waitUntil(item, null, hold);
    const layout = planLayout(meta);
    let selection: TorrentSelection;
    try {
      selection = planSelection(meta, item.selectedFiles);
    } catch (error) {
      if (!(error instanceof InvalidTorrentError)) throw error;
      throw new DownloadError("invalid-torrent", error.message, false);
    }
    if (item.size === null)
      this.set(item, {
        name: stableFileName(layout.name),
        size: selection.size,
        fileCount: selection.fileCount,
      });
    else if (item.size !== selection.size) {
      // An item stored before the selection counted its padding in.
      if (item.selectedFiles || item.size !== layout.size)
        throw new DownloadError("file-changed", "the size is not the torrent's", false);
      this.set(item, { size: selection.size });
    }
    attempt.transferring = true;
    attempt.host = "torrent";
    this.set(item, { state: "downloading", error: null });
    this.announce(batch);
    let onBytes: ((received: number) => void) | null = null;
    try {
      const result = await transferTorrent({
        engine,
        source,
        meta,
        layout,
        files: selection.files,
        folder: this.folderOf(batch, item),
        home: this.options.home,
        denied: await this.deniedRoots(),
        partPath: item.partPath,
        freeBytes: this.options.freeBytes,
        reservedBytes: this.outstandingBytes(item),
        stallMs: this.options.torrentStallMs,
        signal,
        onPart: (partPath) => {
          // A new staging folder (often at the same path) while the item had one: that one is gone.
          // Aborted: the path is still stored (a cancel removes the folder), the next run logs it.
          if (partPath !== null && item.partPath !== null && !signal.aborted)
            lostData("the staging folder is gone");
          this.set(item, { partPath });
          this.save(batch);
        },
        onProgress: ({ verified, peers, isNew }) => {
          if (signal.aborted) return;
          item.peers = peers;
          if (isNew) {
            this.waitingSince.delete(item);
            this.engineCrashes.delete(item);
          }
          if (onBytes) return onBytes(verified);
          // The first report counts what is on disk: the speed is measured from there.
          if (verified === 0 && item.receivedBytes > 0) lostData("no saved data passed the check");
          item.receivedBytes = verified;
          onBytes = this.meter(attempt);
        },
      });
      this.finish(item, result);
    } catch (error) {
      // Aborted: someone else already set the item's next state.
      if (signal.aborted || !(error instanceof TorrentStalledError)) throw error;
      waitForPeers();
    }
  }

  /**
   * A peer can crash the engine at will, so this is not retried like a bad connection: the swarm
   * may do it every time. The data stays, whether the item is tried again or failed.
   */
  private engineCrashed(item: DownloadItem): DownloadError {
    const crashes = (this.engineCrashes.get(item) ?? 0) + 1;
    this.engineCrashes.set(item, crashes);
    return crashes < MAX_ENGINE_CRASHES
      ? new DownloadError("network", "the torrent engine crashed", true, true)
      : new DownloadError(
          "invalid-torrent",
          `the torrent engine crashed ${crashes} times in a row`,
          false,
          true,
        );
  }

  private finish(item: DownloadItem, result: { path: string; size: number }): void {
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

  /** The link is not available yet: ask again later, up to {@link DownloadsOptions.maxWaitMs} in total. */
  private waitForLink(
    item: DownloadItem,
    provider: DownloadProvider,
    link: { until: Date | null; reason: DownloadReason },
  ): void {
    const until =
      link.until?.getTime() ??
      (link.reason === "slots" ? this.holdSlots(provider, item) : Date.now() + UNSPECIFIED_WAIT_MS);
    const { since, misses } = this.waitingSince.get(item) ?? { since: Date.now(), misses: 0 };
    this.waitingSince.set(item, { since, misses: misses + 1, idleFrom: Infinity });
    if (until - since > this.options.maxWaitMs)
      throw new DownloadError(
        // "will retry" would be a lie once it has given up.
        link.reason === "free-limit" ? "temporarily-unavailable" : link.reason,
        `still not available after waiting ${Math.round(this.options.maxWaitMs / 3_600_000)} h`,
        false,
      );
    this.waitUntil(item, until, link.reason);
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
          item.wait.until !== null &&
          Date.parse(item.wait.until) > free
        ) {
          this.waitUntil(item, free, "slots");
          this.announce(batch);
        }
  }

  private waitUntil(item: DownloadItem, until: number | null, reason: DownloadReason): void {
    const waiting = this.waitingSince.get(item);
    // Idle once a timed wait ends; a hold (no end) is idle at once, or already was.
    if (waiting) waiting.idleFrom = until ?? Math.min(waiting.idleFrom, Date.now());
    this.set(item, {
      state: "waiting",
      wait: { until: until === null ? null : iso(until), reason },
      bytesPerSec: null,
    });
  }

  private fail(
    batch: DownloadBatch,
    item: DownloadItem,
    { reason, message, retryable, maxRetries = Infinity }: DownloadError,
    /** A transfer that cannot resume lost its bytes: the next attempt downloads them again. */
    lostBytes = false,
  ): void {
    if (reason === "captcha") {
      this.set(item, { state: "needs-operator", wait: null, error: { reason, message } });
      return this.recordProblem(batch, item);
    }
    const losses = (this.zeroRestarts.get(item) ?? 0) + (lostBytes ? 1 : 0);
    this.zeroRestarts.set(item, losses);
    const spent = losses > MAX_ZERO_RESTARTS || item.retries >= maxRetries;
    const backoff = spent ? undefined : this.options.retryBackoffMs[item.retries];
    const why =
      lostBytes && retryable && backoff === undefined
        ? `${message}; the site cannot resume a broken download`
        : message;
    this.set(item, { error: { reason, message: why }, bytesPerSec: null });
    if (retryable && backoff !== undefined) {
      item.retries += 1;
      this.waitUntil(item, Date.now() + backoff, reason);
    } else {
      this.set(item, { state: "failed", wait: null, finishedAt: iso(Date.now()) });
      this.recordProblem(batch, item);
    }
  }

  /**
   * One activity entry for a file that failed for good or needs the operator, so the row's error label
   * can link to it (`refs.runRef` = batch, `refs.itemId` = item). Never for a retry that still waits,
   * and not at boot. `DownloadApprovalService.add` calls it for the files that failed their lookup.
   * A restart from zero is a separate entry ({@link recordRestart}, `action: "downloads.restart"`).
   */
  recordProblem(batch: Pick<DownloadBatch, "id">, item: DownloadItem): void {
    const message = (item.error?.message ?? "no reason given").slice(0, 200);
    const reason = item.error?.reason ?? "unknown";
    const needsOperator = item.state === "needs-operator";
    void this.activity
      ?.record({
        kind: "download-batch",
        summary: `${needsOperator ? "download needs the operator" : "download failed"}: ${item.name}: ${message}`,
        summaryKey: needsOperator ? "downloads.itemNeedsOperator" : "downloads.itemFailed",
        summaryParams: { name: item.name.slice(0, 200), message, reason },
        refs: {
          runRef: batch.id,
          itemId: item.id,
          action: "downloads.item",
          status: item.state,
        },
      })
      .catch((error: unknown) =>
        this.logger.warn(`Could not record a download problem: ${String(error)}`),
      );
  }

  /**
   * An involuntary restart from zero lost `bytesBefore` bytes: zero the item, log it (activity entry
   * plus warn line) and keep it on the item (`restarts`) so the row can link to the entry. Callers
   * only call it when the item runs again; a pause, a cancel or a final failure is not a restart.
   */
  private async recordRestart(
    batch: DownloadBatch,
    item: DownloadItem,
    opts: { reason: string; resumeAttempted: boolean; message?: string; bytesBefore?: number },
  ): Promise<void> {
    const bytesBefore = opts.bytesBefore ?? item.receivedBytes;
    if (bytesBefore === 0) return;
    // First and synchronously: the restarted stream reports its bytes before the entry is written.
    this.set(item, { receivedBytes: 0 });
    const { reason, resumeAttempted } = opts;
    const message = (opts.message ?? "no details").slice(0, 200);
    const host = (this.active.get(item)?.host ?? hostOf(item.url)) || "unknown";
    const name = item.name.slice(0, 200);
    this.logger.warn(
      `download restart batch=${batch.id} item=${item.id} host=${host} bytesBefore=${bytesBefore} reason=${reason} resumeAttempted=${resumeAttempted} message=${message}`,
    );
    const logRef =
      (await this.activity
        ?.record({
          kind: "download-batch",
          summary: `download restarted from zero: ${name}: ${reason} (${message}), ${bytesBefore} bytes lost, host ${host}, resume ${resumeAttempted ? "attempted" : "not attempted"}`,
          summaryKey: "downloads.itemRestarted",
          summaryParams: {
            name,
            reason,
            message,
            host,
            bytesBefore,
            lost: formatSize(bytesBefore),
            resumeAttempted: resumeAttempted ? "yes" : "no",
          },
          refs: {
            runRef: batch.id,
            itemId: item.id,
            action: "downloads.restart",
            status: reason,
          },
        })
        .catch((error: unknown) => {
          this.logger.warn(`Could not record a download restart: ${String(error)}`);
          return null;
        })) ?? "unlogged";
    // ponytail: the last 50 restarts are kept (the schema cap); older ones stay in the activity log only.
    this.set(item, {
      restarts: [
        ...(item.restarts ?? []),
        { at: iso(Date.now()), reason, bytesBefore, logRef },
      ].slice(-50),
    });
    this.save(batch);
  }

  // --- helpers ---

  private provider(id: string): DownloadProvider | undefined {
    return this.providers.find((p) => p.id === id);
  }

  /**
   * The approval `detail` line(s) of one item. The name of a provider that takes any site says nothing,
   * so its host goes on a line of its own, above: a file name is remote text and could spell a host.
   * The same for the trackers of a magnet: the operator approves whom ZIBBY contacts.
   */
  approvalLines(item: DownloadItem): string[] {
    const provider = this.provider(item.providerId);
    const line =
      `${item.name} · ${formatSize(item.size)} · ${provider?.name ?? item.providerId}` +
      unverifiedNote(item);
    if (provider?.anyHost) return [`From ${hostOf(item.url)}:`, line];
    const { hosts, ignored } = trackerHosts(parseMagnet(item.url)?.trackers ?? []);
    const rest = ignored > 0 ? ` … (${ignored} more ignored, never contacted)` : "";
    return hosts.length > 0 ? [`Trackers: ${hosts.join(", ")}${rest}`, line] : [line];
  }

  /** Throws `DownloadConflictError` on a secondary instance: what the link collector checks before it changes. */
  assertPrimary(): void {
    this.assertOwner();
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

  /** Throws `DownloadInvalidError` unless downloads may go to `folder` (the rules of every destination). */
  async checkFolder(folder: string): Promise<void> {
    await this.folder(folder);
  }

  private async folder(folder: string): Promise<string> {
    return resolveFolder(folder, this.options.home, await this.deniedRoots()).catch(rethrowInvalid);
  }

  /** The connected knowledge bases' roots: no download may land in one. */
  private async deniedRoots(): Promise<string[]> {
    const entries = await (this.kbs?.list() ?? Promise.resolve([])).catch(() => []);
    return entries.map((kb) =>
      kb.path === "~" || kb.path.startsWith("~/")
        ? path.join(this.options.home, kb.path.slice(1))
        : path.resolve(kb.path),
    );
  }

  /** Write the batch, tell the clients and let the queue react; returns a snapshot. */
  private async commit(batch: DownloadBatch): Promise<DownloadBatch> {
    if (!(await this.store.write(batch, this.isLive(batch)))) this.scheduleReload();
    // The operator cancelled the whole proposal here: its approval has nothing left to decide.
    if (batch.startedAt === null && !batch.items.some((i) => i.state === "proposed"))
      await this.approvals.cancelPendingForRun(batch.id);
    this.events.changed(batch.id);
    this.pump();
    return structuredClone(batch);
  }

  private announce(batch: DownloadBatch): void {
    this.save(batch);
    this.events.changed(batch.id);
  }

  /** Whether `batch` is still the live object of its id (a dropped or replaced one is never written). */
  private isLive(batch: DownloadBatch): () => boolean {
    return () => this.batches.get(batch.id) === batch;
  }

  /** Write in the background; a hand edit on disk wins over the write and is reloaded. */
  private save(batch: DownloadBatch): void {
    const write = this.store
      .write(batch, this.isLive(batch))
      .then((written) => {
        if (!written && this.batches.get(batch.id) === batch) this.scheduleReload();
      })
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
