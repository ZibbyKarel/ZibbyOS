import { mkdtemp, readFile, readdir, realpath, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Logger } from "@nestjs/common";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeWebshare } from "../../../test/fake-webshare";
import * as instanceRole from "../../shared/instance-role";
import { DownloadHttp } from "../download-http";
import { WebshareProvider } from "../providers/webshare.provider";
import { DownloadAccountStore } from "./download-account.store";
import { DownloadAccountsService } from "./download-accounts.service";

const USER = "op@example.com";
const PASSWORD = "Hodně tajné 1";

describe("DownloadAccountsService", () => {
  let root: string;
  let fake: FakeWebshare;

  beforeEach(async () => {
    root = await realpath(await mkdtemp(path.join(os.tmpdir(), "dl-accounts-")));
    fake = await new FakeWebshare().listen();
    fake.addUser(USER, PASSWORD);
  });
  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    await fake.close();
    await rm(root, { recursive: true, force: true });
  });

  const dir = () => path.join(root, "credentials");
  let provider: WebshareProvider;
  async function boot() {
    provider = new WebshareProvider(new DownloadHttp(fake.transport));
    const service = new DownloadAccountsService(new DownloadAccountStore(dir()), [provider]);
    await service.onModuleInit();
    return service;
  }
  const status = (service: DownloadAccountsService) => service.list()[0];
  const later = (ms: number) => {
    const time = Date.now() + ms;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(time);
  };

  it("logs in, reports a free account and stores only a digest, owner-readable", async () => {
    const service = await boot();
    expect(status(service)).toMatchObject({ state: "none", mode: "anonymous" });
    expect(await service.acquire("webshare")).toBeNull();
    const set = await service.set("webshare", { username: USER, password: PASSWORD });
    expect(set).toEqual({
      providerId: "webshare",
      providerName: "Webshare",
      state: "logged-in",
      accountType: "free",
      mode: "account",
      lastError: null,
      checkedAt: expect.any(String),
      resume: "unverified",
    });
    const file = path.join(dir(), "webshare.json");
    const raw = await readFile(file, "utf8");
    expect(raw).not.toContain(PASSWORD);
    expect(raw).not.toContain("token-");
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect((await stat(dir())).mode & 0o777).toBe(0o700);
  });

  it("recognises a premium account", async () => {
    fake.addUser(USER, PASSWORD, true);
    const service = await boot();
    const set = await service.set("webshare", { username: USER, password: PASSWORD });
    expect(set.accountType).toBe("premium");
  });

  it("stores nothing and keeps the working account when new credentials are refused", async () => {
    const service = await boot();
    await expect(
      service.set("webshare", { username: "nobody", password: PASSWORD }),
    ).rejects.toMatchObject({ reason: "invalid-credentials" });
    expect(await readdir(dir()).catch(() => [])).toEqual([]);
    await service.set("webshare", { username: USER, password: PASSWORD });
    await expect(
      service.set("webshare", { username: USER, password: "wrong" }),
    ).rejects.toMatchObject({ reason: "invalid-credentials" });
    expect(status(service)).toMatchObject({ state: "logged-in", mode: "account" });
  });

  it("logs in again after a restart and shares one login between parallel downloads", async () => {
    await (await boot()).set("webshare", { username: USER, password: PASSWORD });
    const service = await boot();
    expect(status(service)).toMatchObject({ state: "unchecked", mode: "account" });
    const before = fake.count("login");
    const all = await Promise.all([1, 2, 3].map(() => service.acquire("webshare")));
    expect(all.every((a) => a !== null)).toBe(true);
    expect(fake.count("login")).toBe(before + 1);
  });

  it("an expired session logs in again exactly once", async () => {
    const service = await boot();
    await service.set("webshare", { username: USER, password: PASSWORD });
    fake.expireTokens();
    later(11 * 60_000);
    expect(await service.acquire("webshare")).not.toBeNull();
    expect(fake.count("login")).toBe(2);
    expect(status(service)?.state).toBe("logged-in");
  });

  it("a login the provider then rejects ends in anonymous mode, visibly and without a loop", async () => {
    const service = await boot();
    await service.set("webshare", { username: USER, password: PASSWORD });
    fake.expireTokens();
    fake.rejectTokens = true;
    later(11 * 60_000);
    for (let i = 0; i < 3; i++) expect(await service.acquire("webshare")).toBeNull();
    expect(fake.count("login")).toBe(2);
    expect(status(service)).toMatchObject({
      state: "error",
      mode: "anonymous",
      lastError: { reason: "session-rejected" },
    });
  });

  it.each([
    ["LOGIN_FATAL_1", "invalid-credentials", "invalid-credentials"],
    ["LOGIN_FATAL_3", "error", "account-disabled"],
    ["SOMETHING_NEW", "invalid-credentials", "invalid-credentials"],
  ])("%s stops for good until the operator tests or sets", async (code, state, reason) => {
    await (await boot()).set("webshare", { username: USER, password: PASSWORD });
    const service = await boot();
    fake.loginError = code;
    const before = fake.count("login");
    for (let i = 0; i < 3; i++) {
      expect(await service.acquire("webshare")).toBeNull();
      later(24 * 60 * 60_000);
    }
    expect(fake.count("login")).toBe(before + 1);
    expect(status(service)).toMatchObject({ state, mode: "anonymous", lastError: { reason } });
    expect((await service.test("webshare")).state).toBe(state);
    expect(fake.count("login")).toBe(before + 2);
    fake.loginError = null;
    expect(await service.test("webshare")).toMatchObject({ state: "logged-in", lastError: null });
  });

  it("an unreachable provider is an error of the attempt, not of the account", async () => {
    await (await boot()).set("webshare", { username: USER, password: PASSWORD });
    const offline = new DownloadAccountsService(new DownloadAccountStore(dir()), [
      new WebshareProvider(new DownloadHttp(() => Promise.reject(new Error("down")))),
    ]);
    await offline.onModuleInit();
    await expect(offline.acquire("webshare")).rejects.toMatchObject({ reason: "network" });
    expect(status(offline)).toMatchObject({
      state: "error",
      mode: "account",
      lastError: { reason: "network" },
    });
  });

  it("remove forgets the account and its file", async () => {
    const service = await boot();
    await service.set("webshare", { username: USER, password: PASSWORD });
    expect(await service.remove("webshare")).toMatchObject({ state: "none", mode: "anonymous" });
    expect(await readdir(dir())).toEqual([]);
    expect(await service.acquire("webshare")).toBeNull();
    await service.recordResume("webshare", true);
    expect(await readdir(dir())).toEqual([]);
    await expect(service.test("webshare")).rejects.toThrow(/No account/);
  });

  it("tracks resume: unverified, then what really happened; new credentials start over", async () => {
    const service = await boot();
    await service.set("webshare", { username: USER, password: PASSWORD });
    expect(service.canResume("webshare")).toBe(true);
    await service.recordResume("webshare", false);
    expect(status(service)?.resume).toBe("rejected");
    expect(service.canResume("webshare")).toBe(false);
    expect((await service.test("webshare")).resume).toBe("unverified");
    await service.recordResume("webshare", true);
    await service.recordResume("webshare", false);
    expect(status(await boot())?.resume).toBe("verified");
  });

  it("never logs a credential, and a secondary instance changes nothing", async () => {
    const logged: unknown[] = [];
    for (const level of ["log", "warn", "error", "debug"] as const)
      vi.spyOn(Logger.prototype, level).mockImplementation((...args) => void logged.push(args));
    const service = await boot();
    await service.set("webshare", { username: USER, password: PASSWORD });
    fake.loginError = "LOGIN_FATAL_1";
    await service.test("webshare");
    const secret = JSON.parse(await readFile(path.join(dir(), "webshare.json"), "utf8")) as {
      secret: { digest: string };
    };
    const visible = JSON.stringify([logged, service.list()]);
    expect(logged.length).toBeGreaterThan(0);
    for (const hidden of [USER, PASSWORD, secret.secret.digest, "token-"])
      expect(visible).not.toContain(hidden);
    vi.spyOn(instanceRole, "isPrimaryInstance").mockReturnValue(false);
    await expect(service.remove("webshare")).rejects.toThrow(/primary/);
  });

  it("stops waiting for its turn when the download is paused or cancelled", async () => {
    const service = await boot();
    await service.set("webshare", { username: USER, password: PASSWORD });
    later(11 * 60_000);
    // The first download's re-check hangs, as a slow provider would.
    let release: (() => void) | undefined;
    vi.spyOn(provider.login as NonNullable<typeof provider.login>, "check").mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () => resolve("free");
        }),
    );
    const slow = service.acquire("webshare");
    await Promise.resolve();
    const abort = new AbortController();
    const waiting = service.acquire("webshare", abort.signal);
    const outcome = expect(waiting).rejects.toThrow(/abort/i);
    abort.abort();
    await outcome;
    // The queue is not stuck: the next caller still gets its turn once the first is done.
    release?.();
    expect(await slow).not.toBeNull();
    expect(await service.acquire("webshare", new AbortController().signal)).not.toBeNull();
  });

  it("forgets a session on request, but only the one that was reported", async () => {
    const service = await boot();
    await service.set("webshare", { username: USER, password: PASSWORD });
    const used = await service.acquire("webshare");
    expect(fake.count("login")).toBe(1);
    await service.invalidate("webshare", { stale: "x" } as never);
    await service.acquire("webshare");
    expect(fake.count("login")).toBe(1);
    await service.invalidate("webshare", used as never);
    const again = await service.acquire("webshare");
    expect(fake.count("login")).toBe(2);
    expect(again).not.toBe(used);
  });
});
