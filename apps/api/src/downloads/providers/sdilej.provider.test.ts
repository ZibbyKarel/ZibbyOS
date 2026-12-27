import { describe, expect, it } from "vitest";
import { type FakeReply, fakeSite } from "../../../test/fake-fastshare";
import {
  DATA_URL,
  FILE_URL,
  FREE_URL,
  GATE_URL,
  SEARCH_URL,
  busyBody,
  filePage,
  goneBody,
  missingPage,
  noResults,
  searchHit,
  searchPage,
  ubuntuResults,
} from "../../../test/fake-sdilej";
import { DownloadHttp } from "../download-http";
import { SdilejProvider } from "./sdilej.provider";

const redirect = (location: string): FakeReply => ({ status: 302, headers: { location } });

function provider(replies: Record<string, FakeReply>) {
  const site = fakeSite((url) => replies[url.href] ?? { status: 500 });
  return { sdilej: new SdilejProvider(new DownloadHttp(site.transport)), site };
}

/** The two redirects of a free download; `gate` is what fastshare.cz answers. */
const flow = (gate: FakeReply = redirect(DATA_URL), first: FakeReply = redirect(GATE_URL)) =>
  provider({ [FREE_URL]: first, [GATE_URL]: gate });

const changed = { kind: "failed", reason: "provider-changed", retryable: false };

