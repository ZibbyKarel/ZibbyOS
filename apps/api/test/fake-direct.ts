import { type FakeReply, fakeSite } from "./fake-fastshare";

export const CHECKSUMS_URL =
  "https://github.com/cli/cli/releases/download/v2.60.0/gh_2.60.0_checksums.txt";
/** The signed query is replaced: only its shape matters. */
export const CHECKSUMS_ASSET_URL =
  "https://release-assets.githubusercontent.com/github-production-release-asset/212613049/6460b392?sp=r&sig=x&rscd=attachment%3B+filename%3Dgh_2.60.0_checksums.txt";
export const SHA256SUMS_URL =
  "https://cdimage.debian.org/debian-cd/current/amd64/iso-cd/SHA256SUMS";
export const WEB_PAGE_URL = "https://example.com/";

/** A server that honours `Range: bytes=0-0`, as all three sampled ones do, and else sends it all. */
function file(range: string | undefined, size: number, headers: Record<string, string>): FakeReply {
  return range === "bytes=0-0"
    ? {
        status: 206,
        headers: { ...headers, "content-range": `bytes 0-0/${size}`, "content-length": "1" },
        body: "x",
      }
    : {
        headers: { ...headers, "content-length": String(size) },
        body: Buffer.alloc(size, "x"),
      };
}

/** Response headers captured with curl on 2026-12-27, trimmed to what matters; the bodies are made up. */
export const directSite = () =>
  fakeSite((url, { headers: { range } }) => {
    switch (url.href) {
      case CHECKSUMS_URL:
        return {
          status: 302,
          headers: {
            "content-type": "text/html; charset=utf-8",
            "content-length": "0",
            location: CHECKSUMS_ASSET_URL,
          },
        };
      case CHECKSUMS_ASSET_URL:
        return file(range, 1856, {
          "content-type": "application/octet-stream",
          "content-disposition": "attachment; filename=gh_2.60.0_checksums.txt",
          "accept-ranges": "bytes",
        });
      case SHA256SUMS_URL:
        return file(range, 302, { "accept-ranges": "bytes" });
      case WEB_PAGE_URL:
        return file(range, 577, { "content-type": "text/html; charset=utf-8" });
      default:
        return { status: 404, headers: { "content-type": "text/html" } };
    }
  });
