import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LAYOUT_MARKER, VaultLayoutMigrationService } from "./vault-layout-migration.service";
import { VaultService } from "./vault.service";

describe("VaultLayoutMigrationService", () => {
  let root: string;
  let dir: string;
  let backupDir: string;
  let vault: VaultService;
  let svc: VaultLayoutMigrationService;
  const backup = vi.fn(async () => undefined);

  const write = async (rel: string, text: string) => {
    await fs.mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
    await fs.writeFile(path.join(dir, rel), text);
  };
  const exists = (rel: string) =>
    fs.access(path.join(dir, rel)).then(
      () => true,
      () => false,
    );

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "vault-migrate-"));
    dir = path.join(root, "Vault");
    backupDir = path.join(root, "backups");
    await fs.mkdir(dir, { recursive: true });
    vault = new VaultService(dir);
    svc = new VaultLayoutMigrationService(vault, dir);
    backup.mockClear();
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it("moves legacy notes, writes the marker, removes empty dirs, and is idempotent", async () => {
    await write("daily/2026-12-01.md", "day");
    await write("knowledge/topic-a.md", "a");
    await write("knowledge/slack-2026-12-01.md", "s");
    await write("knowledge/review-packs/acme.md", "---\ntype: review-pack\n---\np");
    await write("_raw/quick.md", "---\nraw: true\n---\nq");
    await write("knowledge/.hidden.md", "keep");

    const summary = await svc.migrate({ backup, backupDir });
    expect(summary).toEqual({ moved: 5, merged: 0 });
    expect(backup).toHaveBeenCalledTimes(1);
    expect(await exists("raw/daily/2026-12-01.md")).toBe(true);
    expect(await exists("wiki/topics/topic-a.md")).toBe(true);
    expect(await exists("raw/slack/slack-2026-12-01.md")).toBe(true);
    expect(await exists("wiki/review-packs/acme.md")).toBe(true);
    expect(await exists("raw/inbox/quick.md")).toBe(true);
    expect(await exists("daily")).toBe(false);
    expect(await exists("_raw")).toBe(false);
    expect(await exists("knowledge/.hidden.md")).toBe(true); // dot-files untouched
    expect((await fs.readFile(path.join(dir, LAYOUT_MARKER), "utf8")).trim()).toBe("2");

    expect(await svc.migrate({ backup, backupDir })).toEqual({ moved: 0, merged: 0 });
    expect(backup).toHaveBeenCalledTimes(1);
  });

  it("removes a legacy dir holding only .DS_Store but keeps other dot-files", async () => {
    await write("knowledge/a.md", "a");
    await write("knowledge/sub/.DS_Store", "x");
    await write("daily/.DS_Store", "x");
    await write("_raw/.hidden", "x");
    await svc.migrate({ backup, backupDir });
    expect(await exists("knowledge")).toBe(false);
    expect(await exists("daily")).toBe(false);
    expect(await exists("_raw/.hidden")).toBe(true);
  });

  it("merges the source body into an existing target and deletes the source", async () => {
    await write("wiki/topics/dup.md", "---\ntitle: Dup\n---\ntarget");
    await write("knowledge/dup.md", "source");
    const summary = await svc.migrate({ backup, backupDir });
    expect(summary).toEqual({ moved: 0, merged: 1 });
    expect(await exists("knowledge/dup.md")).toBe(false);
    const text = await fs.readFile(path.join(dir, "wiki/topics/dup.md"), "utf8");
    expect(text).toContain("title: Dup");
    expect(text).toMatch(/target\n\nsource/);
  });

  it("sweeps a stray legacy file after the marker without another backup", async () => {
    await svc.migrate({ backup, backupDir });
    await write("daily/2026-12-02.md", "late");
    expect(await svc.migrate({ backup, backupDir })).toEqual({ moved: 1, merged: 0 });
    expect(backup).not.toHaveBeenCalled();
    expect(await exists("raw/daily/2026-12-02.md")).toBe(true);
  });

  it("aborts without touching anything when the backup fails", async () => {
    await write("knowledge/a.md", "a");
    const failing = vi.fn(async () => {
      throw new Error("tar failed");
    });
    const summary = await svc.migrate({ backup: failing, backupDir });
    expect(summary.aborted).toBe(true);
    expect(await exists("knowledge/a.md")).toBe(true);
    expect(await exists(LAYOUT_MARKER)).toBe(false);
  });

  it("is a no-op at boot under the test runner", async () => {
    await write("knowledge/a.md", "a");
    await svc.onApplicationBootstrap();
    expect(await exists("knowledge/a.md")).toBe(true);
  });
});
