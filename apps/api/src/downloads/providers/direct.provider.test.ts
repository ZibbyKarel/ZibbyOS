import { describe, expect, it } from "vitest";
import {
  CHECKSUMS_ASSET_URL,
  CHECKSUMS_URL,
  WEB_PAGE_URL,
  directSite,
} from "../../../test/fake-direct";
import { type FakeReply, fakeSite } from "../../../test/fake-fastshare";
import { DownloadHttp } from "../download-http";
import { DirectProvider } from "./direct.provider";
import { DOWNLOAD_PROVIDER_FACTORIES } from "./index";
import type { DownloadProvider } from "./provider";

const over = (site: ReturnType<typeof fakeSite>) =>
  new DirectProvider(new DownloadHttp(site.transport));
const file = (disposition?: string): FakeReply => ({
  headers: {
    "content-length": "5",
    ...(disposition ? { "content-disposition": disposition } : {}),
  },
});

describe("DirectProvider", () => {
  const provider: DownloadProvider = over(directSite());

  it.each([
    ["https://a.example/x.iso", true],
    ["http://a.example/x.iso", false],
    ["ftp://a.example/x.iso", false],
    [`magnet:?xt=urn:btih:${"a".repeat(40)}`, false],
    ["https://u:p@a.example/x", false],
    ["https://a.example:8443/x", false],
    ["https://127.0.0.1/x", false],
    ["https://localhost/x", false],
    ["https://nas.local/x", false],
  ])("matches(%s) -> %s", (url, expected) => expect(provider.matches(new URL(url))).toBe(expected));

  it("names no host for the clipboard watch, takes any, and has no key or search", () => {
    expect(provider).toMatchObject({ id: "direct", name: "HTTPS", linkHosts: [], anyHost: true });
    expect(provider.canonicalKey).toBeUndefined();
    expect(provider.search).toBeUndefined();
  });

  it.each([
    ["the disposition", "/get", "/files/b.zip", "attachment; filename=c.zip", "c.zip"],
    ["the link when it has an extension", "/a.iso", "/files/b.zip", undefined, "a.iso"],
    ["else the final address", "/get", "/files/b.zip", undefined, "b.zip"],
    ["also when the link has no path", "/", "/files/b.zip", undefined, "b.zip"],
    ["else the link anyway", "/get", "/files/123", undefined, "get"],
  ])("probe takes the name from %s", async (_from, link, final, disposition, name) => {
    const site = fakeSite((url) =>
      url.pathname === link ? { status: 302, headers: { location: final } } : file(disposition),
    );
    expect(await over(site).probe(`https://a.example${link}`)).toEqual({
      kind: "file",
      name,
      size: 5,
    });
  });

  it("resolves to the final address without extra headers", async () => {
    const direct = over(directSite());
    expect(await direct.probe(CHECKSUMS_URL)).toEqual({
      kind: "file",
      name: "gh_2.60.0_checksums.txt",
      size: 1856,
    });
    expect(await direct.resolve(CHECKSUMS_URL)).toEqual({
      kind: "ready",
      url: CHECKSUMS_ASSET_URL,
      headers: {},
      resumable: true,
    });
    expect(await over(fakeSite(() => file())).resolve("https://a.example/x")).toMatchObject({
      kind: "ready",
      resumable: false,
    });
  });

  it("fails on a web page, also one that replaced the file after the probe", async () => {
    const page = { kind: "failed", reason: "bad-response", retryable: false };
    expect(await over(directSite()).probe(WEB_PAGE_URL)).toMatchObject(page);
    let expired = false;
    const direct = over(
      fakeSite(() =>
        expired ? { headers: { "content-type": "text/html", "content-length": "5" } } : file(),
      ),
    );
    expect(await direct.probe("https://a.example/x.iso")).toMatchObject({ kind: "file" });
    expired = true;
    expect(await direct.resolve("https://a.example/x.iso")).toMatchObject(page);
  });
});

describe("the provider registry", () => {
  const http = new DownloadHttp(directSite().transport);
  const providers = DOWNLOAD_PROVIDER_FACTORIES.map((make) => make(http));

  it.each([
    ["https://webshare.cz/file/a1/x", "webshare"],
    ["https://fastshare.cloud/35/a", "fastshare"],
    ["https://webshare.cz/folder/a1", "direct"],
    ["https://a.example/x.iso", "direct"],
  ])("%s belongs to %s", (url, id) =>
    expect(providers.find((p) => p.matches(new URL(url)))?.id).toBe(id),
  );
});
