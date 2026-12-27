import { describe, expect, it } from "vitest";
import { DownloadHttp, httpsTransport } from "../../src/downloads/download-http";
import { DOWNLOAD_PROVIDER_FACTORIES } from "../../src/downloads/providers";

interface LiveFile {
  /** The provider that must take the link. */
  id: string;
  url: string;
  name: string;
  /** `null` = the provider cannot tell the size before the transfer. */
  minSize: number | null;
  /** The first bytes of the file. */
  magic?: Buffer;
}

/** The start of the MP4 streams of the two video sites. */
const MP4 = Buffer.from("00000020667479706d703432", "hex");

/** One public, legal file per provider. */
const LIVE: LiveFile[] = [
  {
    id: "direct",
    url: "https://github.com/cli/cli/releases/download/v2.60.0/gh_2.60.0_checksums.txt",
    name: "gh_2.60.0_checksums.txt",
    minSize: 1000,
  },
  {
    id: "sdilej",
    url: "https://sdilej.cz/10471809/ubuntu-18.04.1-desktop-amd64.iso",
    name: "ubuntu-18.04.1-desktop-amd64.iso",
    minSize: null,
  },
  {
    id: "prehrajto",
    url: "https://prehraj.to/big-buck-bunny-1080p/596a585a36979",
    name: "Big_Buck_Bunny_1080p [1080p].mp4",
    minSize: 100_000_000,
    magic: MP4,
  },
  {
    id: "hellspy",
    url: "https://hellspy.to/video/a70cdb3e31940ccd/7954733",
    name: "big_buck_bunny_1080p_surround [1080p].mp4",
    minSize: 100_000_000,
    magic: MP4,
  },
];

/**
 * Asks the real sites whether the providers still understand them. Never part of a normal run:
 * ZIBBY_LIVE_DOWNLOADS=1 pnpm exec vitest run apps/api/test/live/downloads-live.test.ts --project api
 */
describe.skipIf(!process.env.ZIBBY_LIVE_DOWNLOADS)("download providers, live", () => {
  it.each(LIVE)("$id", { timeout: 60_000 }, async ({ id, url, name, minSize, magic }) => {
    const http = new DownloadHttp(httpsTransport());
    const provider = DOWNLOAD_PROVIDER_FACTORIES.map((make) => make(http)).find((p) =>
      p.matches(new URL(url)),
    );
    if (!provider) throw new Error("no provider takes the link");
    expect(provider.id).toBe(id);

    const found = await provider.probe(url);
    if (found.kind !== "file") throw new Error(`probe: ${found.reason}, ${found.message}`);
    expect(found.name).toBe(name);
    if (minSize === null) expect(found.size).toBeNull();
    else expect(found.size).toBeGreaterThanOrEqual(minSize);

    const link = await provider.resolve(url);
    if (link.kind !== "ready") throw new Error(`resolve: ${JSON.stringify(link)}`);
    const res = await http.get(link.url, {
      hosts: provider.capabilities.transferHosts,
      headers: link.headers,
    });
    try {
      expect(res.status).toBe(200);
      const { value } = await (res.body as AsyncIterable<Buffer>)[Symbol.asyncIterator]().next();
      const chunk = value as Buffer | undefined;
      expect(chunk?.length).toBeGreaterThan(0);
      if (magic) expect(chunk?.subarray(0, magic.length)).toEqual(magic);
    } finally {
      res.body.destroy();
    }
    console.log(`${id}: ${found.name}, ${found.size} bytes, from ${new URL(link.url).host}`);
  });
});
