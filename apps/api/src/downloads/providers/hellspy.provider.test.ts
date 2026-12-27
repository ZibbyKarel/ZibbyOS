import { describe, expect, it } from "vitest";
import { type FakeReply, fakeSite } from "../../../test/fake-fastshare";
import {
  API_URL,
  PAGE_URL,
  SEARCH_URL,
  STREAM_SIZE,
  hellspySite,
  searchItem,
  searchResults,
  stream,
  video,
} from "../../../test/fake-hellspy";
import { DownloadHttp } from "../download-http";
import { HellspyProvider } from "./hellspy.provider";

const of = (site: ReturnType<typeof fakeSite>) =>
  new HellspyProvider(new DownloadHttp(site.transport));
const answering = (reply: FakeReply) => of(fakeSite(() => reply));
const requested = (site: ReturnType<typeof fakeSite>) => site.requests.map((r) => r.url);

describe("HellspyProvider", () => {
  it("takes video addresses on its two hosts, keyed by the number", () => {
    const p = of(hellspySite());
    expect(p.linkHosts).toEqual(["hellspy.to", "www.hellspy.to"]);
    for (const host of p.linkHosts) {
      const url = new URL(`https://${host}/video/a70cdb3e31940ccd/7954733`);
      expect(p.matches(url), host).toBe(true);
      expect(p.canonicalKey(url)).toBe("7954733");
    }
    for (const url of [
      "https://hellspy.to/video/7954733/a70cdb3e31940ccd",
      "https://api.hellspy.to/video/a70cdb3e31940ccd/7954733",
      "http://hellspy.to/video/a70cdb3e31940ccd/7954733",
      "https://hellspy.to.evil.com/video/a70cdb3e31940ccd/7954733",
    ]) {
      expect(p.matches(new URL(url)), url).toBe(false);
      expect(p.canonicalKey(new URL(url))).toBeNull();
    }
  });

  it("probes the rendition, never the original's name or size", async () => {
    const site = hellspySite();
    expect(await of(site).probe(PAGE_URL)).toEqual({
      kind: "file",
      name: "big_buck_bunny_1080p_surround [1080p].mp4",
      size: STREAM_SIZE,
    });
    expect(requested(site)).toEqual([API_URL, stream("1080")]);
  });

  it.each([
    [["1080", "480", "720"], "1080"],
    [["480", "720"], "720"],
  ])("takes the highest of %j", async (keys, best) => {
    const site = hellspySite(video(Object.fromEntries(keys.map((k) => [k, stream(k)]))));
    await of(site).probe(PAGE_URL);
    expect(requested(site)[1]).toBe(stream(best));
  });

  it("resolves to a resumable link", async () => {
    expect(await of(hellspySite()).resolve(PAGE_URL)).toEqual({
      kind: "ready",
      url: stream("1080"),
      headers: {},
      resumable: true,
    });
  });

  it.each([
    [{ status: 404, body: '{"error":"Video #1 not found"}' }, "not-found", false],
    [{ status: 503 }, "provider-error", true],
    [{ body: "<html></html>" }, "provider-changed", false],
    [{ body: '{"id":1}' }, "provider-changed", false],
    [{ body: JSON.stringify(video({})) }, "temporarily-unavailable", true],
    [
      { body: JSON.stringify({ ...video(), conversions: undefined }) },
      "temporarily-unavailable",
      true,
    ],
  ])("reports %j", async (reply, reason, retryable) => {
    expect(await answering(reply).probe(PAGE_URL)).toMatchObject({
      kind: "failed",
      reason,
      retryable,
    });
  });

  it("never requests a rendition on another host", async () => {
    const site = hellspySite(video({ "1080": "https://evil.example/x.mp4" }));
    await expect(of(site).probe(PAGE_URL)).rejects.toMatchObject({ reason: "host-not-allowed" });
    expect(requested(site)).toEqual([API_URL]);
  });

  it("searches the API and drops an item it cannot link to", async () => {
    const site = fakeSite(() => ({ body: JSON.stringify(searchResults) }));
    expect(await of(site).search("big buck bunny")).toEqual([
      {
        url: PAGE_URL,
        name: "big_buck_bunny_1080p_surround",
        size: null,
        passwordProtected: false,
      },
    ]);
    expect(requested(site)).toEqual([SEARCH_URL]);
  });

  it("returns at most 50 hits, and fails on an unknown answer", async () => {
    const items = Array.from({ length: 60 }, (_, i) => searchItem(i + 1, "a70cdb3e31940ccd", "a"));
    expect(await answering({ body: JSON.stringify({ items }) }).search("a")).toHaveLength(50);
    await expect(answering({ body: "{}" }).search("a")).rejects.toMatchObject({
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
