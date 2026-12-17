import { describe, expect, it } from "vitest";
import {
  CAPTCHA,
  type FakeReply,
  PARALLEL_LIMIT,
  fakeSite,
  filePage,
  scriptRedirect,
  searchPage,
  searchResults,
} from "../../../test/fake-fastshare";
import { DownloadHttp } from "../download-http";
import { FastshareProvider, fastshareFile, parseRoundedSize } from "./fastshare.provider";

const URL_A = "https://fastshare.cloud/35/a-b.tgz";
const DATA = "https://data3.fastshare.cloud/download_free.php?h=c715";
const page = filePage("35", "A B.tgz");

/** A provider whose file page and `/free/` answer are given. */
function provider(file: FakeReply, free: FakeReply = {}) {
  const site = fakeSite((_url, req) => (req.method === "POST" ? free : file));
  return { provider: new FastshareProvider(new DownloadHttp(site.transport)), site };
}

describe("FastshareProvider", () => {
  it("recognises file addresses on every domain and normalises them to the current one", () => {
    const of = (url: string) => fastshareFile(new URL(url));
    expect(of(URL_A)).toEqual({ page: URL_A, id: "35" });
    expect(of("https://fastshare.cz/35/a-b.tgz")?.page).toBe(URL_A);
    expect(of("https://www.fastshare.live/35")?.page).toBe("https://fastshare.cloud/35");
    const hex = "0123456789abcdef".repeat(2);
    expect(of(`https://fastshare.cloud/${hex}`)).toEqual({
      page: `https://fastshare.cloud/${hex}`,
      id: null,
    });
    for (const url of [
      "http://fastshare.cloud/35/a",
      "https://fastshare.cloud.evil.com/35/a",
      "https://evil.com/35/a",
      "https://fastshare.cloud/",
      "https://fastshare.cloud/debian/s",
      "https://fastshare.cloud/free/?u=35",
      "https://data3.fastshare.cloud/35/a",
    ])
      expect(of(url), url).toBeNull();
  });

  it("declares the hosts its links live on, and matches nothing else", () => {
    const { provider: fast } = provider({});
    expect(fast.linkHosts).toContain("fastshare.cloud");
    for (const host of fast.linkHosts)
      expect(fast.matches(new URL(`https://${host}/35/a`))).toBe(true);
    expect(fast.matches(new URL("https://evil.example/35/a"))).toBe(false);
  });

  it("probes the name; the size is unknown", async () => {
    expect(await provider({ body: page }).provider.probe(URL_A)).toEqual({
      kind: "file",
      name: "A B.tgz",
      size: null,
    });
  });

  it("resolves through the page's own form, with the page's cookies and a generic agent", async () => {
    const { provider: p, site } = provider(
      { body: page, headers: { "set-cookie": ["PHPSESSID=abc; path=/", "bad name=1", "lang=cs"] } },
      { status: 302, headers: { location: DATA } },
    );
    expect(await p.resolve(URL_A)).toEqual({
      kind: "ready",
      url: DATA,
      headers: {},
      resumable: false,
    });
    expect(site.requests.map((r) => `${r.method} ${r.url}`)).toEqual([
      `GET ${URL_A}`,
      "POST https://fastshare.cloud/free/?lang=cs&u=35&r=aHR0cHM6",
    ]);
    expect(site.requests[1]?.headers).toMatchObject({
      cookie: "PHPSESSID=abc; lang=cs",
      referer: URL_A,
      "user-agent": "Mozilla/5.0 (compatible; download-manager)",
    });
    // The next attempt starts with an empty jar.
    await p.resolve(URL_A);
    expect(site.requests[2]?.headers.cookie).toBeUndefined();
  });

  it.each([
    [
      "the parallel limit",
      { body: PARALLEL_LIMIT },
      { kind: "wait", until: null, reason: "slots" },
    ],
    [
      "full slots in words",
      { body: "<p>100% FREE slotů je plných</p>" },
      { kind: "wait", until: null, reason: "slots" },
    ],
    [
      "the evening peak",
      { body: scriptRedirect(`${URL_A}#fs-trial`) },
      { kind: "wait", reason: "temporarily-unavailable" },
    ],
    [
      "the evening peak as a redirect",
      { status: 302, headers: { location: "/35/a-b.tgz#fs-trial" } },
      { kind: "wait", reason: "temporarily-unavailable" },
    ],
    ["a captcha", { body: CAPTCHA }, { kind: "needs-operator", reason: "captcha" }],
    ["an unknown page", { body: "<h1>Novinka</h1>" }, { reason: "provider-changed" }],
    [
      "an unknown script",
      { body: `${PARALLEL_LIMIT}<script>x()</script>` },
      { reason: "provider-changed" },
    ],
    [
      "a redirect elsewhere",
      { status: 302, headers: { location: "https://evil.example/x" } },
      { kind: "failed", reason: "provider-changed", retryable: false },
    ],
    [
      "a look-alike data host",
      { status: 302, headers: { location: "https://data3.fastshare.cloud.evil.example/x" } },
      { reason: "provider-changed" },
    ],
    [
      "a data host over http",
      { status: 302, headers: { location: "http://fastshare.cloud/free-stahovani" } },
      { reason: "provider-changed" },
    ],
  ])("%s", async (_what, free, expected) => {
    expect(await provider({ body: page }, free).provider.resolve(URL_A)).toMatchObject(expected);
  });

  it("a captcha on the file page stops before the form is posted", async () => {
    const { provider: p, site } = provider({
      body: filePage("35", "a", `<img src="/securimage_show.php?1">`),
    });
    expect(await p.resolve(URL_A)).toMatchObject({ kind: "needs-operator", reason: "captcha" });
    expect(site.requests).toHaveLength(1);
  });

  it.each([
    ["a deleted file", { status: 410 }, "not-found", false],
    ["a busy site", { status: 503 }, "provider-error", true],
    [
      "a page without the form",
      { body: "<h1 class=video_title title=x>x</h1>" },
      "provider-changed",
      false,
    ],
    [
      "a page without a name",
      { body: page.replace("video_title", "t") },
      "provider-changed",
      false,
    ],
    ["a form for another file", { body: filePage("99", "x") }, "provider-changed", false],
    [
      "a second, different form",
      { body: page + "<form method=post action=/free/?u=35&x=1>" },
      "provider-changed",
      false,
    ],
    ["a redirected page", { status: 302, headers: { location: "/" } }, "provider-changed", false],
  ])("%s", async (_what, file, reason, retryable) => {
    expect(await provider(file).provider.probe(URL_A)).toMatchObject({
      kind: "failed",
      reason,
      retryable,
    });
  });

  it("searches with the page's token and keeps only its own links", async () => {
    const site = fakeSite((url) => ({
      body: url.pathname === "/test2.php" ? searchResults : searchPage,
    }));
    const hits = await new FastshareProvider(new DownloadHttp(site.transport)).search("a b");
    expect(hits).toEqual([
      {
        url: URL_A,
        name: "A & B tgz",
        size: 5_000_000,
        sizeApproximate: true,
        passwordProtected: false,
      },
      {
        url: "https://fastshare.cloud/36/c.avi",
        name: "C avi",
        size: 1_800_000_000,
        sizeApproximate: true,
        passwordProtected: false,
      },
    ]);
    expect(site.requests[0]?.url).toBe("https://fastshare.cloud/a%20b/s");
    expect(new URL(site.requests[1]?.url ?? "").searchParams.get("token")).toBe("cb33e410dc9b72ce");
  });

  it("reports a changed search page", async () => {
    await expect(provider({ body: "<p>" }).provider.search("x")).rejects.toMatchObject({
      reason: "provider-changed",
    });
  });

  it("parses rounded sizes strictly", () => {
    expect(["5MB", "389.4KB", "12 B", "5 parsecs", ""].map(parseRoundedSize)).toEqual([
      5_000_000,
      389_400,
      12,
      null,
      null,
    ]);
  });
});
