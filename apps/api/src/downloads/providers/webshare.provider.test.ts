import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FakeWebshare } from "../../../test/fake-webshare";
import { DownloadHttp } from "../download-http";
import { WebshareProvider, webshareIdent } from "./webshare.provider";

describe("WebshareProvider", () => {
  let fake: FakeWebshare;
  let provider: WebshareProvider;
  beforeAll(async () => {
    fake = await new FakeWebshare().listen();
    provider = new WebshareProvider(new DownloadHttp(fake.transport));
  });
  afterAll(() => fake.close());

  it("recognises both address forms and nothing else", () => {
    const ident = (url: string) => webshareIdent(new URL(url));
    expect(ident("https://webshare.cz/file/Ab12Cd/")).toBe("Ab12Cd");
    expect(ident("https://webshare.cz/file/Ab12Cd/some-name")).toBe("Ab12Cd");
    expect(ident("https://webshare.cz/#/file/Ab12Cd/some-name")).toBe("Ab12Cd");
    for (const url of [
      "http://webshare.cz/file/Ab12Cd/",
      "https://webshare.cz.evil.com/file/Ab12Cd/",
      "https://evil.com/#/file/Ab12Cd/",
      "https://webshare.cz/file/",
      "https://webshare.cz/file/a%2Fb/",
      "https://webshare.cz/folder/Ab12Cd/",
    ])
      expect(ident(url), url).toBeNull();
  });

  it("declares the hosts its links live on, and matches nothing else", () => {
    expect(provider.linkHosts).toEqual(["webshare.cz", "www.webshare.cz"]);
    for (const host of provider.linkHosts)
      expect(provider.matches(new URL(`https://${host}/file/Ab12Cd/x`))).toBe(true);
    expect(provider.matches(new URL("https://evil.example/file/Ab12Cd/x"))).toBe(false);
  });

  it("probes name and size", async () => {
    const url = fake.add("ok1", { name: "A & B.mkv", body: Buffer.alloc(10) });
    expect(await provider.probe(url)).toEqual({ kind: "file", name: "A & B.mkv", size: 10 });
  });

  it("maps missing, removed, protected and malformed files", async () => {
    const probe = async (info?: Record<string, string>) =>
      provider.probe(info ? fake.add("p1", { info }) : "https://webshare.cz/file/none/");
    expect(await probe()).toMatchObject({ reason: "not-found", retryable: false });
    expect(await probe({ removed: "1" })).toMatchObject({ reason: "not-found" });
    expect(await probe({ password: "1" })).toMatchObject({
      reason: "password-protected",
      retryable: false,
    });
    expect(await probe({ size: "-5" })).toMatchObject({ reason: "provider-error" });
  });

  it("resolves a link, or says why not", async () => {
    const resolve = (linkError?: string) =>
      provider.resolve(fake.add("r1", linkError ? { linkError } : {}));
    expect(await resolve()).toEqual({
      kind: "ready",
      url: "https://free.7.dl.wsfiles.cz/r1",
      headers: {},
      resumable: false,
    });
    expect(await resolve("FILE_LINK_FATAL_5")).toMatchObject({
      kind: "wait",
      until: null,
      reason: "slots",
    });
    const busy = await resolve("FILE_LINK_FATAL_4");
    if (busy.kind !== "wait" || !busy.until) throw new Error("expected a wait");
    expect(busy.reason).toBe("temporarily-unavailable");
    expect(Math.abs(busy.until.getTime() - Date.now() - 5 * 60_000)).toBeLessThan(5_000);
    expect(await resolve("FILE_LINK_FATAL_3")).toMatchObject({ reason: "password-protected" });
    expect(await resolve("FILE_LINK_FATAL_99")).toMatchObject({
      reason: "provider-error",
      retryable: true,
    });
  });

  it("searches and drops hits without a valid ident", async () => {
    fake.add("s1", { name: "holiday.zip" });
    fake.files.set("../x", { name: "holiday.evil", body: Buffer.alloc(1) });
    const hits = await provider.search("holiday");
    expect(hits).toEqual([
      {
        url: "https://webshare.cz/file/s1/",
        name: "holiday.zip",
        size: 64_000,
        passwordProtected: false,
      },
    ]);
  });
});
