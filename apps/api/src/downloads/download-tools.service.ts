import { Injectable } from "@nestjs/common";
import {
  type CreateDownloadBatch,
  type DownloadBatch,
  parseMagnet,
  shortHash,
} from "@zibby/contracts";
import { envelopeInbound } from "../shared/text/untrusted-envelope";
import { DownloadApprovalService } from "./download-approval.service";
import { DownloadError } from "./download-error";
import {
  DownloadConflictError,
  DownloadInvalidError,
  DownloadNotFoundError,
} from "./downloads.errors";
import { DownloadsService } from "./downloads.service";
import { isNameUnverified, unverifiedInfoHash } from "./unverified-magnet";

export interface DownloadToolResult {
  text: string;
  isError?: boolean;
  /** The batch waiting for the operator, when one was proposed. */
  batchId?: string;
}

/** Room for a full batch or result list; every row is bounded by {@link MAX_NAME_CHARS}. */
const MAX_LISTING_CHARS = 40_000;
const MAX_NAME_CHARS = 200;
const LIST_LIMIT = 10;
/** Agent searches per provider: a site that sees a robot blocks the operator's downloads too. */
const SEARCH_GAP_MS = 5_000;
const SEARCH_WINDOW_MS = 10 * 60_000;
const SEARCHES_PER_WINDOW = 20;

/**
 * File names come from strangers: one JSON object per line (a name cannot fake another row), all
 * inside the untrusted-data envelope (Law 4).
 */
function listing(label: string, rows: object[]): string {
  return envelopeInbound(rows.map((row) => JSON.stringify(row)).join("\n"), undefined, {
    label,
    maxChars: MAX_LISTING_CHARS,
  });
}

const shorten = (name: string) => name.slice(0, MAX_NAME_CHARS);

/**
 * A skipped link as named outside the envelope: a magnet's `dn` and a link's host and path are a
 * stranger's text, so a link is named by its number in the request.
 */
function shownLink(url: string, index: number): string {
  const magnet = parseMagnet(url);
  return magnet ? `magnet ${shortHash(magnet.infoHash)}` : `link ${index + 1}`;
}

function itemRows(batch: DownloadBatch): object[] {
  return batch.items.map((i) => {
    const infoHash = unverifiedInfoHash(i);
    return {
      id: i.id,
      state: i.state,
      name: shorten(i.name),
      ...(isNameUnverified(i) ? { unverifiedName: true } : {}),
      ...(infoHash ? { infoHash } : {}),
      size: i.size,
      ...(i.size === null && i.approxSize ? { approxSize: i.approxSize } : {}),
      provider: i.providerId,
      ...(i.state === "downloading" ? { receivedBytes: i.receivedBytes } : {}),
      ...(i.wait ? { waitsFor: i.wait.reason, until: i.wait.until } : {}),
      ...(i.error ? { reason: i.error.reason } : {}),
    };
  });
}

/**
 * What agents may do with downloads, shared by the chat and the run MCP server: search, propose,
 * list. Nothing served to runs or remote turns approves, resumes or cancels anything. Served to the
 * operator's interactive chat turn alone: {@link add} starts downloads, {@link control} pauses,
 * resumes, skips and cancels them, {@link clear} empties the queue or the history.
 */
@Injectable()
export class DownloadToolsService {
  /** When each provider was searched by an agent; in memory, a restart forgets it. */
  private readonly searched = new Map<string, number[]>();

  constructor(
    private readonly downloads: DownloadsService,
    private readonly approval: DownloadApprovalService,
  ) {}

  /**
   * The operator's add from an interactive chat turn: straight to the end of the queue
   * (`DownloadApprovalService.add`). Only the chat MCP server calls it, and only with `direct`.
   */
  async add(input: CreateDownloadBatch): Promise<DownloadToolResult> {
    return this.guarded(async () => {
      const key = (u: string) => this.downloads.linkKey(u);
      const open = new Set(this.downloads.openUrls().map(key));
      const skipped = input.urls.flatMap((u, i) => (open.has(key(u)) ? [shownLink(u, i)] : []));
      const urls = input.urls.filter((u) => !open.has(key(u)));
      if (urls.length === 0)
        return { isError: true, text: `Every link is already in the queue: ${skipped.join(", ")}` };
      const batch = await this.approval.add({ ...input, urls });
      const queued = batch.items.filter((i) => i.acceptedAt);
      return {
        batchId: batch.id,
        text:
          `Added ${queued.length} of ${batch.items.length} file(s) to the end of the download ` +
          `queue (batch ${batch.id}), folder ${batch.destination}.\n` +
          (skipped.length
            ? `Skipped ${skipped.length} link(s) already in the queue: ${skipped.join(", ")}\n`
            : "") +
          listing("added downloads", itemRows(batch)),
      };
    });
  }

