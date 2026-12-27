import { describe, expect, it } from "vitest";
import {
  type LookupAddress,
  guardedLookup,
  isBlockedAddressError,
  isBlockedHost,
  isBlockedIp,
} from "./ssrf-guard";

describe("ssrf-guard", () => {
  it("isBlockedIp covers the ranges and lets public IPs through", () => {
    for (const ip of [
      "0.1.2.3",
      "100.64.0.1",
      "172.16.5.5",
      "192.168.1.1",
      "224.0.0.1",
      "::",
      "fc00::1",
      "fe80::1",
      "::ffff:192.168.0.1",
      "::127.0.0.1",
      "::ffff:0:127.0.0.1",
      "64:ff9b:1::7f00:1",
      "fec0::1",
      "2001:0:4136:e378:8000:63bf:3fff:fdd2",
    ])
      expect(isBlockedIp(ip), ip).toBe(true);
    for (const ip of [
      "93.184.216.34",
      "172.32.0.1",
      "2606:4700::1",
      "2001:4860:4860::8888",
      "::ffff:8.8.8.8",
    ])
      expect(isBlockedIp(ip), ip).toBe(false);
  });

  it("reads the IPv4 inside a NAT64 address, whatever its spelling", () => {
    for (const ip of [
      "64:ff9b::7f00:1",
      "64:ff9b::127.0.0.1",
      "64:FF9B::10.0.0.1",
      "64:ff9b:0:0:0:0:192.168.1.1",
      "0064:ff9b:0000:0000:0000:0000:a9fe:a9fe",
      "64:ff9b::100.64.0.1",
      "64:ff9b::172.16.0.1",
      "64:ff9b::224.0.0.1",
      "64:ff9b::1",
      "64:ff9b::",
      "64:ff9b::8.8.8.8%en0",
      "64:ff9b::808:808%25en0",
      "64:ff9b:1::808:808",
    ])
      expect(isBlockedIp(ip), ip).toBe(true);
    for (const ip of [
      "64:ff9b::808:808",
      "64:ff9b::808:0",
      "64:ff9b::8.8.8.8",
      "64:FF9B::8.8.8.8",
      "0064:ff9b:0:0:0:0:0808:0808",
    ])
      expect(isBlockedIp(ip), ip).toBe(false);
    for (const h of ["[64:ff9b::7f00:1]", "[64:FF9B::192.168.1.1]"])
      expect(isBlockedHost(h), h).toBe(true);
    expect(isBlockedHost("[64:ff9b::808:808]")).toBe(false);
  });

  it("guardedLookup applies the NAT64 reading to resolved addresses", async () => {
    const run = (address: string) =>
      new Promise<unknown>((resolve) =>
        guardedLookup((_h, _o, cb) => cb(null, [{ address, family: 6 }]))(
          "a.com",
          { all: false },
          (err, a) => resolve(err ?? a),
        ),
      );
    expect(await run("64:ff9b::808:808")).toBe("64:ff9b::808:808");
    for (const ip of ["64:ff9b::a00:1", "64:ff9b::127.0.0.1", "64:ff9b::a9fe:a9fe"])
      expect(isBlockedAddressError(await run(ip)), ip).toBe(true);
  });

  it("isBlockedHost refuses local names and private IP literals", () => {
    for (const h of [
      "localhost",
      "a.localhost",
      "nas.local",
      "127.0.0.1",
      "[::1]",
      "10.0.0.1",
      "localhost.",
      "foo.local.",
    ])
      expect(isBlockedHost(h), h).toBe(true);
    for (const h of ["example.com", "example.com."]) expect(isBlockedHost(h), h).toBe(false);
  });

  it("guardedLookup refuses a host when any of its addresses is blocked", async () => {
    const run = (addresses: LookupAddress[]) =>
      new Promise<unknown>((resolve) =>
        guardedLookup((_h, _o, cb) => cb(null, addresses))("a.com", { all: false }, (err, a) =>
          resolve(err ?? a),
        ),
      );
    expect(await run([{ address: "93.184.216.34", family: 4 }])).toBe("93.184.216.34");
    const mixed = await run([
      { address: "93.184.216.34", family: 4 },
      { address: "10.0.0.5", family: 4 },
    ]);
    expect(isBlockedAddressError(mixed)).toBe(true);
    expect(isBlockedAddressError(await run([]))).toBe(true);
  });
});
