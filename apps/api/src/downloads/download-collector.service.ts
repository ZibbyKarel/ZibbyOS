import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  type AddClipboardLinksResult,
  type Collector,
  type CollectorEntry,
  type CollectorPackage,
  type CollectorToBatch,
  type DownloadBatch,
  MAX_COLLECTOR_ENTRIES,
  MAX_LINK_LENGTH,
} from "@zibby/contracts";
import { collisionResistantId } from "../shared/file-storage";
import { SystemConfigStore } from "../system/system-config.store";
import { linkKey, normalizeLinkUrl } from "./collector-url";
import { DownloadApprovalService } from "./download-approval.service";
import { DownloadCollectorStore } from "./download-collector.store";
import { DownloadEventsService } from "./download-events.service";
import { DownloadConflictError, DownloadNotFoundError } from "./downloads.errors";
import { DownloadsService } from "./downloads.service";
import { DOWNLOAD_PROVIDERS, type DownloadProvider } from "./providers/provider";

/**
 * Availability probes in flight at once per provider; a provider that allows fewer downloads gets that many.
 */
const PROBE_CONCURRENCY = 3;

/** A copy of `o` without `key`. */
function without<T extends object, K extends keyof T>(o: T, key: K): Omit<T, K> {
  return Object.fromEntries(Object.entries(o).filter(([k]) => k !== key)) as Omit<T, K>;
}

interface State {
  entries: CollectorEntry[];
  packages: CollectorPackage[];
}

/**
 * The state as the operator sees it: no dangling package ids, no empty packages, and every package's entries
 * together at the position of its first entry (so a package's position is its first entry's position).
 */
function tidy({ entries, packages }: State): State {
  const known = new Set(packages.map((p) => p.id));
  const fixed = entries.map((e): CollectorEntry => {
    if (!e.packageId || known.has(e.packageId)) return e;
    return without(e, "packageId");
  });
  const emitted = new Set<string>();
  const grouped: CollectorEntry[] = [];
  for (const e of fixed) {
    if (!e.packageId) grouped.push(e);
    else if (!emitted.has(e.packageId)) {
      emitted.add(e.packageId);
      grouped.push(...fixed.filter((o) => o.packageId === e.packageId));
    }
  }
  return { entries: grouped, packages: packages.filter((p) => emitted.has(p.id)) };
}

/** `entry` with `destination` set, or removed when `undefined`. */
function withDestination(entry: CollectorEntry, destination: string | undefined): CollectorEntry {
  const rest = without(entry, "destination");
  return destination ? { ...rest, destination } : rest;
}

/**
 * The link collector: supported links the operator's desktop caught on the clipboard, kept on disk until the
 * operator adds them to downloads. It stores nothing but those links and never logs one.
 *
 * Who may call what is decided by the controller (the desktop's credential adds, the operator token does the
 * rest); this class only refuses to collect while the watch setting is off.
 */
@Injectable()
export class DownloadCollectorService {
  private readonly logger = new Logger(DownloadCollectorService.name);
  /** Changes of the file run one after another: each reads what the one before wrote. */
  private chain: Promise<unknown> = Promise.resolve();
  /** Entries being proposed right now, so a second click cannot propose them twice. */
  private readonly proposing = new Set<string>();
  /**
   * Entries whose batch was proposed but whose removal from the file failed. They are hidden, cannot be
   * proposed again, and leave the file with the next successful change.
   */
  private readonly proposed = new Set<string>();
  /** Entries whose availability was asked for already (once per entry per process). */
  private readonly checking = new Set<string>();
  private readonly inflight = new Set<Promise<void>>();
  /** How long a provider has to answer an availability check. */
  probeTimeoutMs = 8_000;

  constructor(
    private readonly store: DownloadCollectorStore,
    private readonly config: SystemConfigStore,
    private readonly events: DownloadEventsService,
    private readonly downloads: DownloadsService,
    private readonly approval: DownloadApprovalService,
    @Inject(DOWNLOAD_PROVIDERS) private readonly providers: readonly DownloadProvider[],
  ) {}

