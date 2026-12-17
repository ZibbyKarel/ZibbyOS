import { createHash } from "node:crypto";
import type { DownloadSearchHit } from "@zibby/contracts";
import { AccountError } from "../accounts/account-error";
import { DownloadError } from "../download-error";
import type { DownloadHttp } from "../download-http";
import { capRemoteName } from "../remote-name";
import { md5Crypt } from "../md5-crypt";
import { type XmlNode, childText, parseXml } from "../xml";
import type {
  DownloadProvider,
  ProbeResult,
  ProviderAccount,
  ProviderCapabilities,
  ProviderFailure,
  ProviderLogin,
  ResolveResult,
} from "./provider";

/** Every host a file link may carry. */
const WEBSHARE_LINK_HOSTS = ["webshare.cz", "www.webshare.cz"] as const;
const API_HOSTS = [/^webshare\.cz$/];
const IDENT = /^[A-Za-z0-9]{1,64}$/;
const TEMPORARY_WAIT_MS = 5 * 60_000;
const SEARCH_LIMIT = "50";

const failed = (
  reason: ProviderFailure["reason"],
  message: string,
  retryable = false,
): ProviderFailure => ({ kind: "failed", reason, message, retryable });

/** The file ident of `https://webshare.cz/file/<ident>/…` or `https://webshare.cz/#/file/<ident>/…`. */
export function webshareIdent(url: URL): string | null {
  if (
    url.protocol !== "https:" ||
    !(WEBSHARE_LINK_HOSTS as readonly string[]).includes(url.hostname)
  )
    return null;
  const path = url.hash.startsWith("#/") ? url.hash.slice(1) : url.pathname;
  const [, file, ident] = path.split("/");
  return file === "file" && ident !== undefined && IDENT.test(ident) ? ident : null;
}

function parseSize(raw: string | undefined): number | null {
  const size = raw && /^\d{1,15}$/.test(raw) ? Number(raw) : null;
  return size !== null && Number.isSafeInteger(size) ? size : null;
}

const tokenOf = (account: ProviderAccount) => ({ wst: account.credentials.wst ?? "" });

/**
 * A refused `salt` or `login`. An unknown code counts as wrong credentials too: that stops further
 * logins until the operator acts, instead of repeating them.
 */
function refused(code: string | undefined): AccountError {
  return code === "LOGIN_FATAL_2" || code === "LOGIN_FATAL_3"
    ? new AccountError("account-disabled", "Webshare does not let this account log in")
    : new AccountError("invalid-credentials", "Webshare refused the user name or password");
}

/**
 * Webshare.cz through its official API (https://webshare.cz/apidoc/), anonymously or with an account.
 * Anonymous limits measured 2026-12-16: 2 parallel downloads per IP, a slot frees ~1.5 s after a transfer
 * ends, and a Range request ends in an HTML error page although the server advertises ranges.
 */
export class WebshareProvider implements DownloadProvider {
  readonly id = "webshare";
  readonly name = "Webshare";
  readonly linkHosts = WEBSHARE_LINK_HOSTS;
  readonly capabilities: ProviderCapabilities = {
    anonymous: { maxParallel: 2, resumable: false },
    // Not measured: a free account gets the anonymous slot limit, and a resume counts only once it
    // worked (`DownloadAccountStatus.resume`). Any subdomain of the download zone, since accounts
    // may be served from other machines than `free.N`.
    account: {
      maxParallel: 2,
      resumable: true,
      transferHosts: [/^[a-z]{2,10}\.\d+\.dl\.(webshare|wsfiles)\.cz$/],
    },
    transferHosts: [/^free\.\d+\.dl\.(webshare|wsfiles)\.cz$/],
    slotReleaseMs: 2_000,
  };

  constructor(private readonly http: DownloadHttp) {}

  matches(url: URL): boolean {
    return webshareIdent(url) !== null;
  }

  canonicalKey(url: URL): string | null {
    return webshareIdent(url);
  }

  async probe(url: string, signal?: AbortSignal): Promise<ProbeResult> {
    const reply = await this.call("file_info", { ident: this.ident(url) }, signal);
    const code = childText(reply, "code");
    if (childText(reply, "status") !== "OK") {
      if (code === "FILE_INFO_FATAL_1") return failed("not-found", "the file does not exist");
      if (code === "FILE_INFO_FATAL_2") return this.passwordProtected();
      if (code === "FILE_INFO_FATAL_3") return failed("not-public", "the file is not public");
      return this.unknownFailure(code);
    }
    if (childText(reply, "removed") === "1") return failed("not-found", "the file was removed");
    if (childText(reply, "password") === "1") return this.passwordProtected();
    const size = parseSize(childText(reply, "size"));
    if (size === null) return failed("provider-error", "the provider sent no valid size", true);
    return { kind: "file", name: capRemoteName(childText(reply, "name") ?? ""), size };
  }

