import { execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AutomationsStorageService } from "../../automations/automations.storage.service";
import { CompaniesStorageService } from "../../companies/companies.storage.service";
import { KbMcpAuthService } from "../../kb/kb-mcp-auth.service";
import { McpCredentialsStore } from "../../mcp/mcp-credentials.store";
import { McpServersStorageService } from "../../mcp/mcp.storage.service";
import {
  MACHINE_SETTINGS_MARKER,
  type MachineSettingsPaths,
  migrateMachineSettings,
} from "./machine-settings";

const automation = {
  id: "nightly",
  trigger: { type: "cron", expr: "0 9 * * *" },
  target: { type: "briefing" },
  approval: "ask",
  enabled: true,
  lastFiredAt: "2026-01-01T00:00:00.000Z",
};
const roadmapDefaults = { autoReview: true, autoAddressComments: false };

describe("machine settings", () => {
  let root: string;
  let recipes: string;
  let paths: MachineSettingsPaths;
  const migrate = () => migrateMachineSettings(paths, () => {});
  const write = async (file: string, value: unknown) => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, JSON.stringify(value));
  };
  const read = async (file: string) => JSON.parse(await fs.readFile(file, "utf8"));
  const stores = () => ({
    automations: new AutomationsStorageService(paths.automationsDir, paths.automationsState),
    mcp: new McpServersStorageService(
      paths.mcpDir,
      new McpCredentialsStore(path.join(paths.dataRoot, "mcp-credentials")),
      new KbMcpAuthService(),
      paths.mcpState,
    ),
    companies: new CompaniesStorageService(paths.companiesDir, paths.companiesState),
  });

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "machine-settings-"));
    recipes = path.join(root, "recipes");
    const dataRoot = path.join(root, "data");
    await fs.mkdir(dataRoot);
    paths = {
      dataRoot,
      automationsDir: path.join(recipes, "automations"),
      mcpDir: path.join(recipes, "mcp-servers"),
      companiesDir: path.join(recipes, "companies"),
      automationsState: path.join(dataRoot, "automations-state.json"),
      mcpState: path.join(dataRoot, "mcp-enabled.json"),
      companiesState: path.join(dataRoot, "companies-state.json"),
    };
    await write(path.join(paths.automationsDir, "nightly.json"), automation);
    await write(path.join(paths.mcpDir, "ctx.json"), {
      id: "ctx",
      type: "http",
      url: "https://example.com/mcp",
    });
    await write(path.join(paths.companiesDir, "_companies.json"), [
      { id: "acme", name: "Acme", roadmapDefaults },
    ]);
  });
  afterEach(() => fs.rm(root, { recursive: true, force: true }));

  it("copies what was on, once, on a machine that already ran", async () => {
    await write(path.join(paths.dataRoot, "scheduler-heartbeat.json"), {});
    await migrate();

    const { automations, mcp, companies } = stores();
    expect(await automations.get("nightly")).toMatchObject({
      enabled: true,
      approval: "ask",
      lastFiredAt: automation.lastFiredAt,
    });
    expect((await mcp.get("ctx")).enabled).toBe(true);
    expect((await companies.get("acme")).roadmapDefaults).toEqual(roadmapDefaults);

    // Idempotent: a later recipe change or a second run switches nothing on or off.
    await automations.update("nightly", { enabled: false });
    await migrate();
    expect((await automations.get("nightly")).enabled).toBe(false);
  });

  it("copies nothing on a new machine: everything is off", async () => {
    await migrate();
    // The scheduler's files appearing later must not trigger a copy.
    await write(path.join(paths.dataRoot, "scheduler-heartbeat.json"), {});
    await migrate();

    const { automations, mcp, companies } = stores();
    expect((await automations.list()).some((a) => a.enabled)).toBe(false);
    expect((await mcp.get("ctx")).enabled).toBe(false);
    expect((await companies.get("acme")).roadmapDefaults).toBeUndefined();
  });

  it("re-running after an interruption keeps what the state already holds", async () => {
    await write(paths.automationsState, { nightly: { enabled: false } });
    await migrate();
    expect((await read(paths.automationsState)).nightly).toMatchObject({
      enabled: false,
      approval: "ask",
    });
  });

  it("waits with the marker while the recipes are unreachable", async () => {
    await write(paths.automationsState, {});
    await fs.rm(recipes, { recursive: true });
    await migrate();
    await expect(fs.access(path.join(paths.dataRoot, MACHINE_SETTINGS_MARKER))).rejects.toThrow();
  });

  it("booting and toggling over a recipes git checkout leaves it clean", async () => {
    const git = (...args: string[]) => execFileSync("git", ["-C", recipes, ...args]).toString();
    git("init", "-q");
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "recipes");
    await write(path.join(paths.dataRoot, "scheduler-heartbeat.json"), {});
    await migrate();

    const { automations, mcp, companies } = stores();
    await automations.onModuleInit();
    await mcp.onModuleInit();
    await automations.list();
    await automations.markFired("nightly", "2026-12-01T09:00:00.000Z");
    await automations.update("nightly", { enabled: false });
    await automations.update("memory-distill", { enabled: true });
    await mcp.update("ctx", { enabled: false });
    await mcp.update("zibby-kb", { enabled: false });
    await companies.update("acme", { roadmapDefaults });

    expect(git("status", "--porcelain")).toBe("");
  });
});
