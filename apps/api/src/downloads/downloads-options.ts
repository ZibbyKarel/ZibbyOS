import { homedir } from "node:os";
import { agentSandboxActive } from "../shared/agent-sandbox";
import { type FreeBytes, diskFreeBytes } from "./transfer";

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
