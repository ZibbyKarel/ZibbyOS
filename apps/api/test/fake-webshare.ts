import { createHash } from "node:crypto";
import {
  type IncomingMessage,
  type Server,
  type ServerResponse,
  createServer,
  request,
} from "node:http";
import type { AddressInfo } from "node:net";
import type { DownloadTransport } from "../src/downloads/download-http";
import { md5Crypt } from "../src/downloads/md5-crypt";

export interface FakeFile {
  name: string;
  body: Buffer;
  /** `file_info` fields overriding the derived ones. */
  info?: Record<string, string>;
  /** `file_link` answers with this error code. */
  linkError?: string;
  /** Link returned instead of the real one. */
  link?: string;
  /**
   * How the transfer behaves: `hold` sends half and waits for {@link FakeWebshare.release},
   * `wrong-size` announces one byte less, `cut` drops the connection halfway.
   */
  transfer?: "ok" | "hold" | "redirect" | "html" | "wrong-size" | "cut";
}

const escapeXml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const xml = (fields: Record<string, string>) =>
  Object.entries(fields)
    .map(([k, v]) => `<${k}>${escapeXml(v)}</${k}>`)
    .join("");

/**
 * A local stand-in for webshare.cz: the API, the transfer hosts and the 2-slots-per-IP rule.
 * Reachable only through {@link transport}, which tests inject in place of the HTTPS one; the
 * production URL checks run before it and see the real host names.
 */
export class FakeWebshare {
  readonly files = new Map<string, FakeFile>();
  /** Slots held by "another program on the same IP". */
  foreignSlots = 0;
  /** Delay between the end of a transfer and its slot becoming free. */
  releaseDelayMs = 0;
  /** `<api name>` or `get <ident>` per request, in order. */
  readonly log: string[] = [];
  readonly ranges: (string | undefined)[] = [];
  /** Runs while an API call is being answered. */
  onApi: (api: string) => Promise<unknown> | void = () => undefined;
  /** The one account: {@link addUser}. */
  private user: { name: string; digest: string; vip: boolean } | null = null;
  private readonly tokens = new Set<string>();
  /** `login` refuses with this code although the digest is right. */
  loginError: string | null = null;
  /** New tokens are dead on arrival. */
  rejectTokens = false;
  /** API calls that carried a live token. */
  readonly authed: string[] = [];
  /**
   * Answer to a Range request: `serve` a 206, `redirect` (what anonymous mode does live), `ignore` it
   * with a 200, a 206 with the bytes of a `wrong` offset,
   * `busy` with a 503, or `busy-once` with a 503 to the next Range request only.
   */
  range: "serve" | "redirect" | "ignore" | "wrong" | "busy" | "busy-once" = "serve";
  running = 0;
  peak = 0;
  private slots = 0;
  private readonly held = new Map<string, () => void>();
  private server!: Server;

  async listen(): Promise<this> {
    this.server = createServer((req, res) => void this.handle(req, res));
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    return this;
  }

  async close(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise((resolve) => this.server.close(resolve));
  }

  add(ident: string, file: Partial<FakeFile> = {}): string {
    this.files.set(ident, { name: `${ident}.bin`, body: Buffer.alloc(64_000, ident), ...file });
    return `https://webshare.cz/file/${ident}/`;
  }

  /** Let a `hold` transfer finish. */
  release(ident: string): void {
    this.held.get(ident)?.();
    this.held.delete(ident);
  }

  addUser(name: string, password: string, vip = false): void {
    const digest = createHash("sha1").update(md5Crypt(password, "AbCd1234")).digest("hex");
    this.user = { name, digest, vip };
  }

  /** All logins end, as after a long time. */
  expireTokens(): void {
    this.tokens.clear();
  }

  count(entry: string): number {
    return this.log.filter((l) => l === entry).length;
  }

