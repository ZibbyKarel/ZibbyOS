import { describe, expect, it } from "vitest";
import { type FakeReply, fakeSite } from "../../../test/fake-fastshare";
import {
  CDN_URL,
  PAGE_URL,
  SEARCH_URL,
  STREAM_SIZE,
  bunnyResults,
  filePage,
  prehrajtoSite,
  searchItem,
  searchPage,
  source,
  stream,
} from "../../../test/fake-prehrajto";
import { DownloadHttp } from "../download-http";
import { PrehrajtoProvider } from "./prehrajto.provider";

const of = (site: ReturnType<typeof fakeSite>) =>
  new PrehrajtoProvider(new DownloadHttp(site.transport));
const answering = (reply: FakeReply) => of(fakeSite(() => reply));
const redirect = (location: string): FakeReply => ({ status: 301, headers: { location } });
const requested = (site: ReturnType<typeof fakeSite>) => site.requests.map((r) => r.url);

describe("PrehrajtoProvider", () => {
  it("takes file addresses on its three hosts, keyed by the hex id", () => {
    const p = of(prehrajtoSite());
    expect(p.linkHosts).toEqual(["prehraj.to", "www.prehraj.to", "prehrajto.cz"]);
    for (const host of p.linkHosts) {
      const url = new URL(`https://${host}/a-b/596A585A36979`);
      expect(p.matches(url), host).toBe(true);
      expect(p.canonicalKey(url)).toBe("596a585a36979");
    }
    for (const url of [
      "https://prehraj.to/hledej/x",
      "https://prehraj.to/hledej/596a585a36979",
      "https://prehraj.to/embed/596a585a36979",
      "http://prehraj.to/a/596a585a36979",
      "https://prehraj.to.evil.com/a/596a585a36979",
    ]) {
      expect(p.matches(new URL(url)), url).toBe(false);
      expect(p.canonicalKey(new URL(url))).toBeNull();
    }
  });

  it("probes the best stream: its name and its size, from the page on the bare host", async () => {
    const site = prehrajtoSite();
    expect(await of(site).probe(PAGE_URL.replace("prehraj.to", "prehrajto.cz"))).toEqual({
      kind: "file",
      name: "Big_Buck_Bunny_1080p [1080p].mp4",
      size: STREAM_SIZE,
    });
    expect(requested(site)).toEqual([PAGE_URL, stream("1080p"), CDN_URL]);
  });

  it.each([
    [["1080p", "480p", "720p"], "1080p"],
    [["720p"], "720p"],
  ])("takes the highest of %j", async (labels, best) => {
    const site = prehrajtoSite(filePage(labels.map((l) => source(l))));
    expect(await of(site).probe(PAGE_URL)).toMatchObject({
      name: `Big_Buck_Bunny_1080p [${best}].mp4`,
    });
    expect(requested(site)[1]).toBe(stream(best));
  });

  it("resolves to the address after the CDN's redirect", async () => {
    expect(await of(prehrajtoSite()).resolve(PAGE_URL)).toEqual({
      kind: "ready",
      url: CDN_URL,
      headers: {},
      resumable: true,
    });
  });

  it("follows one redirect within the site and no other", async () => {
    const slug = PAGE_URL.replace("big-buck-bunny-1080p", "x");
    const site = fakeSite((url) =>
      url.href === slug ? redirect(PAGE_URL) : { body: filePage(), status: 200 },
    );
    await of(site).probe(slug);
    expect(requested(site).slice(0, 2)).toEqual([slug, PAGE_URL]);
    for (const target of ["https://evil.example/a/596a585a36979", PAGE_URL]) {
      const loop = fakeSite(() => redirect(target));
      expect(await of(loop).probe(slug)).toMatchObject({ reason: "provider-changed" });
      expect(requested(loop).every((u) => u.startsWith("https://prehraj.to/"))).toBe(true);
    }
  });

  it.each([
    [{ status: 404 }, "not-found", false],
    [{ status: 503 }, "provider-error", true],
    [{ body: "<html></html>" }, "provider-changed", false],
  ])("reports %j", async (reply, reason, retryable) => {
    const expected = { kind: "failed", reason, retryable };
    expect(await answering(reply).probe(PAGE_URL)).toMatchObject(expected);
    expect(await answering(reply).resolve(PAGE_URL)).toMatchObject(expected);
  });

  it("never requests a stream on another host", async () => {
    const page = filePage([`{ file: "https://evil.example/x.mp4", label: '1080p' }`]);
    const site = prehrajtoSite(page);
    await expect(of(site).probe(PAGE_URL)).rejects.toMatchObject({ reason: "host-not-allowed" });
    expect(requested(site)).toEqual([PAGE_URL]);
  });

  it("searches for its own file links; sizes are unknown", async () => {
    const site = fakeSite(() => ({ body: bunnyResults }));
    expect(await of(site).search("big buck bunny")).toEqual([
      { url: PAGE_URL, name: "Big_Buck_Bunny_1080p", size: null, passwordProtected: false },
    ]);
    expect(requested(site)).toEqual([SEARCH_URL]);
  });

  it("returns at most 50 hits, and fails on an unknown page", async () => {
    const many = Array.from({ length: 60 }, () => searchItem("/a/596a585a36979", "a"));
    expect(await answering({ body: searchPage(...many) }).search("a")).toHaveLength(50);
    expect(await answering({ body: searchPage() }).search("a")).toEqual([]);
    await expect(answering({ body: "<html></html>" }).search("a")).rejects.toMatchObject({
      reason: "provider-changed",
    });
    await expect(answering({ status: 503 }).search("a")).rejects.toMatchObject({
      reason: "provider-error",
    });
  });

  it("does not retry a 403 wall and gives a challenge page only 3 retries", async () => {
    expect(await answering({ status: 403 }).probe(PAGE_URL)).toMatchObject({
      reason: "not-public",
      retryable: false,
    });
    const challenge = { status: 503, body: "<title>Just a moment...</title>" };
    expect(await answering(challenge).probe(PAGE_URL)).toMatchObject({
      retryable: true,
      maxRetries: 3,
    });
    expect(await answering({ status: 503 }).probe(PAGE_URL)).not.toHaveProperty("maxRetries");
  });
});
