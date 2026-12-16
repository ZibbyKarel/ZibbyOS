import type { DownloadReason, DownloadSearchHit } from "@zibby/contracts";

/** What a provider allows in one mode (anonymous, or with an account). */
export interface ProviderMode {
  maxParallel: number;
  /** Whether an interrupted transfer can continue with a Range request. */
  resumable: boolean;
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

/** Signed-in access. Nothing stores or passes one yet; providers only have to accept it. */
export interface ProviderAccount {
  id: string;
  credentials: Readonly<Record<string, string>>;
}

export interface ProviderFailure {
  kind: "failed";
  reason: DownloadReason;
  message: string;
  retryable: boolean;
}

/** `name` is raw remote text: sanitise before use. */
export type ProbeResult = { kind: "file"; name: string; size: number | null } | ProviderFailure;

export type ResolveResult =
  | { kind: "ready"; url: string; headers: Record<string, string>; resumable: boolean }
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
  matches(url: URL): boolean;
  probe(url: string, signal?: AbortSignal): Promise<ProbeResult>;
  /** A fresh transfer link; called once per attempt. */
  resolve(url: string, account?: ProviderAccount, signal?: AbortSignal): Promise<ResolveResult>;
  search?(query: string, signal?: AbortSignal): Promise<DownloadSearchHit[]>;
}

export const DOWNLOAD_PROVIDERS = Symbol("DOWNLOAD_PROVIDERS");