  readonly transport: DownloadTransport = (url, { method, headers, body, signal }) =>
    new Promise((resolve, reject) => {
      const req = request(
        {
          host: "127.0.0.1",
          port: (this.server.address() as AddressInfo).port,
          path: url.pathname + url.search,
          method,
          headers: { ...headers, host: url.host },
          agent: false,
          signal,
        },
        (res) => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: res }),
      );
      req.on("error", reject);
      req.end(body);
    });

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://fake");
    if (req.headers.host !== "webshare.cz") return this.sendFile(url.pathname.slice(1), req, res);
    let raw = "";
    for await (const chunk of req) raw += String(chunk);
    const form = new URLSearchParams(raw);
    const api = url.pathname.split("/")[2] ?? "";
    this.log.push(api);
    await this.onApi(api);
    res.setHeader("content-type", "text/xml; charset=UTF-8");
    res.end(
      `<?xml version="1.0" encoding="UTF-8"?>\n<response>${this.api(api, form)}</response>\n`,
    );
  }

  private api(api: string, form: URLSearchParams): string {
    const fatal = (code: string) => xml({ status: "FATAL", code, message: "no" });
    const ident = form.get("ident") ?? "";
    const live = this.tokens.has(form.get("wst") ?? "");
    if (live) this.authed.push(api);
    if (api === "salt")
      return form.get("username_or_email") === this.user?.name
        ? xml({ status: "OK", salt: "AbCd1234" })
        : fatal("SALT_FATAL_1");
    if (api === "login") {
      if (this.loginError) return fatal(this.loginError);
      if (form.get("password") !== this.user?.digest) return fatal("LOGIN_FATAL_1");
      const token = `token-${this.count("login")}-abcdef`;
      if (!this.rejectTokens) this.tokens.add(token);
      return xml({ status: "OK", token });
    }
    if (api === "user_data")
      return live
        ? xml({ status: "OK", username: this.user?.name ?? "", vip: this.user?.vip ? "1" : "0" })
        : fatal("GET_USER_DATA_1");
    if (api === "search") {
      const hits = [...this.files].filter(([, f]) => f.name.includes(form.get("what") ?? ""));
      return (
        xml({ status: "OK", total: String(hits.length) }) +
        hits
          .map(
            ([id, f]) =>
              `<file>${xml({ ident: id, name: f.name, size: String(f.body.length), password: "0", ...f.info })}</file>`,
          )
          .join("")
      );
    }
    const file = this.files.get(ident);
    if (api === "file_info") {
      if (!file) return fatal("FILE_INFO_FATAL_1");
      return xml({
        status: "OK",
        name: file.name,
        size: String(file.body.length),
        password: "0",
        removed: "0",
        ...file.info,
      });
    }
    if (!file) return fatal("FILE_LINK_FATAL_1");
    if (file.linkError) return fatal(file.linkError);
    if (this.slots + this.foreignSlots >= 2) return fatal("FILE_LINK_FATAL_5");
    return xml({ status: "OK", link: file.link ?? `https://free.7.dl.wsfiles.cz/${ident}` });
  }

  private sendFile(ident: string, req: IncomingMessage, res: ServerResponse): void {
    const file = this.files.get(ident) as FakeFile;
    this.log.push(`get ${ident}`);
    this.ranges.push(req.headers.range);
    if (req.headers.range && (this.range === "busy" || this.range === "busy-once")) {
      if (this.range === "busy-once") this.range = "serve";
      res.writeHead(503, { "content-length": 0 });
      return void res.end();
    }
    const mode =
      req.headers.range && this.range === "redirect" ? "redirect" : (file.transfer ?? "ok");
    if (mode === "redirect") {
      res.writeHead(302, { location: "https://webshare.cz/error" });
      return void res.end();
    }
    if (mode === "html") {
      const page = "<html>error</html>";
      res.writeHead(200, { "content-type": "text/html", "content-length": page.length });
      return void res.end(page);
    }
    this.slots += 1;
    this.running += 1;
    this.peak = Math.max(this.peak, this.running);
    res.on("close", () => {
      this.running -= 1;
      setTimeout(() => (this.slots -= 1), this.releaseDelayMs);
    });
    const asked = Number(/^bytes=(\d+)-$/.exec(req.headers.range ?? "")?.[1] ?? 0);
    const offset = this.range === "ignore" ? 0 : asked;
    // Right length, wrong place: only the Content-Range gives it away.
    const shift = this.range === "wrong" ? 1 : 0;
    const body = file.body.subarray(
      offset - Math.min(shift, offset),
      file.body.length - (offset ? shift : 0),
    );
    res.writeHead(offset > 0 ? 206 : 200, {
      "content-type": "application/octet-stream",
      "accept-ranges": "bytes",
      "content-length": body.length - (mode === "wrong-size" ? 1 : 0),
      ...(offset > 0
        ? {
            "content-range": `bytes ${offset - shift}-${file.body.length - 1 - shift}/${file.body.length}`,
          }
        : {}),
    });
    if (mode === "wrong-size") return void res.end(body.subarray(1));
    if (mode === "ok") return void res.end(body);
    const half = Math.floor(body.length / 2);
    res.write(body.subarray(0, half), () => {
      // Give the client time to take the first half before the connection drops.
      if (mode === "cut") setTimeout(() => res.destroy(), 30);
      else this.held.set(ident, () => res.end(body.subarray(half)));
    });
  }
}
