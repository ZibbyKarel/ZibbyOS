import { NO_CREDENTIALS } from "../integrations/credential-kind";
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { Integration } from "@zibby/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeSystemConfigStore } from "../system/system-config.fixture";
import { GithubCiMonitor } from "./github-ci.monitor";
import { type MonitorAdapter, MonitorAdapterRegistry } from "./monitor-adapter";
import { MonitorEventStore } from "./monitor-event.store";
import { MonitorWatcherService } from "./monitor-watcher.service";
import { SentryMonitor } from "./sentry.monitor";

const fakeLogger = {
  child: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
};
const fakeTrace = { getTraceId: () => undefined, run: (_c: unknown, fn: () => unknown) => fn() };

const GH: Integration = {
  id: "acme-github",
  kind: "github",
  companyId: "acme-co",
  enabled: true,
  status: "connected",
  hasCredentials: true,
  config: { kind: "github", streams: ["ci"], username: "octocat" },
};
/** GH serves project `acme` on `acme/app`: its monitor state lives under the per-repo key. */
const GH_KEY = `${GH.id}--acme-app`;
const SERVES_ACME = { githubRepoTargets: async () => new Map([["acme/app", ["acme"]]]) };

const ALERT = {
  id: "ci-acme-app-42-1",
  kind: "ci-run-failed" as const,
  title: "CI red: build.yml failed on main",
  detail: "Conclusion: failure",
  url: "https://github.com/acme/app/actions/runs/42",
  occurredAt: "2026-07-02T08:12:00.000Z",
};

/** A scriptable adapter — also the "second monitor drops in" seam proof. */
function fakeAdapter(
  kind: string,
  wants: (i: Integration) => boolean,
): MonitorAdapter & {
  poll: ReturnType<typeof vi.fn>;
} {
  return {
    kind,
    wants,
    poll: vi.fn(async () => ({ events: [ALERT], cursor: "C1" })),
  };
}

