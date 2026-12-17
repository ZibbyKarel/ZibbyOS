import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  type AddClipboardLinksResult,
  type Collector,
  type CollectorEntry,
  type CollectorToBatch,
  type DownloadBatch,
  MAX_COLLECTOR_ENTRIES,
} from "@zibby/contracts";
import { collisionResistantId } from "../shared/file-storage";
import { SystemConfigStore } from "../system/system-config.store";
import { normalizeLinkUrl } from "./collector-url";
import { DownloadCollectorStore } from "./download-collector.store";
import { DownloadEventsService } from "./download-events.service";
import { DownloadConflictError, DownloadNotFoundError } from "./downloads.errors";
import { DownloadsService } from "./downloads.service";
import { DOWNLOAD_PROVIDERS, type DownloadProvider } from "./providers/provider";

const MAX_URL_LENGTH = 2048;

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

  constructor(
    private readonly store: DownloadCollectorStore,
    private readonly config: SystemConfigStore,
    private readonly events: DownloadEventsService,
    private readonly downloads: DownloadsService,
    @Inject(DOWNLOAD_PROVIDERS) private readonly providers: readonly DownloadProvider[],
  ) {}

  async list(): Promise<Collector> {
    const entries = await this.store.read();
    return { entries: entries.filter((e) => !this.proposed.has(e.id)), max: MAX_COLLECTOR_ENTRIES };
  }

  /**
   * Collect the supported links among `urls`. The providers decide what is supported; everything else is
   * counted and dropped. A link already collected, or waiting or running in the queue, is a duplicate; when
   * the collector is full the new links are refused and nothing collected is dropped.
   */
  async ingest(urls: readonly string[]): Promise<AddClipboardLinksResult> {
    if (!this.config.current().downloadClipboardWatch)
      throw new DownloadConflictError("The clipboard watch is off");
    const queued = new Set(this.downloads.openUrls().flatMap((u) => this.keyOf(u)));
    return this.change(async () => {
      const stored = await this.store.read();
      const entries = stored.filter((e) => !this.proposed.has(e.id));
      const known = new Set(entries.flatMap((e) => this.keyOf(e.url)));
      for (const u of queued) known.add(u);
      const result: AddClipboardLinksResult = { added: 0, duplicate: 0, unsupported: 0, full: 0 };
      const now = new Date().toISOString();
      for (const raw of urls) {
        const link = this.supported(raw);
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
          entries.push({
            id: collisionResistantId("lk"),
            url: link.url,
            providerId: link.provider.id,
            capturedAt: now,
            source: "clipboard",
          });
          result.added++;
        }
      }
      if (result.added > 0 || entries.length !== stored.length) {
        await this.store.write(entries);
        this.proposed.clear();
        this.events.collectorChanged();
      }
      if (result.added > 0) {
        this.logger.log(`Collected ${result.added} link(s) from the clipboard`);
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
   * Propose the selected links as one batch through the operator's own creation flow, exactly like pasted
   * links (nothing starts: the approval decides), then drop them. They stay when the proposal fails.
   */
  async toBatch({ ids, title, destination }: CollectorToBatch): Promise<DownloadBatch> {
    const wanted = [...new Set(ids)];
    if (wanted.some((id) => this.proposing.has(id)))
      throw new DownloadConflictError("These links are being proposed right now");
    if (wanted.some((id) => this.proposed.has(id)))
      throw new DownloadConflictError("These links were already proposed as a batch");
    const all = await this.store.read();
    const picked = wanted.map((id) => all.find((e) => e.id === id));
    if (picked.some((e) => e === undefined))
      throw new DownloadNotFoundError("A selected link is no longer in the collector");
    for (const id of wanted) this.proposing.add(id);
    try {
      const batch = await this.downloads.propose({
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

  private async keep(predicate: (entry: CollectorEntry) => boolean): Promise<Collector> {
    const stored = await this.store.read();
    const entries = stored.filter((e) => !this.proposed.has(e.id));
    const kept = entries.filter(predicate);
    if (kept.length !== stored.length) {
      await this.store.write(kept);
      this.proposed.clear();
      this.events.collectorChanged();
    }
    return { entries: kept, max: MAX_COLLECTOR_ENTRIES };
  }

  private change<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => undefined);
    return run;
  }

  /** The link and its provider, or `null`: not an https link without credentials that a provider supports. */
  private supported(raw: string): { url: string; provider: DownloadProvider } | null {
    if (raw.length > MAX_URL_LENGTH) return null;
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      return null;
    }
    if (url.protocol !== "https:" || url.username || url.password) return null;
    const provider = this.providers.find((p) => p.matches(url));
    return provider ? { url: url.href, provider } : null;
  }

  /**
   * What makes two links "the same": `providerId:key` when the provider can name the file (any host variant,
   * slug or fragment spelling), else the normalised URL. Empty for text that is not a URL.
   */
  private keyOf(raw: string): string[] {
    try {
      const url = new URL(raw);
      const provider = this.providers.find((p) => p.matches(url));
      const key = provider?.canonicalKey?.(url);
      return [provider && key ? `${provider.id}:${key}` : normalizeLinkUrl(raw)];
    } catch {
      return [];
    }
  }
}
