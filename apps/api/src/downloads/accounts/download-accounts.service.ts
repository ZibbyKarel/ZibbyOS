import { Inject, Injectable, Logger, type OnModuleInit } from "@nestjs/common";
import type {
  DownloadAccountErrorReason,
  DownloadAccountState,
  DownloadAccountStatus,
  SetDownloadAccount,
} from "@zibby/contracts";
import { isPrimaryInstance } from "../../shared/instance-role";
import { toNetworkError } from "../download-http";
import { DownloadConflictError, DownloadNotFoundError } from "../downloads.errors";
import {
  DOWNLOAD_PROVIDERS,
  type DownloadProvider,
  type ProviderAccount,
  type ProviderLogin,
} from "../providers/provider";
import { AccountError } from "./account-error";
import { DownloadAccountStore, type StoredAccount } from "./download-account.store";

/** A confirmed login is trusted this long before the next download checks it again. */
const CHECK_INTERVAL_MS = 10 * 60_000;
/** After a login that failed for an unclear reason, downloads run anonymously this long. */
const RETRY_AFTER_MS = 5 * 60_000;

interface Account {
  provider: DownloadProvider;
  login: ProviderLogin;
  stored: StoredAccount | null;
  /** The live login, in memory only. */
  session: ProviderAccount | null;
  state: DownloadAccountState;
  type: DownloadAccountStatus["accountType"];
  lastError: DownloadAccountStatus["lastError"];
  checkedAt: number | null;
  retryAt: number;
  /** Serialises everything that may log in, so parallel downloads share one login. */
  tail: Promise<unknown>;
}

/**
 * The accounts at download providers. A download asks {@link acquire} for a login and gets `null`
 * for anonymous mode; why that happened is always visible in {@link list}. Refused credentials are
 * never tried again by themselves.
 */
@Injectable()
export class DownloadAccountsService implements OnModuleInit {
  private readonly logger = new Logger(DownloadAccountsService.name);
  private readonly accounts = new Map<string, Account>();
  private loading: Promise<void> | undefined;

  constructor(
    private readonly store: DownloadAccountStore,
    @Inject(DOWNLOAD_PROVIDERS) providers: readonly DownloadProvider[],
  ) {
    for (const provider of providers)
      if (provider.login)
        this.accounts.set(provider.id, {
          provider,
          login: provider.login,
          stored: null,
          session: null,
          state: "none",
          type: null,
          lastError: null,
          checkedAt: null,
          retryAt: 0,
          tail: Promise.resolve(),
        });
  }

  onModuleInit(): Promise<void> {
    return this.load();
  }

  /** Read what is stored, once; the queue waits for it before it decides about partial files. */
  load(): Promise<void> {
    this.loading ??= (async () => {
      for (const account of this.accounts.values()) {
        account.stored = await this.store.read(account.provider.id);
        account.state = account.stored ? "unchecked" : "none";
      }
    })();
    return this.loading;
  }

  list(): DownloadAccountStatus[] {
    return [...this.accounts.values()].map((a) => this.statusOf(a));
  }

  // --- operator ---

  /** Log in with new credentials; only a working login replaces what is stored. */
  async set(providerId: string, input: SetDownloadAccount): Promise<DownloadAccountStatus> {
    const account = this.owned(providerId);
    return this.exclusive(account, async () => {
      const secret = await account.login.prepare(input.username, input.password);
      const { session, type } = await this.logIn(account, secret);
      const stored: StoredAccount = { secret, resume: "unverified" };
      await this.store.write(providerId, stored);
      account.stored = stored;
      this.confirm(account, session, type);
      return this.statusOf(account);
    });
  }

  async remove(providerId: string): Promise<DownloadAccountStatus> {
    const account = this.owned(providerId);
    return this.exclusive(account, async () => {
      await this.store.remove(providerId);
      Object.assign(account, {
        stored: null,
        session: null,
        state: "none",
        type: null,
        lastError: null,
        checkedAt: null,
        retryAt: 0,
      } satisfies Partial<Account>);
      return this.statusOf(account);
    });
  }

  /** One login with the stored credentials, whatever happened before. */
  async test(providerId: string): Promise<DownloadAccountStatus> {
    const account = this.owned(providerId);
    return this.exclusive(account, async () => {
      const { stored } = account;
      if (!stored) throw new DownloadConflictError("No account is set for this provider");
      account.session = null;
      try {
        const { session, type } = await this.logIn(account, stored.secret);
        this.confirm(account, session, type);
        if (stored.resume === "rejected") await this.setResume(account, "unverified");
      } catch (error) {
        this.reject(account, error);
      }
      return this.statusOf(account);
    });
  }

  // --- downloads ---