  /**
   * The collected links. Links never checked get one availability check each, in the background: the list
   * never waits for it (see {@link checkAvailability}).
   */
  async list(): Promise<Collector> {
    const result = this.view(await this.store.readState());
    this.checkInBackground(
      result.entries.filter((e) => e.available === undefined).map((e) => e.id),
    );
    return result;
  }

  /**
   * Ask each link's provider whether the file still exists, once per link per process and never in the
   * foreground. The answer is stored on the entry: `true` (file found), `false` (the provider says it is gone),
   * `null` (anything else: offline, refused, or no answer within {@link probeTimeoutMs}).
   */
  private checkInBackground(ids: readonly string[]): void {
    const run = this.checkAvailability(ids).finally(() => this.inflight.delete(run));
    this.inflight.add(run);
  }

  /** Resolves when the availability checks started so far are done (for tests). */
  async settled(): Promise<void> {
    while (this.inflight.size > 0) await Promise.all([...this.inflight]);
  }

  private async checkAvailability(ids: readonly string[]): Promise<void> {
    const todo = ids.filter((id) => !this.checking.has(id));
    if (todo.length === 0) return;
    for (const id of todo) this.checking.add(id);
    const { entries } = await this.store.readState().catch(() => ({ entries: [] }));
    // A few probes at a time per provider: a first list of hundreds of links must not hammer a provider, and one
    // that never answers must not hold back the others.
    const byProvider = new Map<string, typeof entries>();
    for (const entry of todo.flatMap((id) => entries.filter((e) => e.id === id))) {
      const list = byProvider.get(entry.providerId) ?? [];
      list.push(entry);
      byProvider.set(entry.providerId, list);
    }
    // Each provider's answers are stored as soon as its own queue is done.
    await Promise.all(
      [...byProvider].map(async ([providerId, queue]) => {
        const provider = this.providers.find((p) => p.id === providerId);
        const workers = Math.min(
          PROBE_CONCURRENCY,
          provider?.capabilities.anonymous.maxParallel ?? 1,
        );
        const answers: (readonly [string, boolean | null])[] = [];
        const worker = async (): Promise<void> => {
          for (let entry = queue.shift(); entry; entry = queue.shift())
            answers.push([entry.id, await this.probeOne(entry)] as const);
        };
        await Promise.all(Array.from({ length: Math.min(workers, queue.length) }, worker));
        await this.storeAvailability(answers, todo);
      }),
    );
  }

  private async storeAvailability(
    answers: readonly (readonly [string, boolean | null])[],
    todo: readonly string[],
  ): Promise<void> {
    if (answers.length === 0) return;
    const found = new Map(answers);
    try {
      await this.change(async () => {
        const state = await this.store.readState();
        if (!state.entries.some((e) => found.has(e.id) && e.available === undefined)) return;
        const next = state.entries.map((e) =>
          found.has(e.id) && e.available === undefined
            ? { ...e, available: found.get(e.id) ?? null }
            : e,
        );
        await this.store.write(next, state.packages);
        this.events.collectorChanged();
      });
    } catch {
      // Not stored this time: the next list asks again (the ids stay marked only until then).
      for (const id of todo) this.checking.delete(id);
    }
  }

