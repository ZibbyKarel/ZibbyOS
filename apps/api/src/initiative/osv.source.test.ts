import { afterEach, describe, expect, it, vi } from "vitest";
import { OsvSource, fetchOsvHttp, severityOf } from "./osv.source";

describe("fetchOsvHttp", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("refuses redirects, sends JSON, and caps the body while streaming", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => new Response("x".repeat(64)));
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      fetchOsvHttp(1000, 16).request("GET", "https://api.osv.dev/v1/vulns/A-1"),
    ).rejects.toThrow(/exceeds 16 bytes/);
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ method: "GET", redirect: "error" });
    fetchMock.mockImplementationOnce(async () => new Response('{"ok":true}'));
    await expect(
      fetchOsvHttp().request("POST", "https://api.osv.dev/v1/querybatch", { queries: [] }),
    ).resolves.toEqual({ ok: true });
  });

  it("rejects a non-2xx answer", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("no", { status: 500 })),
    );
    await expect(fetchOsvHttp().request("GET", "https://api.osv.dev/v1/vulns/A-1")).rejects.toThrow(
      /500/,
    );
  });
});

describe("OsvSource", () => {
  it("fails when the batch is not positional to the queries", async () => {
    const src = new OsvSource({ request: async () => ({ results: [{}] }) });
    await expect(
      src.query([
        { name: "a", version: "1.0.0" },
        { name: "b", version: "1.0.0" },
      ]),
    ).rejects.toThrow(/1 results for 2 queries/);
  });

  it("rejects a detail answer for another id", async () => {
    const src = new OsvSource({ request: async () => ({ id: "GHSA-other-id" }) });
    await expect(src.detail("GHSA-mine-mine", "a")).rejects.toThrow(/answered/);
  });
});

describe("severityOf", () => {
  it("reads GHSA severity case-insensitively; MAL- is critical; anything else is unknown", () => {
    expect(severityOf("GHSA-1-2", "MODERATE")).toBe("moderate");
    expect(severityOf("MAL-2024-1", undefined)).toBe("critical");
    expect(severityOf("CVE-2024-1", "9.8")).toBeNull();
  });
});