  /**
   * The login for one download, or `null` = run it anonymously. An expired session logs in again
   * once. Throws only when the provider cannot be reached: then anonymous would fail as well.
   */
  async acquire(providerId: string, signal?: AbortSignal): Promise<ProviderAccount | null> {
    const account = this.accounts.get(providerId);
    if (!account?.stored) return null;
    return this.exclusive(
      account,
      async () => {
        const { stored } = account;
        if (!stored || !this.usable(account)) return null;
        const now = Date.now();
        if (account.session && now - (account.checkedAt ?? 0) < CHECK_INTERVAL_MS)
          return account.session;
        try {
          if (account.session) {
            const type = await account.login.check(account.session, signal);
            if (type) {
              this.confirm(account, account.session, type);
              return account.session;
            }
            account.session = null;
          }
          const { session, type } = await this.logIn(account, stored.secret, signal);
          this.confirm(account, session, type);
          return session;
        } catch (error) {
          if (signal?.aborted) throw error;
          this.reject(account, error);
          if (account.lastError?.reason === "network") throw error;
          return null;
        }
      },
      signal,
    );
  }

  /**
   * A provider answered strangely while this login was in use: forget it, so the next download
   * logs in again instead of repeating the answer with a session that may have gone stale.
   */
  async invalidate(providerId: string, session: ProviderAccount): Promise<void> {
    const account = this.accounts.get(providerId);
    if (!account) return;
    await this.exclusive(account, async () => {
      // Somebody already logged in again: that one is fresh.
      if (account.session === session) account.session = null;
    });
  }

  /** Whether the next download of this provider would use its account. */
  isUsed(providerId: string): boolean {
    const account = this.accounts.get(providerId);
    return !!account?.stored && this.usable(account);
  }

  /** Whether a partial file may be worth keeping for this provider's account. */
  canResume(providerId: string): boolean {
    const account = this.accounts.get(providerId);
    return (
      this.isUsed(providerId) &&
      account?.stored?.resume !== "rejected" &&
      account?.provider.capabilities.account?.resumable === true
    );
  }

  /** A continued download was completed (`true`) or refused by the server (`false`). */
  async recordResume(providerId: string, worked: boolean): Promise<void> {
    const account = this.accounts.get(providerId);
    if (!account) return;
    await this.exclusive(account, async () => {
      // One refusal after a success says more about that file than about the account.
      if (worked) await this.setResume(account, "verified");
      else if (account.stored?.resume === "unverified") await this.setResume(account, "rejected");
    });
  }

  // --- internals ---

  private async logIn(account: Account, secret: StoredAccount["secret"], signal?: AbortSignal) {
    const session = await account.login.login(secret, signal);
    const type = await account.login.check(session, signal);
    if (!type)
      throw new AccountError("session-rejected", "the provider does not accept its own login");
    return { session, type };
  }

  private confirm(account: Account, session: ProviderAccount, type: "free" | "premium"): void {
    Object.assign(account, {
      session,
      type,
      state: "logged-in",
      lastError: null,
      checkedAt: Date.now(),
      retryAt: 0,
    } satisfies Partial<Account>);
  }

  private reject(account: Account, error: unknown): void {
    const reason: DownloadAccountErrorReason =
      error instanceof AccountError
        ? error.reason
        : toNetworkError(error).reason === "network"
          ? "network"
          : "provider-error";
    const message = error instanceof AccountError ? error.message : toNetworkError(error).message;
    const final = error instanceof AccountError && reason !== "provider-error";
    if (reason !== "network") account.session = null;
    account.state = reason === "invalid-credentials" ? "invalid-credentials" : "error";
    account.lastError = { reason, message, at: new Date().toISOString() };
    // Refused for good: only the operator (set / test) opens it again.
    account.retryAt = final
      ? Number.POSITIVE_INFINITY
      : reason === "network"
        ? 0
        : Date.now() + RETRY_AFTER_MS;
    this.logger.warn(`${account.provider.name} login failed: ${reason}`);
  }

  private usable(account: Account): boolean {
    return account.retryAt <= Date.now();
  }

  private async setResume(account: Account, resume: StoredAccount["resume"]): Promise<void> {
    if (!account.stored || account.stored.resume === resume) return;
    account.stored = { ...account.stored, resume };
    await this.store.write(account.provider.id, account.stored);
  }

  /**
   * One at a time per account. A caller whose `signal` aborts stops waiting for its turn at once
   * (a pause or cancel must not stall behind another item's login) and never runs.
   */
  private exclusive<T>(account: Account, run: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const result = account.tail.then(() => {
      signal?.throwIfAborted();
      return run();
    });
    account.tail = result.catch(() => undefined);
    if (!signal) return result;
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => reject(signal.reason);
      if (signal.aborted) return onAbort();
      signal.addEventListener("abort", onAbort, { once: true });
      result.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
    });
  }

  private owned(providerId: string): Account {
    if (!isPrimaryInstance())
      throw new DownloadConflictError("Downloads are managed by the primary ZibbyOS instance");
    const account = this.accounts.get(providerId);
    if (!account) throw new DownloadNotFoundError(`Provider "${providerId}" has no accounts`);
    return account;
  }

  private statusOf(account: Account): DownloadAccountStatus {
    return {
      providerId: account.provider.id,
      providerName: account.provider.name,
      state: account.state,
      accountType: account.type,
      mode: account.stored && this.usable(account) ? "account" : "anonymous",
      lastError: account.lastError,
      checkedAt: account.checkedAt === null ? null : new Date(account.checkedAt).toISOString(),
      resume: account.stored?.resume ?? "unverified",
    };
  }
}