  private async probeOne(entry: CollectorEntry): Promise<boolean | null> {
    const provider = this.providers.find((p) => p.id === entry.providerId);
    if (!provider) return null;
    const timeout = AbortSignal.timeout(this.probeTimeoutMs);
    let timer: NodeJS.Timeout | undefined;
    try {
      const result = await Promise.race([
        provider.probe(entry.url, timeout),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), this.probeTimeoutMs);
        }),
      ]);
      if (result === null) return null;
      // Unverified = nothing confirmed the file exists (a magnet): unknown, not available.
      if (result.kind === "file") return result.unverified ? null : true;
      // Only "not found" is a verdict: password-protected / non-public files exist, we just cannot see them.
      return !result.retryable && result.reason === "not-found" ? false : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  private view(state: State): Collector {
    const visible = tidy({
      entries: state.entries.filter((e) => !this.proposed.has(e.id)),
      packages: state.packages,
    });
    return { ...visible, max: MAX_COLLECTOR_ENTRIES };
  }

  /**
   * Collect the supported links among `urls`. The providers decide what is supported; everything else is
   * counted and dropped. A link already collected, or waiting or running in the queue, is a duplicate; when
   * the collector is full the new links are refused and nothing collected is dropped.
   *
   * `clipboard` links come from the desktop's watch and are refused while it is off; `manual` links are the
   * operator's own paste in the app and do not depend on the watch.
   */
  async ingest(
    urls: readonly string[],
    source: CollectorEntry["source"] = "clipboard",
  ): Promise<AddClipboardLinksResult> {
    if (source === "clipboard" && !this.config.current().downloadClipboardWatch)
      throw new DownloadConflictError("The clipboard watch is off");
    const queued = new Set(this.downloads.openUrls().flatMap((u) => this.keyOf(u)));
    return this.change(async () => {
      const state = await this.store.readState();
      const stored = state.entries;
      const entries = stored.filter((e) => !this.proposed.has(e.id));
      const added: string[] = [];
      const known = new Set(entries.flatMap((e) => this.keyOf(e.url)));
      for (const u of queued) known.add(u);
      const result: AddClipboardLinksResult = { added: 0, duplicate: 0, unsupported: 0, full: 0 };
      const now = new Date().toISOString();
      for (const raw of urls) {
        const link = this.supported(raw, source);
        if (!link) {
          result.unsupported++;
          continue;
        }
        const key = this.keyOf(link.url)[0] ?? link.url;
        if (known.has(key)) {
          result.duplicate++;
        } else if (entries.length >= MAX_COLLECTOR_ENTRIES) {
          result.full++;
        } else {
          known.add(key);
          const id = collisionResistantId("lk");
          added.push(id);
          entries.push({
            id,
            url: link.url,
            providerId: link.provider.id,
            capturedAt: now,
            source,
          });
          result.added++;
        }
      }
      if (result.added > 0 || entries.length !== stored.length) {
        await this.store.write(entries, state.packages);
        this.proposed.clear();
        this.events.collectorChanged();
      }
      if (result.added > 0) {
        this.checkInBackground(added);
        this.logger.log(`Collected ${result.added} ${source} link(s)`);
      }
      return result;
    });
  }

  async remove(ids: readonly string[]): Promise<Collector> {
    this.downloads.assertPrimary();
    const drop = new Set(ids);
    return this.change(() => this.keep((e) => !drop.has(e.id)));
  }

  async clear(): Promise<Collector> {
    this.downloads.assertPrimary();
    return this.change(() => this.keep(() => false));
  }

  /**
   * Add the selected links as one batch to the end of the download queue through the operator's own add
   * (no approval wait), then drop them. They stay when the add fails (refused folder, nothing startable).
   */
  async toBatch(input: CollectorToBatch): Promise<DownloadBatch> {
    const { ids } = input;
    const wanted = [...new Set(ids)];
    if (wanted.some((id) => this.proposing.has(id)))
      throw new DownloadConflictError("These links are being proposed right now");
    if (wanted.some((id) => this.proposed.has(id)))
      throw new DownloadConflictError("These links were already proposed as a batch");
    const state = await this.store.readState();
    const picked = wanted.map((id) => state.entries.find((e) => e.id === id));
    if (picked.some((e) => e === undefined))
      throw new DownloadNotFoundError("A selected link is no longer in the collector");
    // One package = its name and folder; else a folder all the links share.
    const pkgIds = new Set(picked.map((e) => e?.packageId));
    const pkg = state.packages.find((p) => pkgIds.size === 1 && p.id === [...pkgIds][0]);
    const dests = new Set(picked.map((e) => e?.destination));
    const shared = dests.size === 1 ? [...dests][0] : undefined;
    const title = input.title ?? pkg?.name;
    const destination = input.destination ?? pkg?.destination ?? shared;
    for (const id of wanted) this.proposing.add(id);
    try {
      const batch = await this.approval.add({
        urls: picked.flatMap((e) => (e ? [e.url] : [])),
        ...(title ? { title } : {}),
        ...(destination ? { destination } : {}),
      });
      const gone = new Set(wanted);
      try {
        await this.change(() => this.keep((e) => !gone.has(e.id)));
      } catch {
        // The batch exists: failing the call would invite a second proposal of the same links.
        for (const id of wanted) this.proposed.add(id);
        this.logger.warn("Proposed a batch but could not remove its links from the collector yet");
      }
      return batch;
    } finally {
      for (const id of wanted) this.proposing.delete(id);
    }
  }

  private keep(predicate: (entry: CollectorEntry) => boolean): Promise<Collector> {
    return this.edit((s) => ({ ...s, entries: s.entries.filter(predicate) }));
  }

  /**
   * Apply `fn` to the visible state and store the (tidied) result when it differs. Call inside {@link change}.
   * `fn` may throw to refuse; nothing is written then.
   */
  private async edit(fn: (state: State) => State | Promise<State>): Promise<Collector> {
    const stored = await this.store.readState();
    const before = this.view(stored);
    const after = tidy(await fn({ entries: before.entries, packages: before.packages }));
    if (JSON.stringify(after) !== JSON.stringify(stored)) {
      await this.store.write(after.entries, after.packages);
      const alive = new Set(after.entries.map((e) => e.id));
      for (const id of this.checking) if (!alive.has(id)) this.checking.delete(id);
      this.proposed.clear();
      this.events.collectorChanged();
    }
    return { ...after, max: MAX_COLLECTOR_ENTRIES };
  }

  /** The entries of `ids`, or a 404 when one is gone. */
  private pick(state: State, ids: readonly string[]): Set<string> {
    const wanted = new Set(ids);
    for (const id of wanted)
      if (!state.entries.some((e) => e.id === id))
        throw new DownloadNotFoundError("A selected link is no longer in the collector");
    return wanted;
  }

  private async folder(destination: string): Promise<string> {
    await this.downloads.checkFolder(destination);
    return destination;
  }

  /** Put the links in this order; links not listed follow in their old order. Unknown ids are a 404. */
  async reorder(ids: readonly string[]): Promise<Collector> {
    this.downloads.assertPrimary();
    return this.change(() =>
      this.edit((s) => {
        const wanted = this.pick(s, ids);
        const first = [...wanted].flatMap((id) => s.entries.filter((e) => e.id === id));
        return { ...s, entries: [...first, ...s.entries.filter((e) => !wanted.has(e.id))] };
      }),
    );
  }

  /** Group links into a new package at the position of the topmost of them. */
  async createPackage(ids: readonly string[], name?: string): Promise<Collector> {
    this.downloads.assertPrimary();
    return this.change(() =>
      this.edit((s) => {
        const wanted = this.pick(s, ids);
        const id = collisionResistantId("pk");
        let n = s.packages.length + 1;
        while (s.packages.some((p) => p.name === `Balík ${n}`)) n++;
        return {
          packages: [...s.packages, { id, name: name ?? `Balík ${n}` }],
          entries: s.entries.map((e) => (wanted.has(e.id) ? { ...e, packageId: id } : e)),
        };
      }),
    );
  }

  async patchPackage(
    id: string,
    patch: { name?: string | undefined; destination?: string | null | undefined },
  ): Promise<Collector> {
    this.downloads.assertPrimary();
    return this.change(() =>
      this.edit(async (s) => {
        if (!s.packages.some((p) => p.id === id))
          throw new DownloadNotFoundError("Package not found");
        const destination = patch.destination ? await this.folder(patch.destination) : undefined;
        return {
          packages: s.packages.map((p) => {
            if (p.id !== id) return p;
            const next = {
              ...without(p, "destination"),
              ...(patch.name ? { name: patch.name } : {}),
            };
            const dest = patch.destination === undefined ? p.destination : destination;
            return dest ? { ...next, destination: dest } : next;
          }),
          // The package's links follow its folder.
          entries:
            patch.destination === undefined
              ? s.entries
              : s.entries.map((e) => (e.packageId === id ? withDestination(e, destination) : e)),
        };
      }),
    );
  }

  /** Move links into a package (they adopt its folder, topmost-first after its last link) or out of packages. */
  async move(ids: readonly string[], packageId: string | null): Promise<Collector> {
    this.downloads.assertPrimary();
    return this.change(() =>
      this.edit((s) => {
        const wanted = this.pick(s, ids);
        const pkg = packageId === null ? undefined : s.packages.find((p) => p.id === packageId);
        if (packageId !== null && !pkg) throw new DownloadNotFoundError("Package not found");
        const moved = s.entries
          .filter((e) => wanted.has(e.id))
          .map((e) => {
            const rest = without(e, "packageId");
            return pkg ? withDestination({ ...rest, packageId: pkg.id }, pkg.destination) : rest;
          });
        const rest = s.entries.filter((e) => !wanted.has(e.id));
        if (!pkg) {
          const at = s.entries.findIndex((e) => wanted.has(e.id));
          const before = s.entries.slice(0, at).filter((e) => !wanted.has(e.id)).length;
          return { ...s, entries: [...rest.slice(0, before), ...moved, ...rest.slice(before)] };
        }
        const last = rest.map((e) => e.packageId).lastIndexOf(pkg.id);
        const at = last === -1 ? rest.length : last + 1;
        return { ...s, entries: [...rest.slice(0, at), ...moved, ...rest.slice(at)] };
      }),
    );
  }

  /** Set (or clear, with `null`) the folder of single links. */
  async setDestination(ids: readonly string[], destination: string | null): Promise<Collector> {
    this.downloads.assertPrimary();
    return this.change(() =>
      this.edit(async (s) => {
        const wanted = this.pick(s, ids);
        const dir = destination === null ? undefined : await this.folder(destination);
        return {
          ...s,
          entries: s.entries.map((e) => (wanted.has(e.id) ? withDestination(e, dir) : e)),
        };
      }),
    );
  }

  private change<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => undefined);
    return run;
  }

  /**
   * The link and its provider, or `null`: not an https or magnet link without credentials that a provider
   * supports. From the clipboard, a provider that takes links to any site does not count: it would collect
   * every link the operator copies.
   */
  private supported(
    raw: string,
    source: CollectorEntry["source"],
  ): { url: string; provider: DownloadProvider } | null {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      return null;
    }
    if (url.protocol !== "https:" && url.protocol !== "magnet:") return null;
    if (url.username || url.password) return null;
    // The stored form is what the store validates, and percent-encoding can make it longer than `raw`.
    if (url.href.length > MAX_LINK_LENGTH) return null;
    const provider = this.providers.find((p) => p.matches(url));
    if (!provider || (source === "clipboard" && provider.anyHost)) return null;
    return { url: url.href, provider };
  }

  /**
   * What makes two links "the same": `providerId:key` when the provider can name the file (any host variant,
   * slug or fragment spelling), else the normalised URL. Empty for text that is not a URL.
   */
  private keyOf(raw: string): string[] {
    try {
      return [linkKey(this.providers, raw, normalizeLinkUrl)];
    } catch {
      return [];
    }
  }
}
