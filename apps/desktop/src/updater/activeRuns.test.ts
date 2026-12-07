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
    const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => {
      if (res instanceof Error) throw res;
      return res;
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("sends the instance token header when given one", async () => {
    const fetchMock = stubFetch(Response.json([{ status: "running" }]));
    expect(await fetchBusyRunCount("http://api", "tok")).toBe(1);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe("http://api/api/tasks/runs");
    expect(new Headers(init?.headers).get("x-zibby-instance-token")).toBe("tok");
  });

  it("never reads a refusal as 'no busy runs'", async () => {
    stubFetch(new Response("{}", { status: 401 }));
    await expect(fetchBusyRunCount("http://api", "wrong")).rejects.toThrow(/401/);
    stubFetch(new Response("{}", { status: 500 }));
    await expect(fetchBusyRunCount("http://api")).rejects.toThrow(/500/);
  });

  it("counts an unreachable API as zero", async () => {
    stubFetch(new TypeError("fetch failed"));
    expect(await fetchBusyRunCount("http://api", "tok")).toBe(0);
  });
});
