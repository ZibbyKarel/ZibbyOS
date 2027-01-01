import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/** Per-store path overrides that no longer exist: `ZIBBY_DATA_DIR` is the one switch. */
export const STORE_VARS = [
  "ACTIVITY_DIR",
  "ACTIVITY_VIEW_FILE",
  "AGENTS_DIR",
  "AGENT_RUNS_DIR",
  "AI_PROVIDERS_DIR",
  "APPROVALS_DIR",
  "ARTIFACTS_DIR",
  "AUTOMATIONS_DIR",
  "AUTOMATIONS_STATE_FILE",
  "AUTOMATION_FIRES_DIR",
  "AUTONOMY_DIR",
  "AUTOPILOT_DIR",
  "BUDGET_CONFIG_FILE",
  "BUDGET_LEDGER_DIR",
  "CANVAS_DIR",
  "CHANNELS_DIR",
  "CHAT_DIR",
  "COMMANDS_DIR",
  "COMMS_GRADUATION_FILE",
  "COMMS_LEDGER_DIR",
  "COMPANIES_DIR",
  "CONNECTED_SERVICES_DIR",
  "CREDENTIALS_DIR",
  "DEPARTMENTS_DIR",
  "DEPARTMENT_FINDINGS_DIR",
  "DEPARTMENT_SEEN_FILE",
  "DOWNLOAD_COLLECTOR_DIR",
  "DOWNLOAD_CREDENTIALS_DIR",
  "EXTERNAL_SKILLS_DIR",
  "EXTERNAL_SKILLS_FILE",
  "GATE_RULES_DIR",
  "GENERATED_DIR",
  "GOALS_DIR",
  "HOOKS_DIR",
  "INBOX_STATE_FILE",
  "INITIATIVE_DIR",
  "INTEGRATIONS_DIR",
  "INTEGRATION_STATE_DIR",
  "LOOPS_DIR",
  "LOOP_RUNS_DIR",
  "MACHINE_ACTIONS_DIR",
  "MACHINE_CONFIG_FILE",
  "MANDATE_FILE",
  "MARKETPLACES_FILE",
  "MCP_CREDENTIALS_DIR",
  "MCP_DIR",
  "MCP_STATE_DIR",
  "MONITOR_EVENTS_DIR",
  "NOTE_PINS_FILE",
  "OPERATOR_CHANNEL_DIR",
  "PINS_FILE",
  "PIPELINES_DIR",
  "PIPELINE_RUNS_DIR",
  "PROJECTS_DIR",
  "PROJECT_HEALTH_DIR",
  "PROJECT_SECRETS_DIR",
  "PROPOSALS_DIR",
  "QUICK_ACTIONS_FILE",
  "RECEIPTS_DIR",
  "REGISTRY_USAGE_DIR",
  "REVIEW_RULES_DIR",
  "ROADMAP_DIR",
  "ROADMAP_PLANS_DIR",
  "ROUTING_PROPOSALS_DIR",
  "RUN_READ_FILE",
  "SCHEDULER_HEARTBEAT_FILE",
  "SELF_API_PROPOSALS_DIR",
  "SIGNAL_BUS_DIR",
  "SKILLS_DIR",
  "SYSTEM_CONFIG_FILE",
  "TASKS_DIR",
  "TEAMS_DIR",
  "TODO_FILE",
  "WEB_PUSH_DIR",
  "WORKFLOWS_DIR",
  "WORKFLOW_RUNS_DIR",
] as const;

/** The pre-`TEST_` names of the test and demo switches. */
const OLD_SWITCHES = [
  "AGENT_RUNNER_MODE",
  "AGENT_DEMO_STEPS",
  "AGENT_DEMO_DELAY_MS",
  "WORKFLOW_DEMO_FAIL_PHASES",
  "WORKFLOW_DEMO_LIMIT_PHASES",
  "WORKFLOW_DEMO_GAP_PHASES",
  "WORKFLOW_DEMO_DRIFT_PHASES",
  "WORKFLOW_DEMO_EMIT_LEARNED",
  "WORKFLOW_DEMO_FIXTURE_DIR",
  "WORKFLOW_DEMO_STAGE_SCRIPT",
  "PIPELINE_DEMO_STAGE_SCRIPT",
  "OPENAI_STAGE_BACKOFF_MS",
  "CHANNEL_ADAPTER_MODE",
  "CHANNEL_FAKE_DIR",
  "CHANNEL_FAKE_TEST_FAIL",
  "CHANNEL_POLL_BACKOFF_MS",
  "CHANNEL_POLL_RETRIES",
  "MONITOR_POLL_BACKOFF_MS",
  "MONITOR_POLL_RETRIES",
  "COMMS_GRADUATION_THRESHOLD",
  "BROWSER_PROFILES_DIR",
  "MARKETPLACES_CLONE_DIR",
  "CLAUDE_PLUGINS_DIR",
] as const;

const SRC = path.resolve(__dirname, "..");

/** Every production source file of the API (tests and fixtures excluded). */
function productionFiles(): string[] {
  return (readdirSync(SRC, { recursive: true }) as string[])
    .filter((f) => /\.(ts|mjs)$/.test(f) && !/\.test\.ts$|fixture/.test(f))
    .map((f) => path.join(SRC, f));
}

/** `file:line` of every read of one of `names` from the environment. */
function envReads(files: string[], names: readonly string[]): string[] {
  const alternatives = names.join("|");
  const read = new RegExp(
    `\\b(?:process\\.env|env)(?:\\.(?:${alternatives})\\b|\\[["'\`](?:${alternatives})["'\`]\\])` +
      `|\\bintEnv\\(["'](?:${alternatives})["']`,
  );
  return files.flatMap((file) =>
    readFileSync(file, "utf8")
      .split("\n")
      .flatMap((line, i) => (read.test(line) ? [`${path.relative(SRC, file)}:${i + 1}`] : [])),
  );
}

describe("per-store env overrides", () => {
  it("no production file reads one", () => {
    expect(envReads(productionFiles(), STORE_VARS)).toEqual([]);
  });

  it("no production file reads a pre-TEST_ switch name", () => {
    expect(envReads(productionFiles(), OLD_SWITCHES)).toEqual([]);
  });

  it("the Playwright API server runs in demo mode", () => {
    const config = readFileSync(path.resolve(SRC, "../../../playwright.config.ts"), "utf8");
    expect(config).toContain('TEST_AGENT_RUNNER_MODE: "demo"');
  });
});
