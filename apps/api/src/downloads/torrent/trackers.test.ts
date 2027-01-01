import { isIP } from "node:net";
import { describe, expect, it, vi } from "vitest";
import type { DnsLookup } from "../../shared/net/ssrf-guard";
import { MAX_TRACKERS, safeTrackers } from "./trackers";

const answers: Record<string, string[]> = {
  "private.example": ["10.0.0.5"],
  "mixed.example": ["93.184.216.34", "10.0.0.5"],
  "0x7f.1": ["127.0.0.1"],
  "empty.example": [],
  "dual.example": ["2606:4700::1111", "1.1.1.1", "1.0.0.1"],
  "v6only.example": ["2606:4700::1111"],
  "v6private.example": ["93.184.216.34", "::1"],
};
const lookup: DnsLookup = (host, _options, cb) => {
  if (host === "silent.example") return;
  if (host === "gone.example") return cb(new Error("ENOTFOUND"), []);
  if (host === "throws.example") throw new Error("boom");
  cb(
    null,
    (answers[host] ?? ["93.184.216.34"]).map((address) => ({ address, family: isIP(address) })),
  );
};
const filter = (raw: string[]) => safeTrackers(raw, lookup, 20);

describe("safeTrackers", () => {
  it("keeps udp, http and https, in their order", async () => {
    const web = ["http://t.example/announce?key=1", "https://t.example:8443/announce"];
    expect(await filter([web[0], "udp://t.example:6969/announce", web[1]] as string[])).toEqual([
      web[0],
      "udp://93.184.216.34:6969/announce",
      web[1],
    ]);
  });

  it("hands over the checked address of a udp tracker, resolved once", async () => {
    // Public for the first question, private for every later one.
    const rebind = vi.fn<DnsLookup>((_host, _options, cb) =>
      cb(null, [
        { address: rebind.mock.calls.length > 1 ? "127.0.0.1" : "93.184.216.34", family: 4 },
      ]),
    );
    expect(await safeTrackers(["udp://t.example:1337/announce"], rebind)).toEqual([
      "udp://93.184.216.34:1337/announce",
    ]);
    expect(rebind).toHaveBeenCalledTimes(1);
  });

  it("takes the first IPv4 address: the engine sends udp over IPv4 only", async () => {
    expect(await filter(["udp://dual.example:80/a"])).toEqual(["udp://1.1.1.1/a"]);
  });

  it("passes an IPv4 literal without a lookup", async () => {
    const spy = vi.fn(lookup);
    expect(await safeTrackers(["udp://1.1.1.1:1337/a"], spy)).toEqual(["udp://1.1.1.1:1337/a"]);
    expect(spy).not.toHaveBeenCalled();
  });

  it("does not resolve http(s): the announce checks the address it connects to", async () => {
    const spy = vi.fn(lookup);
    const good = ["http://private.example/a", "https://gone.example/a", "http://t.example:80/a#x"];
    expect(await safeTrackers(good, spy)).toEqual([
      "http://private.example/a",
      "https://gone.example/a",
      "http://t.example/a",
    ]);
    expect(spy).not.toHaveBeenCalled();
  });

  it.each([
    "ws://t.example/announce",
    "wss://t.example/announce",
    "WSS://t.example/announce",
    "http://user@t.example/announce",
    "https://user:secret@t.example/announce",
    "http://t.example:22/announce",
    "https://t.example:25/announce",
    "http://t.example:0/announce",
    "https://10.0.0.5/announce",
    "http://[::1]/announce",
    "http://0x7f.1/announce",
    "udp://t.example:0",
    "udp://t.example:00/announce",
    "file:///etc/passwd",
    "ftp://t.example/",
    "junk",
    "udp:t.example",
    "udp://",
    "http://localhost/announce",
    "UDP://LOCALHOST:80",
    "udp://printer.local:80",
    "http://127.0.0.1/announce",
    "udp://[::1]:80",
    "udp://0x7f.1:80",
    "UDP://0x7f.1:80",
    "udp://private.example:80",
    "udp://mixed.example:80",
    "udp://empty.example:80",
    "udp://v6only.example:80",
    "udp://v6private.example:80",
    "udp://[2606:4700::1111]:6969/announce",
    "udp://gone.example:80",
    "udp://throws.example:80",
    "udp://silent.example:80",
    // The engine reads udp as http, where `\` ends the host.
    "udp://127.0.0.1\\@t.example:80",
  ])("drops %s", async (tracker) => {
    expect(await filter([tracker])).toEqual([]);
  });

  it("hands over one spelling and removes duplicates", async () => {
    expect(
      await filter([
        " UDP://T.Example:6969/announce",
        "udp://t.example:6969/announce",
        "UDP://t.example:443/a",
        "udp://t.example:443/a",
        "udp://other-name.example:443/a",
      ]),
    ).toEqual(["udp://93.184.216.34:6969/announce", "udp://93.184.216.34:443/a"]);
  });

  it("returns at most 20 and resolves no more than that", async () => {
    const spy = vi.fn(lookup);
    const raw = Array.from({ length: 50 }, (_, i) => `udp://t${i}.example:80/${i}`);
    expect(await safeTrackers(raw, spy)).toHaveLength(MAX_TRACKERS);
    expect(spy).toHaveBeenCalledTimes(MAX_TRACKERS);
    const mixed = raw.flatMap((udp, i) => [udp, `https://t${i}.example/a`]);
    expect(await safeTrackers(mixed, spy)).toHaveLength(MAX_TRACKERS);
  });

  it("never contacts a tracker past the first 20 candidates", async () => {
    const spy = vi.fn(lookup);
    const raw = Array.from({ length: 25 }, (_, i) =>
      i < 3 ? `udp://127.0.0.1:${8000 + i}` : `udp://t${i}.example:80`,
    );
    expect(await safeTrackers(raw, spy)).toHaveLength(1); // 17 names share one address
    const looked = spy.mock.calls.map(([host]) => host);
    expect(looked).toHaveLength(17);
    expect(looked).not.toContain("t20.example");
  });
});
