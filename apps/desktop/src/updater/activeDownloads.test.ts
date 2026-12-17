import { afterEach, describe, expect, it, vi } from "vitest";
import { countActiveDownloads } from "./activeRuns";

describe("countActiveDownloads", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("reads the running transfer count with the instance token", async () => {
    const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () =>
      Response.json({ active: 3 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    expect(await countActiveDownloads("http://api", "tok")).toBe(3);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe("http://api/api/downloads/active");
    expect(new Headers(init?.headers).get("x-zibby-instance-token")).toBe("tok");
  });

  it("never reads a refusal or a malformed body as zero", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 500 })),
    );
    await expect(countActiveDownloads("http://api")).rejects.toThrow(/500/);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ nope: true })),
    );
    await expect(countActiveDownloads("http://api")).rejects.toThrow();
  });

  it("counts a refused connection as zero", async () => {
    const refused = Object.assign(new TypeError("fetch failed"), {
      cause: { code: "ECONNREFUSED" },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw refused;
      }),
    );
    expect(await countActiveDownloads("http://api")).toBe(0);
  });
});
