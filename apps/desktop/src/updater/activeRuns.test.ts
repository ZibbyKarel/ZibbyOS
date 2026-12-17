import { createServer } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { countBusyRuns, fetchBusyRunCount } from "./activeRuns";

describe("countBusyRuns", () => {
  it("counts only runs a restart would kill", () => {
    const runs = [
      { status: "running" },
      { status: "pending" },
      { status: "done" },
      { status: "awaiting-approval" },
      { status: "queued" },
      { status: "paused" },
    ];
    expect(countBusyRuns(runs)).toBe(2);
  });

  it("treats a non-array body as no runs", () => {
    expect(countBusyRuns({ error: "x" })).toBe(0);
  });
});

describe("fetchBusyRunCount", () => {
  afterEach(() => vi.unstubAllGlobals());

  function stubFetch(res: Response | Error) {
    const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async (url) => {
      if (res instanceof Error) throw res;
      // The downloads check answers "none" so these tests stay about the runs.
      return String(url).endsWith("/api/downloads/active") ? Response.json({ active: 0 }) : res;
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("sends the instance token header when given one", async () => {
    const fetchMock = stubFetch(Response.json([{ status: "running" }]));
    expect(await fetchBusyRunCount("http://api", "tok")).toBe(1);
    const [url, init] = fetchMock.mock.calls.find(([u]) => u.endsWith("/api/tasks/runs")) ?? [];
    expect(url).toBe("http://api/api/tasks/runs");
    expect(new Headers(init?.headers).get("x-zibby-instance-token")).toBe("tok");
  });

  it("never reads a refusal as 'no busy runs'", async () => {
    stubFetch(new Response("{}", { status: 401 }));
    await expect(fetchBusyRunCount("http://api", "wrong")).rejects.toThrow(/401/);
    stubFetch(new Response("{}", { status: 500 }));
    await expect(fetchBusyRunCount("http://api")).rejects.toThrow(/500/);
  });

  it("counts a refused connection (API not running) as zero", async () => {
    const server = createServer();
    const port = await new Promise<number>((resolve) =>
      server.listen(0, "127.0.0.1", () => resolve((server.address() as { port: number }).port)),
    );
    await new Promise((r) => server.close(r));
    // Real fetch: localhost resolves to both families, so the cause is an AggregateError.
    expect(await fetchBusyRunCount(`http://localhost:${port}`, "tok")).toBe(0);
    expect(await fetchBusyRunCount(`http://127.0.0.1:${port}`, "tok")).toBe(0);
  });

  it("treats a timeout or any other network failure as unknown, not zero", async () => {
    stubFetch(new DOMException("The operation timed out.", "TimeoutError"));
    await expect(fetchBusyRunCount("http://api", "tok")).rejects.toThrow(/timed out/);
    stubFetch(new TypeError("fetch failed"));
    await expect(fetchBusyRunCount("http://api", "tok")).rejects.toThrow(/fetch failed/);
  });
});

describe("fetchBusyRunCount with downloads", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("adds the running downloads to the busy runs", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        String(url).endsWith("/api/downloads/active")
          ? Response.json({ active: 2 })
          : Response.json([{ status: "running" }]),
      ),
    );
    expect(await fetchBusyRunCount("http://api", "tok")).toBe(3);
  });

  it("is unknown (rejects) when the downloads check is refused", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        String(url).endsWith("/api/downloads/active")
          ? new Response("{}", { status: 401 })
          : Response.json([]),
      ),
    );
    await expect(fetchBusyRunCount("http://api")).rejects.toThrow(/401/);
  });
});
