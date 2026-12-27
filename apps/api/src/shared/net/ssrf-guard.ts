import * as dns from "node:dns";
import type * as https from "node:https";
import { BlockList, isIP } from "node:net";

/**
 * SSRF guards shared by every outbound fetch of a URL the API did not author itself (canvas
 * fetch proxy, downloads). {@link isBlockedHost} covers names and IP literals (Node skips `lookup`
 * for a literal); {@link guardedLookup} checks every resolved address inside the socket's own
 * lookup, so the connection goes to the address that was validated.
 */

export interface LookupAddress {
  address: string;
  family: number;
}
export type DnsLookup = (
  hostname: string,
  options: { all: true },
  cb: (err: Error | null, addresses: LookupAddress[]) => void,
) => void;

const blocked = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.168.0.0", 16],
  ["224.0.0.0", 3], // multicast + reserved
] as const)
  blocked.addSubnet(net, prefix, "ipv4");
for (const [net, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["::", 96], // IPv4-compatible
  ["::ffff:0:0:0", 96], // IPv4-translated
  ["64:ff9b:1::", 48], // local-use NAT64
  ["fec0::", 10], // site-local
  ["2001::", 32], // Teredo -> embedded v4 may be private
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
  ["2002::", 16], // 6to4 → embedded v4 may be private
] as const)
  blocked.addSubnet(net, prefix, "ipv6");

/** NAT64: an IPv6-only network reaches IPv4 through it, so the embedded v4 decides. */
const nat64 = new BlockList();
nat64.addSubnet("64:ff9b::", 96, "ipv6");

/** The two last 16-bit groups of an address, as the v4 they stand for. */
function hexV4(high: string, low: string): string {
  const hi = Number.parseInt(high, 16);
  const lo = Number.parseInt(low, 16);
  return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
}

/** The IPv4 inside a NAT64 address, whatever its spelling; `null` = cannot be read. */
function nat64V4(ip: string): string | null {
  const url = `http://[${ip}]`;
  if (!URL.canParse(url)) return null;
  // `URL` writes every spelling the same way; a zero group would be compressed away (0.0.0.0/8 or
  // x.x.0.0, which is written `:0`).
  const m = /^\[64:ff9b::([0-9a-f]{1,4}):([0-9a-f]{1,4})\]$/.exec(new URL(url).hostname);
  return m?.[1] && m[2] ? hexV4(m[1], m[2]) : null;
}

/** `::ffff:a.b.c.d` / `::ffff:xxxx:xxxx` → the embedded v4, else `null`. */
function mappedV4(ip: string): string | null {
  const dotted = /^(?:0{0,4}:){0,5}:?ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (dotted?.[1]) return dotted[1];
  const hex = /^(?:0{0,4}:){0,5}:?ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(ip);
  return hex?.[1] && hex[2] ? hexV4(hex[1], hex[2]) : null;
}

/** Whether an IP literal is loopback / private / link-local / reserved. Unparseable → blocked. */
export function isBlockedIp(ip: string): boolean {
  const v = isIP(ip);
  if (v === 0) return true;
  if (v === 4) return blocked.check(ip, "ipv4");
  if (nat64.check(ip, "ipv6")) {
    const inner = nat64V4(ip);
    return inner === null || blocked.check(inner, "ipv4");
  }
  const v4 = mappedV4(ip);
  return v4 ? blocked.check(v4, "ipv4") : blocked.check(ip, "ipv6");
}

/** A host name or IP literal that must never be fetched (`localhost`, `*.local`, private IPs). */
export function isBlockedHost(host: string): boolean {
  // A trailing dot names the same host (`localhost.`).
  const h = host
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "");
  if (isIP(h)) return isBlockedIp(h);
  return h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local");
}

export const systemLookup: DnsLookup = (hostname, options, cb) =>
  dns.lookup(hostname, options, (err, addresses) => cb(err, addresses));

const BLOCKED_CODE = "EBLOCKED";

/** True for the error a {@link guardedLookup} connection fails with on a blocked address. */
export function isBlockedAddressError(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === BLOCKED_CODE;
}

/** Wrap `lookup` for `https.request`: one blocked address among the results refuses the host. */
export function guardedLookup(
  lookup: DnsLookup = systemLookup,
): NonNullable<https.RequestOptions["lookup"]> {
  const guarded = (
    hostname: string,
    options: { all?: boolean },
    cb: (err: Error | null, a: unknown, f?: number) => void,
  ) =>
    lookup(hostname, { all: true }, (err, addrs) => {
      if (err) return cb(err, "", 0);
      if (addrs.length === 0 || addrs.some((a) => isBlockedIp(a.address)))
        return cb(Object.assign(new Error("blocked address"), { code: BLOCKED_CODE }), "", 0);
      const first = addrs[0] as LookupAddress;
      return options.all ? cb(null, addrs) : cb(null, first.address, first.family);
    });
  return guarded as unknown as NonNullable<https.RequestOptions["lookup"]>;
}