describe("MonitorWatcherService", () => {
  let dir: string;
  let store: MonitorEventStore;
  let registry: MonitorAdapterRegistry;
  let integrations: { list: ReturnType<typeof vi.fn> };
  let credentials: { read: ReturnType<typeof vi.fn> };
  let scheduler: { createTask: ReturnType<typeof vi.fn> };
  let activity: { record: ReturnType<typeof vi.fn> };

  const makeWatcher = (resolvedProjects: unknown = SERVES_ACME) =>
    new MonitorWatcherService(
      integrations as never,
      credentials as never,
      registry,
      store,
      scheduler as never,
      activity as never,
      fakeSystemConfigStore(),
      fakeTrace as never,
      // F6c watcher-health registry double — registration is exercised in the
      // base/e2e specs, not here.
      { register: () => {} } as never,
      fakeLogger as never,
      resolvedProjects as never,
    );

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "monitor-watch-"));
    store = new MonitorEventStore(dir);
    await store.onModuleInit();
    registry = new MonitorAdapterRegistry();
    integrations = { list: vi.fn(async () => [GH]) };
    credentials = { read: vi.fn(async () => ({ token: "ghp_x" })) };
    scheduler = {
      createTask: vi.fn(async () => ({ outcome: "dispatched", task: { id: "task_9" } })),
    };
    activity = { record: vi.fn(async () => {}) };
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  it("a new alert is persisted, recorded, and dispatched with the owning project", async () => {
    const adapter = fakeAdapter("github-ci", (i) => i.id === GH.id);
    registry.register(adapter);

    const ingested = await makeWatcher().tick();

    expect(ingested).toEqual([ALERT.id]);
    const stored = await store.get(ALERT.id);
    expect(stored.state).toBe("handled");
    expect(stored.taskId).toBe("task_9");
    expect(stored.projectId).toBe("acme");
    // The investigation rides the ordinary scheduler with the trusted project.
    expect(scheduler.createTask).toHaveBeenCalledWith(
      expect.objectContaining({ title: ALERT.title }),
      expect.any(Number),
      "acme",
    );
    expect(activity.record).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "monitor-alert" }),
    );
    // Cursor advanced only after the event persisted.
    expect(await store.readCursor(GH_KEY, "github-ci")).toBe("C1");
  });

  it("a repo-less company github integration is polled per inheriting repo, cursors keyed per repo (phase 129)", async () => {
    const company: Integration = {
      ...GH,
      id: "co-github",
      companyId: "co",
      config: { kind: "github", streams: ["ci"], username: "octocat" },
    };
    integrations.list.mockResolvedValue([company]);
    const repos: Array<string | undefined> = [];
    const adapter = fakeAdapter("github-ci", () => true);
    adapter.poll.mockImplementation(async (i: Integration) => {
      const repo = i.config.kind === "github" ? i.config.repo : undefined;
      repos.push(repo);
      return {
        events: [{ ...ALERT, id: `ci-${repo?.replace("/", "-")}-42-1` }],
        cursor: `C-${repo}`,
        status: {
          state: "red",
          sinceAt: ALERT.occurredAt,
          checkedAt: ALERT.occurredAt,
          summary: "x",
        },
      };
    });
    registry.register(adapter);
    const resolved = {
      githubRepoTargets: async () =>
        new Map([
          ["co/web", ["web", "web-2"]],
          ["co/api", ["api"]],
        ]),
    };

    await makeWatcher(resolved).tick();

    expect(repos).toEqual(["co/web", "co/api"]);
    expect(await store.readCursor("co-github--co-web", "github-ci")).toBe("C-co/web");
    expect(await store.readCursor("co-github--co-api", "github-ci")).toBe("C-co/api");
    expect(await store.readCursor("co-github", "github-ci")).toBeUndefined();
    expect((await store.get("ci-co-web-42-1")).projectId).toBe("web");
    expect((await store.get("ci-co-api-42-1")).projectId).toBe("api");
    const statuses = await store.listStatuses();
    expect(statuses.map((st) => st.projectId).sort()).toEqual(["api", "web"]);
  });

  it("a gitlab integration is polled without a stored credential, repo-less company ones per inheriting repo", async () => {
    const company: Integration = {
      ...GH,
      id: "co-gitlab",
      kind: "gitlab",
      companyId: "co",
      config: { kind: "gitlab", host: "gl.example.com", streams: ["ci"], username: "karel.zibar" },
    };
    integrations.list.mockResolvedValue([company]);
    credentials.read.mockResolvedValue(null); // gitlab keeps none — must not be skipped
    const seen: Array<{ repo?: string; creds: unknown }> = [];
    const adapter = fakeAdapter("gitlab-ci", () => true);
    adapter.poll.mockImplementation(async (i: Integration, creds: unknown) => {
      seen.push({ ...(i.config.kind === "gitlab" ? { repo: i.config.repo } : {}), creds });
      return { events: [], cursor: "C" };
    });
    registry.register(adapter);
    const resolved = { gitlabRepoTargets: async () => new Map([["grp/sub/web", ["web"]]]) };

    await makeWatcher(resolved).tick();

    expect(credentials.read).not.toHaveBeenCalled();
    expect(seen).toEqual([{ repo: "grp/sub/web", creds: NO_CREDENTIALS }]);
    expect(await store.readCursor("co-gitlab--grp-sub-web", "gitlab-ci")).toBe("C");
  });

  it("multi-company: an integration whose company is not in machine.companies is not polled", async () => {
    const adapter = fakeAdapter("github-ci", (i) => i.id === GH.id);
    registry.register(adapter);
    const watcher = (companies: string[]) =>
      new MonitorWatcherService(
        integrations as never,
        credentials as never,
        registry,
        store,
        scheduler as never,
        activity as never,
        fakeSystemConfigStore(),
        fakeTrace as never,
        { register: () => {} } as never,
        fakeLogger as never,
        SERVES_ACME as never,
        { read: async () => ({ cloneRoot: "/c", generatedRoot: "/g", companies }) } as never,
      );

    expect(await watcher(["other-co"]).tick()).toEqual([]);
    expect(adapter.poll).not.toHaveBeenCalled();
    expect(await watcher(["acme-co"]).tick()).toEqual([ALERT.id]);
  });

  it("a re-poll of the same alert is a dedup no-op (no second task, no second record)", async () => {
    registry.register(fakeAdapter("github-ci", () => true));
    const watcher = makeWatcher();
    await watcher.tick();
    scheduler.createTask.mockClear();
    activity.record.mockClear();

    const second = await watcher.tick();

    expect(second).toEqual([]);
    expect(scheduler.createTask).not.toHaveBeenCalled();
    expect(activity.record).not.toHaveBeenCalled();
  });

  it("dispatch failure leaves the alert `new`; the next tick retries it", async () => {
    registry.register(fakeAdapter("github-ci", () => true));
    scheduler.createTask.mockRejectedValueOnce(new Error("empty catalog"));
    const watcher = makeWatcher();

    await watcher.tick();
    expect((await store.get(ALERT.id)).state).toBe("new");

    await watcher.tick(); // retryUnhandled re-drives it
    expect((await store.get(ALERT.id)).state).toBe("handled");
  });

  it("N4b: a poll's status snapshot persists attributed to the integration/project", async () => {
    const adapter = fakeAdapter("github-ci", () => true);
    adapter.poll.mockResolvedValue({
      events: [],
      cursor: "C1",
      status: {
        state: "red" as const,
        sinceAt: "2026-07-02T08:00:00.000Z",
        checkedAt: "2026-07-02T08:12:00.000Z",
        summary: "build.yml failed on main",
      },
    });
    registry.register(adapter);

    await makeWatcher().tick();

    expect(await store.listStatuses()).toEqual([
      expect.objectContaining({
        integrationId: GH.id,
        projectId: "acme",
        adapterKind: "github-ci",
        state: "red",
      }),
    ]);
    // Status is silent Tier-1 state — no alert, no activity, no task.
    expect(activity.record).not.toHaveBeenCalled();
    expect(scheduler.createTask).not.toHaveBeenCalled();
  });

  it("a second monitor plugs into the registry without touching the watcher (Sentry seam)", async () => {
    const ci = fakeAdapter("github-ci", () => true);
    const sentry = fakeAdapter("fake-sentry", () => true);
    sentry.poll.mockResolvedValue({
      events: [{ ...ALERT, id: "sentry-1", title: "Error spike" }],
      cursor: "S1",
    });
    registry.register(ci);
    registry.register(sentry);

    const ingested = await makeWatcher().tick();

    expect(ingested.sort()).toEqual([ALERT.id, "sentry-1"].sort());
    // Each adapter keeps its own cursor namespace on the same integration.
    expect(await store.readCursor(GH_KEY, "github-ci")).toBe("C1");
    expect(await store.readCursor(GH_KEY, "fake-sentry")).toBe("S1");
  });

  // NS2 F7a — real second monitor, not a fake stand-in: proves the seam holds
  // for the actual SentryMonitor + GithubCiMonitor pair.
  it("a Sentry integration ingests an error-unresolved event with the Sentry (not CI) instruction", async () => {
    const SENTRY: Integration = {
      id: "acme-sentry",
      kind: "sentry",
      companyId: "acme-co",
      enabled: true,
      status: "connected",
      hasCredentials: true,
      config: { kind: "sentry", org: "acme", project: "backend", minLevel: "error" },
    };
    integrations.list.mockResolvedValue([SENTRY]);
    credentials.read.mockResolvedValue({ token: "sntrys_x" });
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => [
        {
          id: "123",
          title: "TypeError in checkout",
          culprit: "checkout()",
          level: "error",
          permalink: "https://sentry.io/organizations/acme/issues/123/",
          firstSeen: "2026-07-02T08:00:00Z",
          count: "3",
        },
      ],
    })) as unknown as typeof fetch;
    registry.register(new SentryMonitor(fetchImpl));

    await makeWatcher().tick();

    const stored = await store.get("sentry-acme-backend-123");
    expect(stored.kind).toBe("error-unresolved");
    expect(stored.state).toBe("handled");
    expect(scheduler.createTask).toHaveBeenCalledWith(
      expect.objectContaining({
        text: expect.stringContaining("Investigate the Sentry error"),
      }),
      expect.any(Number),
      // A Sentry account has no project attribution (no repo to derive one from).
      undefined,
    );
    expect(stored.projectId).toBeUndefined();
    expect(scheduler.createTask).not.toHaveBeenCalledWith(
      expect.objectContaining({ text: expect.stringContaining("failing CI run") }),
      expect.anything(),
      expect.anything(),
    );
  });

  it("second-adapter-registers-with-zero-ingestion-change: real GithubCiMonitor + SentryMonitor each yield their own event via forIntegration", async () => {
    const SENTRY: Integration = {
      id: "acme-sentry",
      kind: "sentry",
      companyId: "acme-co",
      enabled: true,
      status: "connected",
      hasCredentials: true,
      config: { kind: "sentry", org: "acme", project: "backend", minLevel: "error" },
    };
    integrations.list.mockResolvedValue([GH, SENTRY]);
    credentials.read.mockImplementation(async (id: string) =>
      id === GH.id ? { token: "ghp_x" } : { token: "sntrys_x" },
    );
    const ciFetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        workflow_runs: [
          {
            id: 1,
            run_attempt: 1,
            status: "completed",
            conclusion: "failure",
            created_at: "2026-07-02T08:00:00Z",
            updated_at: "2026-07-02T08:00:00Z",
          },
        ],
      }),
    })) as unknown as typeof fetch;
    const sentryFetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => [
        { id: "9", title: "boom", level: "error", firstSeen: "2026-07-02T08:00:00Z" },
      ],
    })) as unknown as typeof fetch;
    registry.register(new GithubCiMonitor(ciFetch));
    registry.register(new SentryMonitor(sentryFetch));

    const ingested = await makeWatcher().tick();

    expect(ingested.sort()).toEqual(["ci-acme-app-1-1", "sentry-acme-backend-9"].sort());
  });

  it("one failing adapter never blocks the others; nothing wants → no poll at all", async () => {
    const broken = fakeAdapter("github-ci", () => true);
    broken.poll.mockRejectedValue(new Error("boom"));
    const healthy = fakeAdapter("fake-sentry", () => true);
    healthy.poll.mockResolvedValue({ events: [{ ...ALERT, id: "ok-1" }], cursor: "S1" });
    registry.register(broken);
    registry.register(healthy);
    process.env.TEST_MONITOR_POLL_RETRIES = "0";
    try {
      const ingested = await makeWatcher().tick();
      expect(ingested).toEqual(["ok-1"]);
    } finally {
      delete process.env.TEST_MONITOR_POLL_RETRIES;
    }

    // A disabled integration (or one no adapter wants) polls nothing.
    integrations.list.mockResolvedValue([{ ...GH, enabled: false }]);
    healthy.poll.mockClear();
    await makeWatcher().tick();
    expect(healthy.poll).not.toHaveBeenCalled();
  });

  it("T7 — two rapid timer-driven firings run tick() once (TickingWatcherBase guard)", async () => {
    const watcher = makeWatcher();
    let resolveFirst: () => void = () => {};
    const deferred = new Promise<void>((resolve) => {
      resolveFirst = resolve;
    });
    const tickSpy = vi.spyOn(watcher, "tick").mockImplementation(async () => {
      await deferred;
      return [];
    });
    const guardedTick = () =>
      (watcher as unknown as { guardedTick(): Promise<void> }).guardedTick();

    const first = guardedTick();
    const second = guardedTick();
    await second; // skipped — resolves without waiting on the first
    expect(tickSpy).toHaveBeenCalledTimes(1);

    resolveFirst();
    await first;
    expect(tickSpy).toHaveBeenCalledTimes(1); // still once — the skipped firing never ran tick()
  });
});
