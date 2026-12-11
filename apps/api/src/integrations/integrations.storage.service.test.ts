import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { CreateIntegrationInput } from "@zibby/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  IntegrationConflictError,
  IntegrationNotFoundError,
  IntegrationsStorageService,
  InvalidIntegrationIdError,
} from "./integrations.storage.service";

const sample: CreateIntegrationInput = {
  id: "team-slack",
  kind: "slack",
  name: "Team Slack",
  config: { kind: "slack", channels: ["C1"] },
};
const fileFor = (dir: string, id: string) => path.join(dir, `${id}.json`);

describe("IntegrationsStorageService", () => {
  let dir: string;
  let stateDir: string;
  let service: IntegrationsStorageService;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "integrations-test-"));
    stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "integration-state-test-"));
    service = new IntegrationsStorageService(dir, stateDir);
    await service.onModuleInit();
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
    await fs.rm(stateDir, { recursive: true, force: true });
  });

  it("persists config only — never writes hasCredentials or volatile sync fields", async () => {
    const created = await service.create(sample);
    expect(created.status).toBe("disconnected");
    expect(created.enabled).toBe(true);
    const onDisk = JSON.parse(await fs.readFile(fileFor(dir, "team-slack"), "utf8"));
    expect(onDisk).not.toHaveProperty("hasCredentials");
    expect(onDisk).not.toHaveProperty("status");
    expect(onDisk).not.toHaveProperty("lastSyncAt");
    expect(onDisk).not.toHaveProperty("lastError");
    expect((await service.get("team-slack")).hasCredentials).toBe(false);
  });

  it("rejects a duplicate id", async () => {
    await service.create(sample);
    await expect(service.create(sample)).rejects.toBeInstanceOf(IntegrationConflictError);
  });

  it("404s on a missing integration", async () => {
    await expect(service.get("nope")).rejects.toBeInstanceOf(IntegrationNotFoundError);
  });

  it("stamps connection health via markSync (and clears lastError on success)", async () => {
    await service.create(sample);
    const errored = await service.markSync("team-slack", { status: "error", lastError: "boom" });
    expect(errored.status).toBe("error");
    expect(errored.lastError).toBe("boom");
    const ok = await service.markSync("team-slack", {
      status: "connected",
      lastSyncAt: "2026-06-12T00:00:00.000Z",
      lastError: undefined,
    });
    expect(ok.status).toBe("connected");
    expect(ok.lastError).toBeUndefined();
    expect(ok.lastSyncAt).toBe("2026-06-12T00:00:00.000Z");
  });

  it("persists tokenExpiresAt (incl. null = never) and keeps it across stamps that omit it", async () => {
    await service.create(sample);
    await service.markSync("team-slack", {
      status: "connected",
      tokenExpiresAt: "2026-12-11T10:00:00.000Z",
    });
    await service.markSync("team-slack", { status: "error", lastError: "boom" });
    expect((await service.get("team-slack")).tokenExpiresAt).toBe("2026-12-11T10:00:00.000Z");
    await service.markSync("team-slack", { status: "connected", tokenExpiresAt: null });
    expect((await service.get("team-slack")).tokenExpiresAt).toBeNull();
  });

  it("persists tokenScopes and keeps them across stamps that omit them", async () => {
    await service.create(sample);
    await service.markSync("team-slack", { status: "connected", tokenScopes: ["repo"] });
    await service.markSync("team-slack", { status: "error", lastError: "boom" });
    expect((await service.get("team-slack")).tokenScopes).toEqual(["repo"]);
    await service.markSync("team-slack", { status: "connected", tokenScopes: [] });
    expect((await service.get("team-slack")).tokenScopes).toEqual([]);
  });

  it("keeps sync state in the gitignored sidecar, re-attached on read", async () => {
    await service.create(sample);
    await service.markSync("team-slack", {
      status: "connected",
      lastSyncAt: "2026-06-12T00:00:00.000Z",
    });
    // The volatile state lives only in the sidecar, never in the versioned entity file.
    const sidecar = JSON.parse(await fs.readFile(fileFor(stateDir, "team-slack"), "utf8"));
    expect(sidecar.status).toBe("connected");
    expect(sidecar.lastSyncAt).toBe("2026-06-12T00:00:00.000Z");
    const onDisk = JSON.parse(await fs.readFile(fileFor(dir, "team-slack"), "utf8"));
    expect(onDisk).not.toHaveProperty("status");
    expect(onDisk).not.toHaveProperty("lastSyncAt");
    // Re-attached on read so the wire entity still carries it.
    const got = await service.get("team-slack");
    expect(got.status).toBe("connected");
    expect(got.lastSyncAt).toBe("2026-06-12T00:00:00.000Z");
    expect((await service.list())[0]?.status).toBe("connected");
  });

  it("keeps kind immutable on update", async () => {
    await service.create(sample);
    const updated = await service.update("team-slack", {
      enabled: false,
      config: { kind: "slack", channels: ["C1", "C2"] },
    });
    expect(updated.kind).toBe("slack");
    expect(updated.enabled).toBe(false);
  });

  it("companyId on update: a string moves the account, null moves it to the operator (key removed on disk)", async () => {
    await service.create(sample);
    expect((await service.update("team-slack", { companyId: "co" })).companyId).toBe("co");
    expect((await service.update("team-slack", { name: "Renamed" })).companyId).toBe("co");
    const personal = await service.update("team-slack", { companyId: null });
    expect("companyId" in personal).toBe(false);
    const onDisk = JSON.parse(await fs.readFile(fileFor(dir, "team-slack"), "utf8"));
    expect("companyId" in onDisk).toBe(false);
    expect((await service.get("team-slack")).companyId).toBeUndefined();
  });

  it("refuses unsafe ids (path traversal)", async () => {
    for (const id of ["../../evil", "foo/bar", "..", "/etc/passwd"]) {
      await expect(service.create({ ...sample, id })).rejects.toBeInstanceOf(
        InvalidIntegrationIdError,
      );
    }
  });
});
