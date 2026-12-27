import { describe, expect, it } from "vitest";
import {
  DETAILS_URL,
  DOWNLOAD_URL,
  PAGE_URL,
  REQUEST_URL,
  details,
  link,
} from "../../../test/fake-datoid";
import { type FakeReply, fakeSite } from "../../../test/fake-fastshare";
import { DownloadHttp } from "../download-http";
import { DatoidProvider } from "./datoid.provider";

const answering = (reply: FakeReply) => {
  const site = fakeSite(() => reply);
  return { site, provider: new DatoidProvider(new DownloadHttp(site.transport)) };
};
const json = (body: unknown) => answering({ body: JSON.stringify(body) });
const requested = ({ site }: ReturnType<typeof answering>) => site.requests.map((r) => r.url);

describe("DatoidProvider", () => {
  it("takes file addresses, keyed by the file code", () => {
    const { provider } = json({});
    for (const host of provider.linkHosts) {
      const url = new URL(`https://${host}/aB3dE9/sample-file-bin`);
      expect(provider.matches(url), host).toBe(true);
      expect(provider.canonicalKey(url)).toBe("aB3dE9");
    }
    for (const url of [
      "https://datoid.cz/cenik",
      "https://datoid.cz/f/aB3dE9/sample-file-bin",
      "http://datoid.cz/aB3dE9/sample-file-bin",
      "https://api.datoid.cz/aB3dE9/sample-file-bin",
      "https://datoid.cz.evil.com/aB3dE9/sample-file-bin",
    ])
      expect(provider.matches(new URL(url)), url).toBe(false);
  });

  it("probes with one request", async () => {
    const datoid = json(details);
    expect(await datoid.provider.probe(PAGE_URL)).toEqual({
      kind: "file",
      name: "sample-file.bin",
      size: 1048576,
    });
    expect(requested(datoid)).toEqual([DETAILS_URL]);
  });

  it.each([
    [{ body: '{"error":"File not found"}' }, "not-found", false],
    [{ body: '{"error":"File was deleted"}' }, "not-found", false],
    [{ body: '{"error":"File is password protected"}' }, "password-protected", false],
    [{ body: '{"error":"Something else"}' }, "temporarily-unavailable", true],
    [{ status: 404 }, "not-found", false],
    [{ status: 403 }, "not-public", false],
    [{ status: 503 }, "provider-error", true],
    [{ body: "<html></html>" }, "provider-changed", false],
    [{ body: '{"files":[]}' }, "provider-changed", false],
  ])("reports %j", async (reply, reason, retryable) => {
    expect(await answering(reply).provider.probe(PAGE_URL)).toMatchObject({
      kind: "failed",
      reason,
      retryable,
    });
  });

  it("resolves with one request", async () => {
    const datoid = json(link());
    expect(await datoid.provider.resolve(PAGE_URL)).toEqual({
      kind: "ready",
      url: DOWNLOAD_URL,
      headers: {},
      resumable: false,
    });
    expect(requested(datoid)).toEqual([REQUEST_URL]);
  });

  it("waits the announced seconds, and stops waiting when aborted", async () => {
    const abort = new AbortController();
    const waiting = json(link(30)).provider.resolve(PAGE_URL, undefined, abort.signal);
    const early = await Promise.race([
      waiting,
      new Promise((done) => setTimeout(() => done("still waiting"), 50)),
    ]);
    expect(early).toBe("still waiting");
    abort.abort();
    await expect(waiting).rejects.toMatchObject({ name: "AbortError" });
  });

  it("refuses a wait of more than 120 s", async () => {
    expect(await json(link(121)).provider.resolve(PAGE_URL)).toMatchObject({
      kind: "failed",
      reason: "provider-changed",
    });
  });

  it.each([{ redirect: "/cenik" }, { error: "Lack of credits" }])(
    "treats a pay popup (%j) as final",
    async (body) => {
      expect(await json(body).provider.resolve(PAGE_URL)).toMatchObject({
        kind: "failed",
        reason: "not-public",
        retryable: false,
      });
    },
  );

  it("allows a transfer to the seen host only", () => {
    const hosts = json({}).provider.capabilities.transferHosts;
    expect(hosts.some((h) => h.test(new URL(DOWNLOAD_URL).hostname))).toBe(true);
    expect(hosts.some((h) => h.test("s02.dynet.cz"))).toBe(false);
  });
});
