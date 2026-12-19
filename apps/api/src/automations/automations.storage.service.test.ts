import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { CreateAutomationInput } from "@zibby/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ARCH_AUDIT_AUTOMATION_ID,
  AutomationConflictError,
  AutomationNotFoundError,
  AutomationsStorageService,
  EXTERNAL_DEPS_UPDATE_AUTOMATION_ID,
  InvalidAutomationIdError,
  MEMORY_DISTILL_AUTOMATION_ID,
  RETIRED_SYSTEM_AUTOMATION_IDS,
  SECURITY_SCAN_AUTOMATION_ID,
  SELF_KNOWLEDGE_AUTOMATION_ID,
  SLACK_DIGEST_AUTOMATION_ID,
  SystemAutomationError,
} from "./automations.storage.service";

const sample: CreateAutomationInput = {
  id: "nightly",
  name: "Nightly digest",
  trigger: { type: "cron", expr: "0 9 * * *" },
  target: { type: "workflow", workflowId: "digest" },
  enabled: true,
};
/** What create() persists: the input plus the server-owned `system: false`. */
const persisted = { ...sample, system: false };
const fileFor = (dir: string, id: string) => path.join(dir, `${id}.json`);

describe("AutomationsStorageService", () => {
  let dir: string;
  let stateFile: string;
  let service: AutomationsStorageService;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "automations-test-"));
    stateFile = `${dir}.state.json`;
    service = new AutomationsStorageService(dir, stateFile);
    await service.onModuleInit();
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
    await fs.rm(stateFile, { force: true });
  });

  it("persists an automation as <id>.json and reads it back", async () => {
    const created = await service.create(sample);
    expect(created).toEqual(persisted);
    const onDisk = JSON.parse(await fs.readFile(fileFor(dir, "nightly"), "utf8"));
    expect(onDisk.id).toBe("nightly");
    expect(onDisk.system).toBe(false);
    expect(await service.get("nightly")).toEqual(persisted);
  });

  it("rejects creating an automation with an existing id", async () => {
    await service.create(sample);
    await expect(service.create(sample)).rejects.toBeInstanceOf(AutomationConflictError);
  });

  it("404s on get/delete of a missing automation", async () => {
    await expect(service.get("nope")).rejects.toBeInstanceOf(AutomationNotFoundError);
    await expect(service.delete("nope")).rejects.toBeInstanceOf(AutomationNotFoundError);
  });

  it("merges a partial patch on update without touching the id", async () => {
    await service.create(sample);
    const updated = await service.update("nightly", { enabled: false });
    expect(updated.id).toBe("nightly");
    expect(updated.enabled).toBe(false);
    expect(updated.name).toBe("Nightly digest");
  });

  it("stores an engine override and `null` clears it together with its model", async () => {
    await service.create(sample);
    const set = await service.update("nightly", { engine: "opencode", engineModel: "p/m" });
    expect(set).toMatchObject({ engine: "opencode", engineModel: "p/m" });
    const cleared = await service.update("nightly", { engine: null });
    expect(cleared.engine).toBeUndefined();
    expect(cleared.engineModel).toBeUndefined();
    expect((await service.get("nightly")).engine).toBeUndefined();
  });

  it("markFired does not touch the recipe file", async () => {
    await service.create(sample);
    const before = await fs.readFile(fileFor(dir, "nightly"), "utf8");
    const at = "2026-12-01T09:00:00.000Z";
    await service.markFired("nightly", at);
    expect(await fs.readFile(fileFor(dir, "nightly"), "utf8")).toBe(before);
    expect(before).not.toContain("lastFiredAt");
    expect((await service.get("nightly")).lastFiredAt).toBe(at);
    expect(JSON.parse(await fs.readFile(stateFile, "utf8"))).toEqual({
      nightly: { lastFiredAt: at },
    });
  });

  it("a recipe-file lastFiredAt seeds the state on init and survives a rewrite", async () => {
    const seed = "2026-01-01T00:00:00.000Z";
    await fs.writeFile(
      fileFor(dir, "nightly"),
      JSON.stringify({ ...persisted, lastFiredAt: seed }),
    );
    const fresh = new AutomationsStorageService(dir, stateFile);
    await fresh.onModuleInit();
    const updated = await fresh.update("nightly", { enabled: false });
    expect(updated.lastFiredAt).toBe(seed);
    expect(await fs.readFile(fileFor(dir, "nightly"), "utf8")).not.toContain("lastFiredAt");
    expect((await fresh.get("nightly")).lastFiredAt).toBe(seed);
  });

  it("state wins over the file value", async () => {
    await fs.writeFile(
      fileFor(dir, "nightly"),
      JSON.stringify({ ...persisted, lastFiredAt: "2026-01-01T00:00:00.000Z" }),
    );
    const b = "2026-02-02T00:00:00.000Z";
    await fs.writeFile(stateFile, JSON.stringify({ nightly: { lastFiredAt: b } }));
    expect((await service.get("nightly")).lastFiredAt).toBe(b);
    expect((await service.list()).find((a) => a.id === "nightly")?.lastFiredAt).toBe(b);
  });

  it("delete drops the state entry", async () => {
    await service.create(sample);
    await service.markFired("nightly", "2026-12-01T09:00:00.000Z");
    await service.delete("nightly");
    await service.create(sample);
    expect((await service.get("nightly")).lastFiredAt).toBeUndefined();
  });

  it("update after markFired keeps lastFiredAt on the result, not in the recipe file", async () => {
    await service.create(sample);
    const at = "2026-12-01T09:00:00.000Z";
    await service.markFired("nightly", at);
    const updated = await service.update("nightly", { enabled: false });
    expect(updated.lastFiredAt).toBe(at);
    expect(await fs.readFile(fileFor(dir, "nightly"), "utf8")).not.toContain("lastFiredAt");
  });

  it("stamps lastFiredAt via markFired", async () => {
    await service.create(sample);
    const at = "2026-06-04T09:00:00.000Z";
    const fired = await service.markFired("nightly", at);
    expect(fired.lastFiredAt).toBe(at);
    expect((await service.get("nightly")).lastFiredAt).toBe(at);
  });

  it("skips a corrupt file in list() instead of failing", async () => {
    await service.create(sample);
    await fs.writeFile(fileFor(dir, "broken"), "{ not json", "utf8");
    const list = await service.list();
    // Ignore the seeded system automation(s); the corrupt file must be skipped.
    expect(list.filter((a) => !a.system).map((a) => a.id)).toEqual(["nightly"]);
  });

  it("refuses unsafe ids (path traversal)", async () => {
    for (const id of ["../../evil", "foo/bar", "..", "/etc/passwd"]) {
      await expect(service.create({ ...sample, id })).rejects.toBeInstanceOf(
        InvalidAutomationIdError,
      );
    }
  });

  it("Phase 116b — round-trips a `task`-target automation through create/list", async () => {
    const promptAutomation: CreateAutomationInput = {
      id: "prompt-audit",
      name: "Prompt: audit the repo",
      trigger: { type: "cron", expr: "0 2 * * *" },
      target: {
        type: "task",
        text: "audit the repo for stale deps",
        target: { kind: "workflow", id: "code-audit", name: "Code audit" },
        attachmentSetId: "set_abc123",
        output: { type: "pr" },
        toolGrants: ["web_search"],
      },
      enabled: true,
    };
    const created = await service.create(promptAutomation);
    expect(created.target).toEqual(promptAutomation.target);

    const fetched = await service.get("prompt-audit");
    expect(fetched.target).toEqual(promptAutomation.target);

    const listed = await service.list();
    expect(listed.find((a) => a.id === "prompt-audit")?.target).toEqual(promptAutomation.target);
  });

  it("seeds the memory-distill system automation on init", async () => {
    const seeded = await service.get(MEMORY_DISTILL_AUTOMATION_ID);
    expect(seeded.system).toBe(true);
    expect(seeded.target).toEqual({ type: "memory-distill" });
    expect(seeded.trigger.type).toBe("cron");
  });

  it("seeds the slack-digest system automation (22:00, enabled)", async () => {
    const seeded = await service.get(SLACK_DIGEST_AUTOMATION_ID);
    expect(seeded.system).toBe(true);
    expect(seeded.enabled).toBe(true);
    expect(seeded.target).toEqual({ type: "slack-digest" });
    expect(seeded.trigger).toEqual({ type: "cron", expr: "0 22 * * *" });
  });

  it("seeds the vault-ingest (04:00) and vault-prune (monthly 04:30) system automations", async () => {
    const ingest = await service.get("vault-ingest");
    expect(ingest.target).toEqual({ type: "vault-ingest" });
    expect(ingest.trigger).toEqual({ type: "cron", expr: "0 4 * * *" });
    const prune = await service.get("vault-prune");
    expect(prune.target).toEqual({ type: "vault-prune" });
    expect(prune.trigger).toEqual({ type: "cron", expr: "30 4 1 * *" });
    expect(prune.system).toBe(true);
  });

  it("seeds gap-detect enabled for a new install, but never rewrites a stored enabled", async () => {
    expect((await service.get("gap-detect")).enabled).toBe(true);
    await service.update("gap-detect", { enabled: false });
    const reboot = new AutomationsStorageService(dir, stateFile);
    await reboot.onModuleInit();
    expect((await reboot.get("gap-detect")).enabled).toBe(false);
    expect(await fs.readdir(dir)).not.toContain(".proposal-producers-enabled.done");
  });

  it("refuses to delete a system automation", async () => {
    await expect(service.delete(MEMORY_DISTILL_AUTOMATION_ID)).rejects.toBeInstanceOf(
      SystemAutomationError,
    );
    // Still there.
    expect((await service.get(MEMORY_DISTILL_AUTOMATION_ID)).system).toBe(true);
  });

  it("lets a system automation be rescheduled or toggled but refuses other changes", async () => {
    const rescheduled = await service.update(MEMORY_DISTILL_AUTOMATION_ID, {
      trigger: { type: "cron", expr: "30 2 * * *" },
    });
    expect(rescheduled.trigger).toEqual({ type: "cron", expr: "30 2 * * *" });
    expect(rescheduled.system).toBe(true);

    const toggled = await service.update(MEMORY_DISTILL_AUTOMATION_ID, { enabled: false });
    expect(toggled.enabled).toBe(false);
    expect(toggled.system).toBe(true);

    await expect(
      service.update(MEMORY_DISTILL_AUTOMATION_ID, { target: { type: "briefing" } }),
    ).rejects.toBeInstanceOf(SystemAutomationError);
    await expect(
      service.update(MEMORY_DISTILL_AUTOMATION_ID, { name: "Renamed" }),
    ).rejects.toBeInstanceOf(SystemAutomationError);
  });

  it("self-heals on re-init: keeps the operator's schedule, re-asserts system+target", async () => {
    await service.update(MEMORY_DISTILL_AUTOMATION_ID, {
      trigger: { type: "cron", expr: "15 4 * * *" },
    });
    // Tamper with the on-disk file: flip system off and retarget it.
    const file = fileFor(dir, MEMORY_DISTILL_AUTOMATION_ID);
    const tampered = JSON.parse(await fs.readFile(file, "utf8"));
    await fs.writeFile(
      file,
      JSON.stringify({ ...tampered, system: false, target: { type: "briefing" } }),
      "utf8",
    );

    await new AutomationsStorageService(dir, stateFile).onModuleInit();

    const healed = await service.get(MEMORY_DISTILL_AUTOMATION_ID);
    expect(healed.system).toBe(true);
    expect(healed.target).toEqual({ type: "memory-distill" });
    // The operator's schedule survives the self-heal.
    expect(healed.trigger).toEqual({ type: "cron", expr: "15 4 * * *" });
  });

  it("seeds a description on every system automation and re-asserts it on re-init", async () => {
    for (const a of (await service.list()).filter((x) => x.system)) {
      expect(a.description, a.id).toBeTruthy();
    }
    const file = fileFor(dir, MEMORY_DISTILL_AUTOMATION_ID);
    const onDisk = JSON.parse(await fs.readFile(file, "utf8"));
    await fs.writeFile(file, JSON.stringify({ ...onDisk, description: undefined }), "utf8");

    await new AutomationsStorageService(dir, stateFile).onModuleInit();

    expect((await service.get(MEMORY_DISTILL_AUTOMATION_ID)).description).toBe(onDisk.description);
  });

  it("F4c: seeds the self-knowledge-refresh system automation on init", async () => {
    const seeded = await service.get(SELF_KNOWLEDGE_AUTOMATION_ID);
    expect(seeded.system).toBe(true);
    expect(seeded.target).toEqual({ type: "self-knowledge" });
    expect(seeded.trigger).toEqual({ type: "cron", expr: "30 3 * * *" });
    expect(seeded.enabled).toBe(true);
  });

  it("F4c: an operator-edited self-knowledge-refresh schedule survives re-seed", async () => {
    await service.update(SELF_KNOWLEDGE_AUTOMATION_ID, {
      trigger: { type: "cron", expr: "45 3 * * *" },
    });
    await new AutomationsStorageService(dir, stateFile).onModuleInit();
    const healed = await service.get(SELF_KNOWLEDGE_AUTOMATION_ID);
    expect(healed.system).toBe(true);
    expect(healed.target).toEqual({ type: "self-knowledge" });
    expect(healed.trigger).toEqual({ type: "cron", expr: "45 3 * * *" });
  });

  it("F4c: refuses to delete the self-knowledge-refresh system automation", async () => {
    await expect(service.delete(SELF_KNOWLEDGE_AUTOMATION_ID)).rejects.toBeInstanceOf(
      SystemAutomationError,
    );
    expect((await service.get(SELF_KNOWLEDGE_AUTOMATION_ID)).system).toBe(true);
  });

  it("F5a: seeds the security-scan system automation on init, enabled by default", async () => {
    const seeded = await service.get(SECURITY_SCAN_AUTOMATION_ID);
    expect(seeded.system).toBe(true);
    expect(seeded.target).toEqual({ type: "security-scan" });
    expect(seeded.trigger).toEqual({ type: "cron", expr: "0 5 * * 1" });
    expect(seeded.enabled).toBe(true);
  });

  it("F5a: an operator-edited security-scan schedule survives re-seed", async () => {
    await service.update(SECURITY_SCAN_AUTOMATION_ID, {
      trigger: { type: "cron", expr: "0 6 * * 1" },
    });
    await new AutomationsStorageService(dir, stateFile).onModuleInit();
    const healed = await service.get(SECURITY_SCAN_AUTOMATION_ID);
    expect(healed.system).toBe(true);
    expect(healed.target).toEqual({ type: "security-scan" });
    expect(healed.trigger).toEqual({ type: "cron", expr: "0 6 * * 1" });
  });

  it("F5a: refuses to delete the security-scan system automation", async () => {
    await expect(service.delete(SECURITY_SCAN_AUTOMATION_ID)).rejects.toBeInstanceOf(
      SystemAutomationError,
    );
    expect((await service.get(SECURITY_SCAN_AUTOMATION_ID)).system).toBe(true);
  });

  it("F5c: seeds the arch-audit system automation on init, enabled by default", async () => {
    const seeded = await service.get(ARCH_AUDIT_AUTOMATION_ID);
    expect(seeded.system).toBe(true);
    expect(seeded.target).toEqual({ type: "arch-audit" });
    expect(seeded.trigger).toEqual({ type: "cron", expr: "0 2 * * *" });
    expect(seeded.enabled).toBe(true);
  });

  it("F5c: an operator-edited arch-audit schedule survives re-seed", async () => {
    await service.update(ARCH_AUDIT_AUTOMATION_ID, {
      trigger: { type: "cron", expr: "0 3 * * *" },
    });
    await new AutomationsStorageService(dir, stateFile).onModuleInit();
    const healed = await service.get(ARCH_AUDIT_AUTOMATION_ID);
    expect(healed.system).toBe(true);
    expect(healed.target).toEqual({ type: "arch-audit" });
    expect(healed.trigger).toEqual({ type: "cron", expr: "0 3 * * *" });
  });

  it("F5c: refuses to delete the arch-audit system automation", async () => {
    await expect(service.delete(ARCH_AUDIT_AUTOMATION_ID)).rejects.toBeInstanceOf(
      SystemAutomationError,
    );
    expect((await service.get(ARCH_AUDIT_AUTOMATION_ID)).system).toBe(true);
  });

  it("seeds the weekly external-deps-update automation, also into an existing install", async () => {
    const seeded = await service.get(EXTERNAL_DEPS_UPDATE_AUTOMATION_ID);
    expect(seeded).toMatchObject({
      name: "Aktualizace externích závislostí",
      trigger: { type: "cron", expr: "0 4 * * 1" },
      target: { type: "external-skills-sync" },
      enabled: true,
      system: true,
    });
    // An installation from before this automation existed gets it on next boot.
    await fs.rm(path.join(dir, `${EXTERNAL_DEPS_UPDATE_AUTOMATION_ID}.json`));
    await new AutomationsStorageService(dir, stateFile).onModuleInit();
    expect((await service.get(EXTERNAL_DEPS_UPDATE_AUTOMATION_ID)).system).toBe(true);
  });

  it("removes the seeded files of retired system automations on init", async () => {
    // A real install from before the post-merge watch was removed: stale files
    // whose target literal no longer parses.
    for (const id of RETIRED_SYSTEM_AUTOMATION_IDS) {
      await fs.writeFile(
        fileFor(dir, id),
        JSON.stringify({ id, target: { type: "post-merge-watch" } }),
      );
    }
    const fresh = new AutomationsStorageService(dir, stateFile);
    await fresh.onModuleInit();
    for (const id of RETIRED_SYSTEM_AUTOMATION_IDS) {
      await expect(fs.access(fileFor(dir, id))).rejects.toThrow();
      await expect(fresh.get(id)).rejects.toBeInstanceOf(AutomationNotFoundError);
    }
    // Idempotent: a second boot with nothing to remove is fine.
    await new AutomationsStorageService(dir, stateFile).onModuleInit();
  });

  it("TODO 13: seeds signal-qa-findings — qa-findings from qa → a dev task behind approval", async () => {
    const seeded = await service.get("signal-qa-findings");
    expect(seeded.system).toBe(true);
    expect(seeded.enabled).toBe(true);
    expect(seeded.approval).toBe("ask");
    expect(seeded.trigger).toEqual({ type: "signal", kind: "qa-findings", from: "qa" });
    expect(seeded.target).toMatchObject({
      type: "task",
      target: { kind: "department", id: "dev", name: "dev" },
    });
  });

  it("TODO 13: signal-arch-audit matches only audit-batch, so QA findings get QA text", async () => {
    const arch = await service.get("signal-arch-audit");
    expect(arch.trigger).toEqual({ type: "signal", kind: "audit-batch", from: "qa" });
  });
});
