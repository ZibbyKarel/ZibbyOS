import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import {
  CHECKSUMS_ASSET_URL,
  CHECKSUMS_URL,
  SHA256SUMS_URL,
  WEB_PAGE_URL,
  directSite,
} from "../../test/fake-direct";
import { type FakeReply, fakeSite } from "../../test/fake-fastshare";
import { DownloadError } from "./download-error";
import { sanitizeFileName } from "./destination";
import { DownloadHttp, httpsTransport } from "./download-http";
import { dispositionName, openRemoteFile, streamName, urlFileName } from "./remote-file";

const hosts = [/^.+$/];
const START = "https://a.example/start";
const open = (site: ReturnType<typeof fakeSite>, url = START) =>
  openRemoteFile(new DownloadHttp(site.transport), url, hosts);
const answer = (reply: FakeReply) => open(fakeSite(() => reply));
const redirect = (location: string): FakeReply => ({ status: 302, headers: { location } });
const badResponse = { kind: "failed", reason: "bad-response", retryable: false };

describe("openRemoteFile", () => {
  it("follows relative and absolute redirects with a ranged request and no cookies", async () => {
    const site = fakeSite((url) => {
      if (url.pathname === "/start")
        return { status: 302, headers: { location: "/next", "set-cookie": ["s=1; path=/"] } };
      if (url.pathname === "/next") return redirect("https://b.example/file?sig=1");
      return {
        status: 206,
        headers: {
          "content-range": "bytes 0-0/1856",
          "content-length": "1",
          "content-disposition": "attachment; filename=a.txt",
        },
      };
    });
    expect(await open(site)).toEqual({
      kind: "remote",
      url: "https://b.example/file?sig=1",
      size: 1856,
      resumable: true,
      disposition: "attachment; filename=a.txt",
    });
    expect(site.requests.map((r) => r.url)).toEqual([
      START,
      "https://a.example/next",
      "https://b.example/file?sig=1",
    ]);
    for (const { headers } of site.requests) {
      expect(headers).toMatchObject({ range: "bytes=0-0", "accept-encoding": "identity" });
      expect(headers).not.toHaveProperty("cookie");
    }
  });

  it("reads the replies seen on real servers", async () => {
    expect(await open(directSite(), CHECKSUMS_URL)).toMatchObject({
      url: CHECKSUMS_ASSET_URL,
      size: 1856,
      resumable: true,
    });
    expect(await open(directSite(), SHA256SUMS_URL)).toMatchObject({ size: 302, resumable: true });
    expect(await open(directSite(), WEB_PAGE_URL)).toMatchObject(badResponse);
  });

  it("a server that ignores the range gives its Content-Length and no resume", async () => {
    expect(await answer({ headers: { "content-length": "5" } })).toMatchObject({
      size: 5,
      resumable: false,
      disposition: null,
    });
  });

  it("follows 5 redirects, not a 6th", async () => {
    const chain = (length: number) =>
      fakeSite((url) => {
        const n = Number(url.searchParams.get("n"));
        return n < length ? redirect(`/r?n=${n + 1}`) : { headers: { "content-length": "5" } };
      });
    expect(await open(chain(5))).toMatchObject({ kind: "remote", size: 5 });
    const tooLong = chain(6);
    expect(await open(tooLong)).toMatchObject(badResponse);
    expect(tooLong.requests).toHaveLength(6);
  });

  it.each([
    "http://a.example/x",
    "https://127.0.0.1/x",
    "https://nas.local/x",
    "https://a.example:8443/x",
    "https://u:p@a.example/x",
  ])("refuses a redirect to %s without connecting", async (target) => {
    const site = fakeSite(() => redirect(target));
    const error: unknown = await open(site).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DownloadError);
    expect(error).toMatchObject({ reason: "host-not-allowed" });
    expect(site.requests.map((r) => r.url)).toEqual([START]);
  });

  it("refuses a name that resolves to a private address (real HTTPS transport)", async () => {
    const http = new DownloadHttp(
      httpsTransport((_host, _options, cb) => cb(null, [{ address: "10.0.0.5", family: 4 }])),
    );
    await expect(openRemoteFile(http, START, hosts)).rejects.toMatchObject({
      reason: "host-not-allowed",
    });
  });

  it.each(["text/html; charset=utf-8", "application/xhtml+xml"])(
    "refuses a web page (%s)",
    async (type) => {
      const headers = { "content-type": type, "content-length": "5" };
      expect(await answer({ headers })).toEqual({
        ...badResponse,
        message: "the server sent a web page instead of a file",
      });
    },
  );

  it.each<FakeReply>([
    {},
    { headers: { "content-length": "nonsense" } },
    // The length of a partial reply is not the size of the file.
    { status: 206, headers: { "content-length": "1" } },
    { status: 206, headers: { "content-length": "1", "content-range": "bytes 0-0/*" } },
  ])("refuses a reply without a size: %j", async (reply) => {
    expect(await answer(reply)).toEqual({
      ...badResponse,
      message: "the server did not announce a size",
    });
  });

  it("refuses a compressed reply", async () => {
    const headers = { "content-encoding": "gzip", "content-length": "5" };
    expect(await answer({ headers })).toMatchObject(badResponse);
  });

  it.each([
    [404, "not-found", false],
    [410, "not-found", false],
    [401, "not-public", false],
    [403, "not-public", false],
    [429, "provider-error", true],
    [503, "provider-error", true],
    [418, "bad-response", false],
    [304, "bad-response", false],
    [302, "bad-response", false], // no Location
    [416, "bad-response", false], // no size
  ])("HTTP %i -> %s", async (status, reason, retryable) => {
    // Error pages are HTML: the status decides, not the type.
    const headers = { "content-type": "text/html", "content-length": "5" };
    expect(await answer({ status, headers })).toMatchObject({ kind: "failed", reason, retryable });
  });

  it("an empty file answers a range with 416", async () => {
    const reply = { status: 416, headers: { "content-range": "bytes */0" } };
    expect(await answer(reply)).toMatchObject({ kind: "remote", size: 0, resumable: false });
  });

  it("destroys every body unread", async () => {
    const replies: FakeReply[] = [
      redirect("/next"),
      { headers: { "content-length": "5" } },
      { headers: { "content-type": "text/html" } },
      { status: 404 },
      redirect("http://a.example/x"),
    ];
    for (const last of replies.slice(1)) {
      const bodies: Readable[] = [];
      const http = new DownloadHttp(async (url) => {
        const { status = 200, headers = {} } =
          url.pathname === "/start" ? (replies[0] as FakeReply) : last;
        const body = new Readable({ read: () => undefined });
        bodies.push(body);
        return { status, headers, body };
      });
      await openRemoteFile(http, START, hosts).catch(() => undefined);
      expect(bodies.map((b) => b.destroyed)).toEqual([true, true]);
    }
  });

  it("stops when the caller aborts", async () => {
    const abort = new AbortController();
    const http = new DownloadHttp(
      (_url, { signal }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new Error("aborted")));
          abort.abort();
        }),
    );
    await expect(openRemoteFile(http, START, hosts, abort.signal)).rejects.toMatchObject({
      reason: "network",
    });
  });
});

