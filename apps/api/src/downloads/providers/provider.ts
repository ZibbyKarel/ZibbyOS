import type { DownloadReason, DownloadSearchHit } from "@zibby/contracts";
import type { TorrentEngine, TorrentSource } from "../torrent/torrent-engine";

/** What a provider allows in one mode (anonymous, or with an account). */
export interface ProviderMode {
  maxParallel: number;
  /** Whether an interrupted transfer can continue with a Range request. */
  resumable: boolean;
  /** Replaces the provider's `transferHosts` in this mode. */
  transferHosts?: readonly RegExp[];
}

export interface ProviderCapabilities {
  anonymous: ProviderMode;
  /** Absent = the provider has no account support yet. */
  account?: ProviderMode;
  /** Anchored patterns of the only hosts a transfer may go to. */
  transferHosts: readonly RegExp[];
  /** How long the provider keeps counting a transfer after it ended. */
  slotReleaseMs: number;
}

/** A live login. `credentials` (a session token) stays in memory and is never logged. */
export interface ProviderAccount {
  id: string;
  credentials: Readonly<Record<string, string>>;
}

/**
 * How to log in at a provider. Methods throw `AccountError` when the provider says no, and a
 * `DownloadError` when it cannot be reached. No message may contain a credential.
 */
export interface ProviderLogin {
  /** Turn what the operator typed into what is stored; the password itself must not be in it. */
  prepare(username: string, password: string): Promise<Record<string, string>>;
  login(secret: Readonly<Record<string, string>>, signal?: AbortSignal): Promise<ProviderAccount>;
  /** The kind of account, or `null` when the login is not valid any more. */
  check(account: ProviderAccount, signal?: AbortSignal): Promise<"free" | "premium" | null>;
}

export interface ProviderFailure {
  kind: "failed";
  reason: DownloadReason;
  message: string;
  retryable: boolean;
  /** See `DownloadError.maxRetries`. */
  maxRetries?: number;
}

/** `name` is raw remote text: sanitise before use. */
export type ProbeResult =
  /** `unverified`: the name comes from the link itself, nothing confirmed it. */
  | {
      kind: "file";
      name: string;
      size: number | null;
      /** The rounded size a page shows while `size` is unknown; a body far off it is refused. */
      approxSize?: number;
      /** The file is there but cannot be had right now: the queue waits and asks again. */
      unavailable?: "free-limit";
      unverified?: true;
    }
  | ProviderFailure;

export type ResolveResult =
  | { kind: "ready"; url: string; headers: Record<string, string>; resumable: boolean }
  | { kind: "torrent"; engine: TorrentEngine; source: TorrentSource }
  /** `until: null` = the provider cannot say; the queue picks (its slot rules for `slots`). */
  | { kind: "wait"; until: Date | null; reason: DownloadReason; message: string }
  | { kind: "needs-operator"; reason: DownloadReason; message: string }
  | ProviderFailure;

/**
 * One file hoster. Methods report expected outcomes as values; a thrown `DownloadError`
 * (network, refused host) is handled the same way by the queue.
 */
export interface DownloadProvider {
  readonly id: string;
  readonly name: string;
  readonly capabilities: ProviderCapabilities;
  /**
   * Host names the provider's links live on (lower case, no scheme). Only the desktop's clipboard
   * watch reads this, to forward no link of another site; `matches` stays the authority.
   */
  readonly linkHosts: readonly string[];
  /** Schemes besides `https:` the provider's links use, for the same clipboard watch. */
  readonly linkSchemes?: readonly "magnet"[];
  /**
   * The provider takes links to any site, so a match says nothing about the link: such links are never
   * collected from the clipboard, and one an agent proposes is not contacted before the approval.
   */
  readonly anyHost?: true;
  matches(url: URL): boolean;
  /**
   * What identifies the file a matching link points to, whatever the host variant, slug or spelling
   * (Webshare's file ident, FastShare's file id), or `null` when the link has none. The link collector and the
   * "already in the queue" check compare `providerId:key`; absent = they compare the normalised URL.
   */
  canonicalKey?(url: URL): string | null;
  probe(url: string, signal?: AbortSignal): Promise<ProbeResult>;
  /** A fresh transfer link; called once per attempt. */
  resolve(url: string, account?: ProviderAccount, signal?: AbortSignal): Promise<ResolveResult>;
  /** Absent = the provider works only without an account. */
  readonly login?: ProviderLogin;
  search?(query: string, signal?: AbortSignal): Promise<DownloadSearchHit[]>;
}

export const DOWNLOAD_PROVIDERS = Symbol("DOWNLOAD_PROVIDERS");