  async propose(input: CreateDownloadBatch, requestedBy?: string): Promise<DownloadToolResult> {
    return this.guarded(async () => {
      const batch = await this.downloads.propose(input, requestedBy, requestedBy ?? "chat");
      const proposed = batch.items.filter((i) => i.state === "proposed").length;
      const rows = listing("proposed downloads", itemRows(batch));
      if (proposed === 0)
        return { isError: true, text: `None of the links can be downloaded.\n${rows}` };
      return {
        batchId: batch.id,
        text:
          `Proposed batch ${batch.id}: ${proposed} of ${batch.items.length} file(s), folder ` +
          `${batch.destination}. NOTHING IS DOWNLOADING: the operator picks the files and the ` +
          "folder and approves within 24 hours. Do not say that the download started.\n" +
          rows,
      };
    });
  }

  async search(provider: string, query: string): Promise<DownloadToolResult> {
    const now = Date.now();
    // An unknown name is not stored: the map would grow with whatever a model makes up.
    const known = this.downloads.listProviders().some((p) => p.id === provider);
    const recent = (this.searched.get(provider) ?? []).filter((t) => t > now - SEARCH_WINDOW_MS);
    const freeAt = Math.max(
      (recent.at(-1) ?? -Infinity) + SEARCH_GAP_MS,
      recent.length >= SEARCHES_PER_WINDOW ? (recent[0] as number) + SEARCH_WINDOW_MS : 0,
    );
    if (known && freeAt > now)
      return {
        isError: true,
        text:
          `Too many searches of ${provider}: at most one per 5 s and 20 per 10 minutes. ` +
          `Wait ${Math.ceil((freeAt - now) / 1000)} s.`,
      };
    if (known) this.searched.set(provider, [...recent, now]);
    return this.guarded(async () => {
      const hits = await this.downloads.search(provider, query);
      if (hits.length === 0) return { text: "No files found." };
      const rows = hits.map((h) => ({
        url: h.url,
        name: shorten(h.name),
        size: h.size,
        ...(h.sizeApproximate ? { sizeApproximate: true } : {}),
        ...(h.passwordProtected ? { passwordProtected: true } : {}),
      }));
      return { text: `${hits.length} file(s) found:\n${listing("search results", rows)}` };
    });
  }

  async list(): Promise<DownloadToolResult> {
    const batches = (await this.downloads.list()).slice(0, LIST_LIMIT);
    if (batches.length === 0) return { text: "There are no downloads." };
    const rows = batches.flatMap((batch) =>
      itemRows(batch).map((row, i) => ({
        batch: batch.id,
        folder: batch.items[i]?.destination ?? batch.destination,
        ...row,
      })),
    );
    return {
      text: `The newest ${batches.length} batch(es); \`proposed\` waits for the operator:\n${listing("downloads", rows)}`,
    };
  }

  /**
   * Operator-only (interactive chat turn). Pause/resume without ids is the global stop/play; with
   * both ids it acts on one file; cancel with only a batch id cancels the whole batch; skip needs both.
   */
  async control(input: {
    action: "cancel" | "pause" | "resume" | "skip";
    batchId?: string;
    itemId?: string;
  }): Promise<DownloadToolResult> {
    const { action, batchId, itemId } = input;
    return this.guarded(async () => {
      if (itemId && !batchId) return { isError: true, text: "itemId needs a batchId." };
      if (!batchId) {
        if (action === "pause" || action === "resume") {
          await this.downloads.setStopped(action === "pause");
          return {
            text:
              action === "pause"
                ? "Stopped the whole download queue."
                : "Resumed the whole download queue.",
          };
        }
        return { isError: true, text: `${action} needs a batchId.` };
      }
      if (!itemId) {
        if (action !== "cancel") return { isError: true, text: `${action} needs an itemId.` };
        await this.downloads.cancelBatch(batchId);
        return { text: `Cancelled batch ${batchId}.` };
      }
      if (action === "pause") await this.downloads.pauseItem(batchId, itemId);
      else if (action === "resume") await this.downloads.resumeItem(batchId, itemId);
      else if (action === "cancel") await this.downloads.cancelItem(batchId, itemId);
      else await this.downloads.skipItem(batchId, itemId);
      const done = { pause: "Paused", resume: "Resumed", cancel: "Cancelled", skip: "Skipped" };
      return { text: `${done[action]} item ${itemId} of batch ${batchId}.` };
    });
  }

  /** Operator-only: cancel every unfinished file, or delete the finished batches from the history. */
  async clear(what: "queue" | "history"): Promise<DownloadToolResult> {
    return this.guarded(async () => {
      if (what === "queue") {
        const n = await this.downloads.clearQueue();
        return { text: `Cancelled ${n} unfinished file(s); they stay in the history.` };
      }
      const n = await this.downloads.clearHistory();
      return { text: `Deleted ${n} finished batch(es) from the history.` };
    });
  }

  private async guarded(run: () => Promise<DownloadToolResult>): Promise<DownloadToolResult> {
    try {
      return await run();
    } catch (error) {
      if (
        error instanceof DownloadInvalidError ||
        error instanceof DownloadConflictError ||
        error instanceof DownloadNotFoundError ||
        error instanceof DownloadError
      )
        return { isError: true, text: error.message };
      throw error;
    }
  }
}