describe("SdilejProvider", () => {
  it("takes file addresses only, keyed by the file id", () => {
    const { sdilej } = provider({});
    for (const url of [FILE_URL, "https://www.sdilej.cz/10471809"]) {
      expect(sdilej.matches(new URL(url)), url).toBe(true);
      expect(sdilej.canonicalKey(new URL(url))).toBe("10471809");
    }
    for (const url of [
      "http://sdilej.cz/10471809/x",
      "https://sdilej.cz.evil.com/10471809/x",
      "https://sdilej.cz/ubuntu/s",
      "https://sdilej.cz/free/index.php?id=1",
      "https://data7.sdilej.cz/10471809",
    ]) {
      expect(sdilej.matches(new URL(url)), url).toBe(false);
      expect(sdilej.canonicalKey(new URL(url))).toBeNull();
    }
    expect(sdilej.linkHosts).toEqual(["sdilej.cz", "www.sdilej.cz"]);
    for (const host of sdilej.linkHosts)
      expect(sdilej.matches(new URL(`https://${host}/1/x`))).toBe(true);
  });

  it("probes the exact name from the file page; the size is unknown", async () => {
    const { sdilej, site } = provider({ [FILE_URL]: { body: filePage } });
    expect(await sdilej.probe(FILE_URL.replace("sdilej", "www.sdilej"))).toEqual({
      kind: "file",
      name: "ubuntu-18.04.1-desktop-amd64.iso",
      size: null,
      approxSize: 2_000_000_000,
    });
    expect(site.requests.map((r) => r.url)).toEqual([FILE_URL]);
  });

  it.each([
    ["a soft 404", { body: missingPage }, "not-found", false],
    ["a 404", { status: 404 }, "not-found", false],
    ["a 503", { status: 503 }, "provider-error", true],
    [
      "a page without a name",
      { body: filePage.replace(/<h1.*<\/h1>/, "") },
      "provider-changed",
      false,
    ],
    [
      "a page offering another file",
      { body: filePage.replace("?id=10471809", "?id=1") },
      "provider-changed",
      false,
    ],
  ])("reports %s", async (_name, reply, reason, retryable) => {
    const { sdilej } = provider({ [FILE_URL]: reply });
    expect(await sdilej.probe(FILE_URL)).toMatchObject({ kind: "failed", reason, retryable });
  });

  it("resolves through both redirects without touching the data host", async () => {
    const { sdilej, site } = flow();
    expect(await sdilej.resolve(FILE_URL)).toEqual({
      kind: "ready",
      url: DATA_URL,
      headers: {},
      resumable: false,
    });
    expect(site.requests.map((r) => r.url)).toEqual([FREE_URL, GATE_URL]);
  });

  it("waits for the slot while another free download runs", async () => {
    expect(await flow({ body: busyBody }).sdilej.resolve(FILE_URL)).toMatchObject({
      kind: "wait",
      until: null,
      reason: "slots",
    });
  });

  it.each([
    [{ body: goneBody }, { kind: "failed", reason: "not-found", retryable: false }],
    [{ body: '<img src="/securimage_show.php">' }, { kind: "needs-operator", reason: "captcha" }],
    [{ body: "<html>new</html>" }, changed],
    [
      { body: busyBody.replace("sdilej.cz/free-stahovani", "evil.example/free-stahovani") },
      changed,
    ],
    [{ status: 503 }, { kind: "failed", reason: "provider-error", retryable: true }],
    [redirect("https://data7.sdilej.cz.evil.example/x"), changed],
    [redirect("http://data7.sdilej.cz/x"), changed],
  ])("reads the answer %j of the gate", async (gate, expected) => {
    expect(await flow(gate).sdilej.resolve(FILE_URL)).toMatchObject(expected);
  });

  it.each([
    "https://evil.example/free/?u=1",
    "http://fastshare.cz/free/?u=1",
    "https://fastshare.cz/other",
  ])("does not follow the first redirect to %s", async (target) => {
    const { sdilej, site } = flow(undefined, redirect(target));
    expect(await sdilej.resolve(FILE_URL)).toMatchObject(changed);
    expect(site.requests).toHaveLength(1);
  });

  it("searches with a plain GET and keeps only its own file links", async () => {
    const { sdilej, site } = provider({ [SEARCH_URL]: { body: ubuntuResults } });
    const hit = { sizeApproximate: true, passwordProtected: false };
    expect(await sdilej.search("ubuntu iso")).toEqual([
      { ...hit, url: FILE_URL, name: "ubuntu 18 04 1 desktop amd64 iso", size: 2_000_000_000 },
      {
        ...hit,
        url: "https://sdilej.cz/8066239/big-buck-bunny.mp4",
        name: "Big Buck Bunny mp4",
        size: 2_200_000_000,
      },
    ]);
    expect(site.requests.map((r) => r.url)).toEqual([SEARCH_URL]);
  });

  it("returns at most 50 hits, none from an empty page, and fails on an unknown one", async () => {
    const many = Array.from({ length: 60 }, (_, i) => searchHit(String(i + 1), "a", "a", "1GB"));
    const search = (reply: FakeReply) =>
      provider({ [SEARCH_URL]: reply }).sdilej.search("ubuntu iso");
    expect(await search({ body: searchPage(...many) })).toHaveLength(50);
    expect(await search({ body: noResults })).toEqual([]);
    await expect(search({ body: "<html></html>" })).rejects.toMatchObject({
      reason: "provider-changed",
    });
    await expect(search({ status: 503 })).rejects.toMatchObject({ reason: "provider-error" });
  });

  const wall = { body: '<html><div class="g-recaptcha">captcha</div></html>' };

  it("names a captcha on every hop instead of a changed site", async () => {
    const probe = await provider({ [FILE_URL]: wall }).sdilej.probe(FILE_URL);
    expect(probe).toMatchObject({ kind: "failed", reason: "captcha", retryable: false });
    for (const replies of [flow(wall), flow(undefined, { ...wall, status: 403 })]) {
      expect(await replies.sdilej.resolve(FILE_URL)).toMatchObject({
        kind: "needs-operator",
        reason: "captcha",
      });
    }
  });

  it("passes on the rounded size of the page", async () => {
    const { sdilej } = provider({ [FILE_URL]: { body: filePage } });
    expect(await sdilej.probe(FILE_URL)).toMatchObject({ size: null, approxSize: 2_000_000_000 });
  });

  it("waits when the page of a file offers only the paid download", async () => {
    // Built from a description of the page seen on 2026-12-27, not captured: name, size, only /cenik.
    const paidOnly = filePage.replace(/<a href="\/free\/.*<\/a>\n/, "");
    expect(paidOnly).not.toContain("/free/");
    const { sdilej } = provider({ [FILE_URL]: { body: paidOnly } });
    expect(await sdilej.probe(FILE_URL)).toMatchObject({
      kind: "file",
      name: "ubuntu-18.04.1-desktop-amd64.iso",
      unavailable: "free-limit",
    });
    const bare = provider({
      [FILE_URL]: { body: paidOnly.replace(/<span class="meta.*span>/, "") },
    });
    expect(await bare.sdilej.probe(FILE_URL)).toMatchObject(changed);
  });
});
