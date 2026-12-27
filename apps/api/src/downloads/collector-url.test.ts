import { describe, expect, it } from "vitest";
import { linkKey, normalizeLinkUrl } from "./collector-url";
import type { DownloadProvider } from "./providers/provider";

const provider = {
  id: "p",
  matches: (url: URL) => url.hostname === "a.example",
  canonicalKey: (url: URL) => url.pathname.split("/")[1] || null,
} as unknown as DownloadProvider;

describe("linkKey", () => {
  it("is the provider's key, else the caller's fallback (the parsed address by default)", () => {
    expect(linkKey([provider], "https://a.example/x/slug")).toBe("p:x");
    const keyless = "https://www.other.example/y/";
    expect(linkKey([provider], keyless)).toBe(keyless);
    expect(linkKey([provider], keyless, normalizeLinkUrl)).toBe("https://other.example/y");
  });

  it("sees one link however its scheme and host are spelled", () => {
    expect(linkKey([provider], "HTTPS://Other.Example:443/y")).toBe(
      linkKey([provider], "https://other.example/y"),
    );
  });
});