describe("names", () => {
  it.each([
    ["attachment; filename=a.txt", "a.txt"],
    ['attachment; filename="a b.iso"', "a b.iso"],
    ['attachment; filename="a;b.iso"; size=3', "a;b.iso"],
    [String.raw`attachment; filename="a \"b\".iso"`, 'a "b".iso'],
    // Node hands headers over as latin1: raw UTF-8 bytes are decoded, real latin1 is kept.
    [`attachment; filename="${Buffer.from("Příklad.zip").toString("latin1")}"`, "Příklad.zip"],
    ['attachment; filename="caf\u00e9.zip"', "caf\u00e9.zip"],
    [`attachment; filename="x.zip"; filename*=UTF-8''P%C5%99%C3%ADklad.zip`, "Příklad.zip"],
    [`attachment; filename*=UTF-8''%zz.zip; filename="x.zip"`, "x.zip"],
    ["attachment", null],
    ['attachment; filename=""', null],
    [null, null],
  ])("dispositionName(%s) -> %s", (header, name) => expect(dispositionName(header)).toBe(name));

  it.each([
    ["https://a.example/x/P%C5%99%20b.zip?sig=1", "Př b.zip"],
    ["https://a.example/", "a.example"],
    ["https://a.example/x/%zz.zip", "%zz.zip"],
  ])("urlFileName(%s) -> %s", (url, name) => expect(urlFileName(url)).toBe(name));

  it.each([
    ["a.avi", 1080, "a [1080p].mp4"],
    ["Film v2.0", 720, "Film v2.0 [720p].mp4"],
  ])("streamName(%s, %i) -> %s", (title, height, name) =>
    expect(streamName(title, height)).toBe(name),
  );

  it("keeps the quality marker of a long stream name through sanitising", () => {
    for (const title of ["a".repeat(250), "á".repeat(200) + ".mkv"])
      expect(sanitizeFileName(streamName(title, 1080))).toMatch(/ \[1080p\]\.mp4$/);
  });
});
