import { describe, expect, it, vi } from "vitest";
import { FakeTorrentEngine } from "../../../test/fake-torrent";
import type { DnsLookup } from "../../shared/net/ssrf-guard";
import { TorrentProvider } from "./torrent.provider";

const HASH = "08ada5a7a6183aae1e09d831df6748d566095a10";
const BASE32 = "BCW2LJ5GDA5K4HQJ3AY56Z2I2VTASWQQ"; // the same 160 bits
const magnet = `magnet:?xt=urn:btih:${HASH}`;

function setup() {
  const engine = new FakeTorrentEngine();
  const lookup = vi.fn<DnsLookup>((_host, _options, cb) =>
    cb(null, [{ address: "93.184.216.34", family: 4 }]),
  );
  return { engine, lookup, provider: new TorrentProvider(engine, lookup) };
}

describe("TorrentProvider", () => {
  it("probe is offline", async () => {
    const { engine, lookup, provider } = setup();
    const found = { kind: "file", size: null, unverified: true };
    expect(await provider.probe(`${magnet}&dn=Big+Film&tr=udp://t.example:80`)).toEqual({
      ...found,
      name: "Big Film",
    });
    expect(await provider.probe(magnet)).toEqual({ ...found, name: "torrent-08ada5a7" });
    expect(await provider.probe("magnet:?dn=x")).toMatchObject({ kind: "failed" });
    expect(engine.calls).toEqual([]);
    expect(lookup).not.toHaveBeenCalled();
  });

  it("matches only btih magnets", () => {
    const { provider } = setup();
    const matches = (url: string) => provider.matches(new URL(url));
    expect(matches(magnet)).toBe(true);
    expect(matches(`MAGNET:?xt=urn:btih:${BASE32}`)).toBe(true);
    expect(matches(`magnet:?xt=urn:btmh:1220${"a".repeat(64)}`)).toBe(false);
    expect(matches(`https://example.com/?xt=urn:btih:${HASH}`)).toBe(false);
  });

  it("canonicalKey is the hex hash, whatever the spelling or trackers", () => {
    const { provider } = setup();
    for (const url of [
      magnet,
      `magnet:?xt=urn:btih:${HASH.toUpperCase()}&dn=a`,
      `magnet:?dn=b&tr=udp://t.example:80&xt=urn:btih:${BASE32}`,
    ])
      expect(provider.canonicalKey(new URL(url)), url).toBe(HASH);
  });

  it("resolve hands over engine, hash and filtered trackers, without touching the swarm", async () => {
    const { engine, provider } = setup();
    const link = await provider.resolve(
      `magnet:?xt=urn:btih:${BASE32}&tr=udp://t.example:80&tr=wss://t.example&tr=http://127.0.0.1/a&tr=http://t.example/a`,
    );
    expect(link).toEqual({
      kind: "torrent",
      engine,
      source: { infoHash: HASH, trackers: ["udp://93.184.216.34/", "http://t.example/a"] },
    });
    expect(engine.calls).toEqual([]);
  });

  it("resolve ends at once when aborted during the tracker lookup", async () => {
    const lookup = vi.fn<DnsLookup>(); // never answers
    const provider = new TorrentProvider(new FakeTorrentEngine(), lookup);
    const abort = new AbortController();
    const link = provider.resolve(`${magnet}&tr=udp://t.example:80`, undefined, abort.signal);
    abort.abort(new Error("paused"));
    await expect(link).rejects.toThrow("paused");
    await expect(provider.resolve(magnet, undefined, abort.signal)).rejects.toThrow("paused");
    expect(lookup).toHaveBeenCalledTimes(1);
  });
});