  async resolve(
    url: string,
    account?: ProviderAccount,
    signal?: AbortSignal,
  ): Promise<ResolveResult> {
    const reply = await this.call(
      "file_link",
      {
        ident: this.ident(url),
        download_type: "file_download",
        force_https: "1",
        ...(account ? tokenOf(account) : {}),
      },
      signal,
    );
    const link = childText(reply, "link");
    if (childText(reply, "status") === "OK" && link)
      return {
        kind: "ready",
        url: link,
        headers: {},
        resumable: (account && this.capabilities.account?.resumable) ?? false,
      };
    const code = childText(reply, "code");
    switch (code) {
      case "FILE_LINK_FATAL_1":
        return failed("not-found", "the file does not exist");
      case "FILE_LINK_FATAL_3":
        return this.passwordProtected();
      case "FILE_LINK_FATAL_4":
        return {
          kind: "wait",
          until: new Date(Date.now() + TEMPORARY_WAIT_MS),
          reason: "temporarily-unavailable",
          message: "the file is temporarily unavailable",
        };
      case "FILE_LINK_FATAL_5":
        return {
          kind: "wait",
          until: null,
          reason: "slots",
          message: "all free download slots are taken",
        };
      case "FILE_LINK_FATAL_6":
        return failed("not-public", "the file is not public");
      default:
        return this.unknownFailure(code);
    }
  }

  async search(query: string, signal?: AbortSignal): Promise<DownloadSearchHit[]> {
    const reply = await this.call("search", { what: query, limit: SEARCH_LIMIT }, signal);
    if (childText(reply, "status") !== "OK")
      throw new DownloadError("provider-error", "the search failed", true);
    return reply.children
      .filter((c) => c.name === "file")
      .flatMap((file) => {
        const ident = childText(file, "ident");
        if (!ident || !IDENT.test(ident)) return [];
        return [
          {
            url: `https://webshare.cz/file/${ident}/`,
            name: capRemoteName(childText(file, "name") ?? ""),
            size: parseSize(childText(file, "size")),
            passwordProtected: childText(file, "password") === "1",
          },
        ];
      });
  }

  /**
   * The documented login: `salt`, then `login` with SHA1(MD5_CRYPT(password, salt)). Only that
   * digest is stored. The API documentation names no parameter for the token; `wst` is what its
   * "WST" is sent as.
   */
  readonly login: ProviderLogin = {
    prepare: async (username, password) => {
      const reply = await this.call("salt", { username_or_email: username });
      if (childText(reply, "status") !== "OK") throw refused(childText(reply, "code"));
      const salt = childText(reply, "salt") ?? "";
      if (!/^[./0-9A-Za-z]{1,16}$/.test(salt))
        throw new AccountError("provider-error", "Webshare sent an unusable password salt");
      const digest = createHash("sha1").update(md5Crypt(password, salt)).digest("hex");
      return { username, digest };
    },

    login: async ({ username = "", digest = "" }, signal) => {
      const reply = await this.call(
        "login",
        { username_or_email: username, password: digest, keep_logged_in: "0" },
        signal,
      );
      if (childText(reply, "status") !== "OK") throw refused(childText(reply, "code"));
      const wst = childText(reply, "token") ?? "";
      if (!/^[\w.~+/=-]{8,512}$/.test(wst))
        throw new AccountError("provider-error", "Webshare sent no usable login token");
      return { id: this.id, credentials: { wst } };
    },

    check: async (account, signal) => {
      const reply = await this.call("user_data", tokenOf(account), signal);
      if (childText(reply, "status") === "OK")
        return childText(reply, "vip") === "1" ? "premium" : "free";
      if (childText(reply, "code") === "GET_USER_DATA_1") return null;
      throw new AccountError("provider-error", "Webshare did not tell the account status");
    },
  };

  private ident(url: string): string {
    const ident = URL.canParse(url) ? webshareIdent(new URL(url)) : null;
    if (!ident) throw new DownloadError("not-found", "not a Webshare file address", false);
    return ident;
  }

  private passwordProtected(): ProviderFailure {
    return failed("password-protected", "password-protected files are not supported");
  }

  private unknownFailure(code: string | undefined): ProviderFailure {
    const shown = code && /^[A-Z0-9_]{1,60}$/.test(code) ? ` (${code})` : "";
    return failed("provider-error", `unexpected provider reply${shown}`, true);
  }

  private async call(
    name: "search" | "file_info" | "file_link" | "salt" | "login" | "user_data",
    form: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<XmlNode> {
    const text = await this.http.postForm(`https://webshare.cz/api/${name}/`, form, {
      hosts: API_HOSTS,
      headers: { accept: "text/xml; charset=UTF-8" },
      ...(signal ? { signal } : {}),
    });
    try {
      const root = parseXml(text);
      if (root.name === "response") return root;
    } catch {
      // Not XML: reported below.
    }
    throw new DownloadError("provider-error", "the provider sent an unreadable reply", true);
  }
}
