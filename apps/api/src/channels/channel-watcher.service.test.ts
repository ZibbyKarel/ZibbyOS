import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { ModuleRef } from "@nestjs/core";
import type { CreateIntegrationInput, Integration } from "@zibby/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CredentialsStore } from "../integrations/credentials.store";
import { IntegrationsStorageService } from "../integrations/integrations.storage.service";
import { fakeSystemConfigStore } from "../system/system-config.fixture";
import type { ChannelAdapter, PollContext, PollResult } from "./adapters/adapter";
import { MAX_ZIBBY_PR_READS } from "./adapters/adapter";
import { AdapterRegistry } from "./adapters/adapter-registry";
import { ChannelEventsService } from "./channel-events.service";
import { ChannelItemStore } from "./channel-item.store";
import { ChannelWatcherService, GITHUB_POLL_MIN_MS } from "./channel-watcher.service";

/** A registry on the fake adapter (TEST_CHANNEL_FAKE_DIR is set per-test → fake mode). */
const makeRegistry = () => new AdapterRegistry();

const fakeLogger = {
  child: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
};
const fakeTrace = { run: (_ctx: unknown, fn: () => unknown) => fn() };

const slack = (id: string): CreateIntegrationInput => ({
  id,
  kind: "slack",
  companyId: "acme",
  config: { kind: "slack", channels: ["C1"] },
});

const github = (id: string): CreateIntegrationInput => ({
  id,
  kind: "github",
  companyId: "acme",
  config: { kind: "github", streams: ["issues", "pulls"], username: "karel" },
});

/** A fake `ModuleRef.get` — the escape hatch `zibbyPrNumbersFor` resolves
 * `ZibbyPrLocator` through, and `pollOne` the `ResolvedProjectService` (here: a github
 * account serving one project, `acme-app` on `acme/app`). `locator` absent simulates the
 * provider not being reachable (e.g. `ChannelsModule` alone, no `ReviewLearningModule`
 * up) by throwing, exercising the fail-open path. */
function fakeModuleRef(locator?: { numbersFor: (projectId: string) => Promise<number[]> }) {
  const resolved = { githubRepoTargets: async () => new Map([["acme/app", ["acme-app"]]]) };
  return {
    get: (token: { name?: string }) => {
      if (token.name === "ResolvedProjectService") return resolved;
      if (!locator) throw new Error("ZibbyPrLocator not reachable in this test");
      return locator;
    },
  } as unknown as ModuleRef;
}

/** A registry whose `resolve` returns a spy adapter recording every `poll()` call
 * (including the `ctx` argument) instead of doing real work — used to assert what
 * `pollOne` hands the adapter, independent of any adapter's own poll behaviour. */
function spyRegistry(
  calls: Array<{ integrationId: string; ctx: PollContext | undefined }>,
  result: PollResult = { items: [], cursor: undefined },
) {
  const adapter: ChannelAdapter = {
    kind: "fake",
    test: async () => ({ ok: true, detail: "spy" }),
    poll: (integration: Integration, _creds, _cursor, ctx): Promise<PollResult> => {
      calls.push({ integrationId: integration.id, ctx });
      return Promise.resolve(result);
    },
    send: async () => {},
  };
  return { resolve: () => adapter } as unknown as AdapterRegistry;
}

