import { describe, expect, it } from "vitest";
import { parseMagnet, shortHash, trackerHosts } from "./magnet";

const HEX = "08ada5a7a6183aae1e09d831df6748d566095a10";

/** RFC 4648 base32 of the same 20 bytes (160 bits, so no padding). */
const BASE32 = BigInt(`0x${HEX}`)
  .toString(2)
  .padStart(160, "0")
  .match(/.{5}/g)!
  .map((bits) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"[parseInt(bits, 2)])
  .join("");

describe("parseMagnet", () => {
  it("reads hash, name and trackers", () => {
    expect(
      parseMagnet(
        `magnet:?xt=urn:btih:${HEX}&dn=Big+Film&tr=udp%3A%2F%2Ft.example%3A1337&tr.1=https%3A%2F%2Fu.example%2Fa`,
      ),
    ).toEqual({
      infoHash: HEX,
      name: "Big Film",
      trackers: ["udp://t.example:1337", "https://u.example/a"],
    });
  });

  it("one form for hex in any case and for base32", () => {
    for (const h of [HEX.toUpperCase(), BASE32, BASE32.toLowerCase()])
      expect(parseMagnet(`MAGNET:?xt=urn:btih:${h}`)?.infoHash).toBe(HEX);
  });

  it("reads an all upper case link", () => {
    expect(parseMagnet(`MAGNET:?XT=URN:BTIH:${HEX.toUpperCase()}&DN=Film`)).toMatchObject({
      infoHash: HEX,
      name: "Film",
    });
  });

  it("takes the v1 hash of a hybrid magnet, whichever comes first", () => {
    const v2 = `urn:btmh:1220${"ab".repeat(32)}`;
    const v1 = `urn:btih:${HEX}`;
    for (const query of [`xt=${v2}&xt=${v1}`, `xt=${v1}&xt=${v2}`, `xt.1=${v2}&xt.2=${v1}`])
      expect(parseMagnet(`magnet:?${query}`)?.infoHash).toBe(HEX);
  });

  it("reads &amp; as &", () => {
    expect(parseMagnet(`magnet:?dn=Film&amp;xt=urn:btih:${HEX}`)).toMatchObject({
      infoHash: HEX,
      name: "Film",
    });
  });

  it.each([
    "magnet:?dn=x",
    "magnet:?xt=urn:btmh:1220abcd",
    `magnet:?xt=urn:btih:${HEX}0`,
    `https://x.example/?xt=urn:btih:${HEX}`,
    "nonsense",
  ])("refuses %s", (raw) => expect(parseMagnet(raw)).toBeNull());

  it("ignores ws, as, xs and x.pe", () => {
    const u = "https%3A%2F%2Fw.example%2Ff";
    expect(
      parseMagnet(`magnet:?xt=urn:btih:${HEX}&ws=${u}&as=${u}&xs=${u}&x.pe=10.0.0.1%3A6881`),
    ).toEqual({ infoHash: HEX, name: null, trackers: [] });
  });

  it("names the hosts of the trackers ZIBBY may contact", () => {
    expect(
      trackerHosts([
        "udp://T.example:80/announce",
        "http://t.example/a",
        "https://b.example/a?x=secret",
        "http://c.example:8080/",
        "wss://unused.example",
        "udp://1.2.3.4\\@t.example:80", // the engine ends the host at the backslash
        "nonsense",
        "http://",
      ]),
    ).toEqual({
      hosts: ["t.example:80", "b.example:443", "c.example:8080", "1.2.3.4:80"],
      ignored: 0,
    });
  });

  it("names at most 20 of them and counts the rest", () => {
    const hosts = (n: number) =>
      trackerHosts(Array.from({ length: n }, (_, i) => `udp://t${i}.example:80`));
    expect(hosts(20).hosts).toHaveLength(20);
    expect(hosts(20).ignored).toBe(0);
    expect(hosts(50).hosts).toHaveLength(20);
    expect(hosts(50).ignored).toBe(30);
  });

  it("counts a real tracker hidden behind 20 blocked ones", () => {
    const blocked = Array.from({ length: 20 }, (_, i) => `udp://x${i}.local:80`);
    const { hosts, ignored } = trackerHosts([...blocked, "udp://real.example:80"]);
    expect(hosts).toHaveLength(20);
    expect(ignored).toBe(1);
  });

  it("names the host of every tracker that may be contacted", () => {
    const trackers = Array.from({ length: 25 }, (_, i) =>
      i < 3 ? `udp://127.0.0.1:${8000 + i}` : `udp://t${i}.example:80`,
    );
    const { hosts, ignored } = trackerHosts(trackers);
    expect(hosts).toHaveLength(20);
    expect(hosts).toEqual(expect.arrayContaining(["127.0.0.1:8000", "t19.example:80"]));
    expect(hosts).not.toContain("t20.example:80");
    expect(ignored).toBe(5);
  });

  it("shortens a hash to 8 characters", () => {
    expect(shortHash(HEX)).toBe("08ada5a7");
  });
});
