import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import { DownloadError } from "./download-error";
import {
  DownloadHttp,
  type DownloadTransport,
  assertAllowedUrl,
  httpsTransport,
  toNetworkError,
} from "./download-http";
import { WebshareProvider } from "./providers/webshare.provider";

const never: DownloadTransport = () => {
  throw new Error("must not connect");
};
const hosts = new WebshareProvider(new DownloadHttp(never)).capabilities.transferHosts;
const reason = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e: unknown) => (e instanceof DownloadError ? e.reason : `other: ${String(e)}`),
  );

describe("DownloadHttp guards", () => {
  it.each([
    "http://free.1.dl.wsfiles.cz/x",
    "https://free.1.dl.wsfiles.cz.evil.com/x",
    "https://evil.com/free.1.dl.wsfiles.cz",
    "https://xfree.1.dl.wsfiles.cz/x",
    "https://free.1.dl.wsfiles.cz:8443/x",
    "https://u:p@free.1.dl.wsfiles.cz/x",
    "https://127.0.0.1/x",
    "https://[::1]/x",
    "https://localhost/x",
    "file:///etc/passwd",
    "nonsense",
  ])("refuses %s before connecting", async (url) => {
    expect(await reason(new DownloadHttp(never).get(url, { hosts }))).toBe("host-not-allowed");
  });

  it("allows the measured transfer hosts", () => {
    for (const host of ["free.1.dl.webshare.cz", "free.23.dl.wsfiles.cz"])
      expect(assertAllowedUrl(`https://${host}/a`, hosts).hostname).toBe(host);
  });

  it("refuses local hosts even when a pattern matches them", () => {
    for (const host of ["127.0.0.1", "localhost", "nas.local"])
      expect(() => assertAllowedUrl(`https://${host}/`, [/.*/])).toThrow(/allow-list/);
  });

  it("refuses an allowed host that resolves to a private address (real HTTPS transport)", async () => {
    for (const address of ["10.0.0.5", "127.0.0.1", "169.254.169.254"]) {
      const http = new DownloadHttp(
        httpsTransport((_host, _options, cb) => cb(null, [{ address, family: 4 }])),
      );
      expect(await reason(http.get("https://free.1.dl.wsfiles.cz/x", { hosts }))).toBe(
        "host-not-allowed",
      );
    }
  });

  it("caps an API reply and refuses anything but a 200", async () => {
    const answering = (status: number, body: Readable) =>
      new DownloadHttp(async () => ({ status, headers: {}, body }));
    const big = Readable.from([Buffer.alloc(3 * 1024 * 1024)]);
    const form = { hosts: [/^a\.example$/] };
    expect(await reason(answering(200, big).postForm("https://a.example/", {}, form))).toBe(
      "provider-error",
    );
    const moved = answering(302, Readable.from([Buffer.from("x")]));
    expect(await reason(moved.postForm("https://a.example/", {}, form))).toBe("provider-error");
  });
});

describe("toNetworkError", () => {
  it("keeps the error code, else the trimmed message", () => {
    expect(toNetworkError(Object.assign(new Error("x"), { code: "ECONNRESET" })).message).toBe(
      "connection failed (ECONNRESET)",
    );
    expect(toNetworkError(new Error(" connection timed out ")).message).toBe(
      "connection failed (connection timed out)",
    );
    expect(toNetworkError(new Error("failed https://cdn.example/f?token=SECRET now")).message).toBe(
      "connection failed (failed <url> now)",
    );
    expect(toNetworkError(new Error("a".repeat(300))).message).toBe(
      `connection failed (${"a".repeat(120)})`,
    );
  });
});