describe("ChannelWatcherService", () => {
  let root: string;
  let integrationsDir: string;
  let credentialsDir: string;
  let channelsDir: string;
  let fakeDir: string;
  let integrations: IntegrationsStorageService;
  let credentials: CredentialsStore;
  let store: ChannelItemStore;
  let events: ChannelEventsService;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "watcher-test-"));
    integrationsDir = path.join(root, "integrations");
    credentialsDir = path.join(root, "credentials");
    channelsDir = path.join(root, "channels");
    fakeDir = path.join(root, "fake");
    integrations = new IntegrationsStorageService(
      integrationsDir,
      path.join(root, "integration-state"),
    );
    credentials = new CredentialsStore(credentialsDir);
    store = new ChannelItemStore(channelsDir);
    events = new ChannelEventsService();
    await Promise.all([
      integrations.onModuleInit(),
      credentials.onModuleInit(),
      store.onModuleInit(),
    ]);
    process.env.TEST_CHANNEL_FAKE_DIR = fakeDir;
  });
  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    delete process.env.TEST_CHANNEL_FAKE_DIR;
  });

  /** Seed a fixture message file for an integration under the fake dir. */
  async function seed(integrationId: string, name: string, text: string) {
    const dir = path.join(fakeDir, integrationId);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(
      path.join(dir, name),
      JSON.stringify({ text, receivedAt: "2026-06-12T00:00:00.000Z" }),
    );
  }

  function makeWatcher(
    registry: AdapterRegistry,
    moduleRef: ModuleRef = fakeModuleRef(),
    flow?: unknown,
  ) {
    return new ChannelWatcherService(
      integrations,
      credentials,
      registry,
      store,
      events,
      fakeLogger as never,
      fakeTrace as never,
      { record: async () => {} } as never,
      fakeSystemConfigStore(),
      // F6c watcher-health registry double — registration is exercised in the
      // base/e2e specs, not here.
      { register: () => {} } as never,
      moduleRef,
      flow as never,
    );
  }

  // A reply research can run for minutes (MAX_PER_SWEEP × RESEARCH_TIMEOUT_MS ≈ 10 min).
  // Awaiting it inside the tick would block every integration poll for that whole
  // window — and `guardedTick` skips overlapping ticks while `lastTickAt` is stamped at
  // tick START, so health would still read `ok` through ~20 skipped ticks.
  describe("the reply-draft sweep runs alongside the poll loop, not in front of it", () => {
    function gatedFlow() {
      let release!: () => void;
      const gate = new Promise<void>((r) => {
        release = r;
      });
      const sweepDrafts = vi.fn(() => gate);
      const flow = {
        sweepOutcomes: async () => {},
        sweepDrafts,
        handle: async (i: unknown) => i,
      };
      return { flow, sweepDrafts, release: () => release() };
    }

    it("does not block the tick on a slow sweep", async () => {
      const { flow, sweepDrafts, release } = gatedFlow();
      const watcher = makeWatcher(makeRegistry(), fakeModuleRef(), flow);

      // resolves even though the sweep is still unresolved
      await watcher.tick();
      expect(sweepDrafts).toHaveBeenCalledTimes(1);
      release();
    });

    it("does not start a second sweep while one is still in flight", async () => {
      const { flow, sweepDrafts, release } = gatedFlow();
      const watcher = makeWatcher(makeRegistry(), fakeModuleRef(), flow);

      await watcher.tick();
      await watcher.tick();
      expect(sweepDrafts).toHaveBeenCalledTimes(1);
      release();
    });

    it("sweeps again on the next tick once the previous sweep finished", async () => {
      const { flow, sweepDrafts, release } = gatedFlow();
      const watcher = makeWatcher(makeRegistry(), fakeModuleRef(), flow);

      await watcher.tick();
      release();
      await new Promise((r) => setImmediate(r)); // let the in-flight flag reset
      await watcher.tick();
      expect(sweepDrafts).toHaveBeenCalledTimes(2);
    });
  });

  it("persists polled messages as `new` and advances the cursor after persist", async () => {
    await integrations.create(slack("team"));
    await credentials.write("team", { token: "xoxb-1" });
    await seed("team", "001.json", "bug report");
    const watcher = makeWatcher(makeRegistry());

    const ids = await watcher.tick();
    expect(ids.length).toBe(1);
    const items = await store.list({ integrationId: "team" });
    expect(items[0]!.state).toBe("new");
    expect(items[0]!.text).toBe("bug report");
    expect(await store.readCursor("team")).toBe("001.json");
  });

  it("does not duplicate on a second tick (dedup + cursor honored)", async () => {
    await integrations.create(slack("team"));
    await credentials.write("team", { token: "xoxb-1" });
    await seed("team", "001.json", "first");
    const watcher = makeWatcher(makeRegistry());

    await watcher.tick();
    const second = await watcher.tick();
    expect(second).toEqual([]); // nothing new ingested
    expect((await store.list({ integrationId: "team" })).length).toBe(1);
  });

  it("skips disabled and credential-less integrations", async () => {
    await integrations.create({ ...slack("disabled"), enabled: false });
    await credentials.write("disabled", { token: "xoxb-1" });
    await seed("disabled", "001.json", "ignored");

    await integrations.create(slack("nocreds"));
    await seed("nocreds", "001.json", "ignored");

    const watcher = makeWatcher(makeRegistry());
    expect(await watcher.tick()).toEqual([]);
    expect((await store.list()).length).toBe(0);
  });

  it("polls a gitlab integration with no stored credential", async () => {
    await integrations.create({
      id: "gl",
      kind: "gitlab",
      config: {
        kind: "gitlab",
        host: "gitlab.example.com",
        streams: ["issues", "pulls"],
        username: "karel.zibar",
      },
    });
    const calls: Array<{ integrationId: string; ctx: PollContext | undefined }> = [];
    const moduleRef = {
      get: () => ({ gitlabRepoTargets: async () => new Map([["acme/platform/app", ["a"]]]) }),
    } as unknown as ModuleRef;
    await makeWatcher(spyRegistry(calls), moduleRef).tick();
    expect(calls.map((c) => c.integrationId)).toEqual(["gl"]);
  });

  it("a repo-less company gitlab integration polls each inheriting repo", async () => {
    await integrations.create({
      id: "co-gl",
      kind: "gitlab",
      companyId: "co",
      config: {
        kind: "gitlab",
        host: "gitlab.example.com",
        streams: ["issues", "pulls"],
        username: "karel.zibar",
      },
    });
    const repos: Array<string | undefined> = [];
    const adapter: ChannelAdapter = {
      kind: "fake",
      test: async () => ({ ok: true, detail: "spy" }),
      poll: (integration: Integration): Promise<PollResult> => {
        repos.push(integration.config.kind === "gitlab" ? integration.config.repo : undefined);
        return Promise.resolve({ items: [], cursor: undefined });
      },
      send: async () => {},
    };
    const moduleRef = {
      get: () => ({
        gitlabRepoTargets: async () =>
          new Map([
            ["acme/platform/app", ["a"]],
            ["acme/other", ["b"]],
          ]),
      }),
    } as unknown as ModuleRef;
    await makeWatcher({ resolve: () => adapter } as unknown as AdapterRegistry, moduleRef).tick();
    expect(repos).toEqual(["acme/platform/app", "acme/other"]);
  });

  it("isolates a failing integration: it stamps lastError and the others still ingest", async () => {
    await integrations.create(slack("bad"));
    await credentials.write("bad", { token: "xoxb-1" });
    await integrations.create(slack("good"));
    await credentials.write("good", { token: "xoxb-1" });
    await seed("good", "001.json", "works");

    // A registry whose adapter throws for "bad" but is the real fake for "good".
    const real = makeRegistry();
    const registry = {
      resolve: (kind: "slack" | "email") => {
        const adapter = real.resolve(kind);
        return {
          ...adapter,
          poll: vi.fn((integration, creds, cursor) =>
            integration.id === "bad"
              ? Promise.reject(new Error("boom"))
              : adapter.poll(integration, creds, cursor),
          ),
        };
      },
    } as unknown as AdapterRegistry;

    const watcher = makeWatcher(registry);
    const ids = await watcher.tick();
    expect(ids).toEqual(["good-001"]);
    expect((await integrations.get("bad")).status).toBe("error");
    expect((await integrations.get("bad")).lastError).toContain("boom");
    expect((await integrations.get("good")).status).toBe("connected");
  });

  it("T7 — two rapid timer-driven firings run tick() once (TickingWatcherBase guard)", async () => {
    const watcher = makeWatcher(makeRegistry());
    let resolveFirst: () => void = () => {};
    const deferred = new Promise<void>((resolve) => {
      resolveFirst = resolve;
    });
    const tickSpy = vi.spyOn(watcher, "tick").mockImplementation(async () => {
      await deferred;
      return [];
    });
    // `tick()` itself stays public/unguarded (existing tests above call it directly);
    // the guard sits only on the timer-driven path — simulate two `setInterval`
    // firings via the base's protected entry point.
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

  it("passes zibbyPrNumbers to a github integration's poll, but not a slack integration's (phase-126a)", async () => {
    await integrations.create(github("gh"));
    await credentials.write("gh", { token: "ghp" });
    await integrations.create(slack("team"));
    await credentials.write("team", { token: "xoxb-1" });

    const calls: Array<{ integrationId: string; ctx: PollContext | undefined }> = [];
    const moduleRef = fakeModuleRef({ numbersFor: async () => [7, 9] });
    const watcher = makeWatcher(spyRegistry(calls), moduleRef);

    await watcher.tick();

    expect(calls.find((c) => c.integrationId === "gh")?.ctx).toEqual({ zibbyPrNumbers: [7, 9] });
    expect(calls.find((c) => c.integrationId === "team")?.ctx).toBeUndefined();
  });

  it("stamps the token expiry a poll reports, and keeps it when a poll reports none (todo-8)", async () => {
    await integrations.create(github("gh"));
    await credentials.write("gh", { token: "ghp" });
    const expiry = "2026-12-11T10:00:00.000Z";
    await makeWatcher(
      spyRegistry([], { items: [], cursor: undefined, tokenExpiresAt: expiry }),
    ).tick();
    expect((await integrations.get("gh")).tokenExpiresAt).toBe(expiry);

    await makeWatcher(spyRegistry([])).tick();
    expect((await integrations.get("gh")).tokenExpiresAt).toBe(expiry);
  });

  it("fails open when ZibbyPrLocator throws — the poll still runs, with an empty PR-number set", async () => {
    await integrations.create(github("gh"));
    await credentials.write("gh", { token: "ghp" });

    const calls: Array<{ integrationId: string; ctx: PollContext | undefined }> = [];
    // No locator registered — fakeModuleRef()'s `.get` throws, exercising the
    // fail-open path in `zibbyPrNumbersFor`.
    const watcher = makeWatcher(spyRegistry(calls), fakeModuleRef());

    const ids = await watcher.tick();

    expect(ids).toEqual([]); // no crash, no exhausted-retry error
    expect(calls[0]?.ctx).toEqual({ zibbyPrNumbers: [] });
    expect((await integrations.get("gh")).status).toBe("connected");
  });

  it("an account given a runtime repo scope unions the PR numbers of its same-repo served projects (phase 128)", async () => {
    // `config.repo` is never stored by the API (create/update reject it); this is the
    // runtime-scope path a scoped copy takes.
    await integrations.create({
      ...github("co-gh"),
      config: { kind: "github", repo: "acme/app", streams: ["issues", "pulls"], username: "karel" },
    });
    await credentials.write("co-gh", { token: "ghp" });

    const calls: Array<{ integrationId: string; ctx: PollContext | undefined }> = [];
    const numbers: Record<string, number[]> = { a: [1, 2], b: [2, 3], other: [99] };
    const moduleRef = {
      get: () => ({
        inheritingProjects: async () => [
          { id: "a", gitRemote: "git@github.com:acme/app.git" },
          { id: "b", gitRemote: "https://github.com/acme/app" },
          { id: "other", gitRemote: "https://github.com/acme/other" },
        ],
        numbersFor: async (projectId: string) => numbers[projectId] ?? [],
      }),
    } as unknown as ModuleRef;
    const watcher = makeWatcher(spyRegistry(calls), moduleRef);

    await watcher.tick();

    expect(calls[0]?.ctx).toEqual({ zibbyPrNumbers: [1, 2, 3] });
  });

  it("a repo-less company github integration polls each inheriting repo with its own cursor (phase 129)", async () => {
    await integrations.create({
      id: "co-gh",
      kind: "github",
      companyId: "co",
      config: { kind: "github", streams: ["issues", "pulls"], username: "karel" },
    });
    await credentials.write("co-gh", { token: "ghp" });

    const polled: Array<{
      repo: string | undefined;
      cursor: string | undefined;
      ctx?: PollContext;
    }> = [];
    const adapter: ChannelAdapter = {
      kind: "fake",
      test: async () => ({ ok: true, detail: "spy" }),
      poll: (integration: Integration, _creds, cursor, ctx): Promise<PollResult> => {
        const repo = integration.config.kind === "github" ? integration.config.repo : undefined;
        polled.push({ repo, cursor, ...(ctx ? { ctx } : {}) });
        return Promise.resolve({ items: [], cursor: `next-${repo}` });
      },
      send: async () => {},
    };
    const numbers: Record<string, number[]> = { a: [1], b: [2], c: [3] };
    const moduleRef = {
      get: () => ({
        githubRepoTargets: async () =>
          new Map([
            ["acme/app", ["a", "b"]],
            ["acme/other", ["c"]],
          ]),
        numbersFor: async (projectId: string) => numbers[projectId] ?? [],
      }),
    } as unknown as ModuleRef;
    const watcher = makeWatcher(
      { resolve: () => adapter } as unknown as AdapterRegistry,
      moduleRef,
    );

    const now = vi.spyOn(Date, "now");
    now.mockReturnValue(1_000_000);
    await watcher.tick();
    await watcher.tick(); // within GITHUB_POLL_MIN_MS: GitHub is not polled again
    expect(polled).toHaveLength(2);
    now.mockReturnValue(1_000_000 + GITHUB_POLL_MIN_MS);
    await watcher.tick();
    now.mockRestore();

    expect(polled.slice(0, 2)).toEqual([
      { repo: "acme/app", cursor: undefined, ctx: { zibbyPrNumbers: [1, 2] } },
      { repo: "acme/other", cursor: undefined, ctx: { zibbyPrNumbers: [3] } },
    ]);
    expect(polled.slice(2).map((p) => p.cursor)).toEqual(["next-acme/app", "next-acme/other"]);
    expect(await store.readCursor("co-gh")).toBeUndefined();
  });

  it("caps the PR-number set — the adapter turns each number into its own request", async () => {
    await integrations.create(github("gh"));
    await credentials.write("gh", { token: "ghp" });

    const overCap = Array.from({ length: MAX_ZIBBY_PR_READS + 5 }, (_, i) => i + 1);
    const calls: Array<{ integrationId: string; ctx: PollContext | undefined }> = [];
    const watcher = makeWatcher(
      spyRegistry(calls),
      fakeModuleRef({ numbersFor: async () => overCap }),
    );

    await watcher.tick();

    expect(calls[0]?.ctx?.zibbyPrNumbers).toHaveLength(MAX_ZIBBY_PR_READS);
    expect(calls[0]?.ctx?.zibbyPrNumbers).toEqual(overCap.slice(0, MAX_ZIBBY_PR_READS));
  });
});
