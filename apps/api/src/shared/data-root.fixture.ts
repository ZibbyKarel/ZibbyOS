/** Test only. `ZIBBY_DATA_DIR` is the one path switch, so tests move data, never stores. */
import { cpSync, existsSync, mkdirSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { dataDir, recipesDir } from "./data-dir";
import {
  type DataRootSeed,
  RM_TEMP,
  type TempDataRoot,
  tempDataRoot,
} from "./data-root-seed.fixture";

export {
  DATA_TEST_DIR,
  type DataRootSeed,
  RM_TEMP,
  VOLATILE_SEGMENTS,
} from "./data-root-seed.fixture";

export interface FreshDataRoot extends TempDataRoot {
  data(...segments: string[]): string;
  recipes(...segments: string[]): string;
}

/** {@link tempDataRoot} plus the store path helpers. */
export function freshDataRoot({ seed = "config" }: { seed?: DataRootSeed } = {}): FreshDataRoot {
  return {
    ...tempDataRoot(seed),
    data: (...segments) => dataDir(...segments),
    recipes: (...segments) => recipesDir(...segments),
  };
}

/** Where each store lives, as its module resolves it. A `.json` leaf is a file. */
const STORES = {
  ACTIVITY_DIR: ["data", "activity"],
  ACTIVITY_VIEW_FILE: ["data", "activity-view.json"],
  AGENTS_DIR: ["recipes", "agents"],
  AGENT_RUNS_DIR: ["data", "agents", "runs"],
  AI_PROVIDERS_DIR: ["data", "ai-providers"],
  APPROVALS_DIR: ["data", "approvals"],
  ARTIFACTS_DIR: ["data", "artifacts"],
  AUTOMATIONS_DIR: ["recipes", "automations"],
  AUTOMATIONS_STATE_FILE: ["data", "automations-state.json"],
  AUTOMATION_FIRES_DIR: ["data", "automation-fires"],
  AUTONOMY_DIR: ["data"],
  BUDGET_CONFIG_FILE: ["data", "budget.json"],
  BUDGET_LEDGER_DIR: ["data", "budget-ledger"],
  CANVAS_DIR: ["data", "canvas"],
  CHANNELS_DIR: ["data", "channels"],
  CHAT_DIR: ["data", "chat"],
  COMMANDS_DIR: ["recipes", "commands"],
  COMMS_GRADUATION_FILE: ["data", "com", "graduations.json"],
  COMMS_LEDGER_DIR: ["data", "com", "ledger"],
  COMPANIES_DIR: ["recipes", "companies"],
  CONNECTED_SERVICES_DIR: ["recipes", "connected-services"],
  CREDENTIALS_DIR: ["data", "credentials"],
  DEPARTMENTS_DIR: ["recipes", "departments"],
  DEPARTMENT_FINDINGS_DIR: ["data", "departments", "findings"],
  DEPARTMENT_SEEN_FILE: ["data", "department-seen.json"],
  DOWNLOAD_COLLECTOR_DIR: ["data", "download-collector"],
  DOWNLOAD_CREDENTIALS_DIR: ["data", "download-credentials"],
  EXTERNAL_SKILLS_DIR: ["data", "skills-external"],
  EXTERNAL_SKILLS_FILE: ["data", "external-skills.json"],
  GATE_RULES_DIR: ["data"],
  GENERATED_DIR: ["data", "generated"],
  GOALS_DIR: ["data", "goals"],
  HOOKS_DIR: ["recipes", "hooks"],
  INBOX_STATE_FILE: ["data", "inbox-state.json"],
  INITIATIVE_DIR: ["data", "initiative"],
  INTEGRATIONS_DIR: ["data", "integrations"],
  INTEGRATION_STATE_DIR: ["data", "integration-state"],
  LOOPS_DIR: ["data", "loops"],
  LOOP_RUNS_DIR: ["data", "loops", "runs"],
  MACHINE_ACTIONS_DIR: ["data", "machine"],
  MACHINE_CONFIG_FILE: ["data", "machine", "config.json"],
  MANDATE_FILE: ["data", "mandate.json"],
  MARKETPLACES_FILE: ["data", "marketplaces.json"],
  MCP_CREDENTIALS_DIR: ["data", "mcp-credentials"],
  MCP_DIR: ["recipes", "mcp-servers"],
  MCP_STATE_DIR: ["data", "mcp-state"],
  MONITOR_EVENTS_DIR: ["data", "monitors"],
  NOTE_PINS_FILE: ["data", "note-pins.json"],
  OPERATOR_CHANNEL_DIR: ["data", "operator-channel"],
  PINS_FILE: ["data", "pins.json"],
  PROJECTS_DIR: ["data", "projects"],
  PROJECT_HEALTH_DIR: ["data", "project-health"],
  PROJECT_SECRETS_DIR: ["data", "project-secrets"],
  PROPOSALS_DIR: ["data", "proposals"],
  QUICK_ACTIONS_FILE: ["data", "quick-actions.json"],
  RECEIPTS_DIR: ["data", "receipts"],
  REGISTRY_USAGE_DIR: ["data", "registry-usage"],
  REVIEW_RULES_DIR: ["data", "review-rules"],
  ROADMAP_DIR: ["data", "roadmap"],
  ROUTING_PROPOSALS_DIR: ["data", "routing-proposals"],
  RUN_READ_FILE: ["data", "run-read.json"],
  SCHEDULER_HEARTBEAT_FILE: ["data", "scheduler-heartbeat.json"],
  SIGNAL_BUS_DIR: ["data", "automations-fired"],
  SKILLS_DIR: ["recipes", "skills"],
  SYSTEM_CONFIG_FILE: ["data", "system-config.json"],
  TASKS_DIR: ["data", "tasks", "scheduled"],
  TEAMS_DIR: ["recipes", "teams"],
  TODO_FILE: ["data", "todo", "items.json"],
  WEB_PUSH_DIR: ["data", "web-push"],
  WORKFLOWS_DIR: ["recipes", "workflows"],
  WORKFLOW_RUNS_DIR: ["data", "workflows", "runs"],
} as const;

export type StoreName = keyof typeof STORES;

export function storePath(name: StoreName): string {
  const [base, ...segments] = STORES[name];
  return base === "data" ? dataDir(...segments) : recipesDir(...segments);
}

const holdsStore = (dir: string): boolean =>
  (Object.keys(STORES) as StoreName[]).some((name) => {
    const store = storePath(name);
    return store === dir || store.startsWith(dir + path.sep);
  });

/**
 * The store's default path, emptied: what a suite gets in place of a temp dir of its own. Deletes
 * only inside the OS temp dir, and throws for anything else.
 */
export function emptyStore(name: StoreName): string {
  const target = storePath(name);
  const isFile = target.endsWith(".json");
  const dir = isFile ? path.dirname(target) : target;
  const refuse = () => new Error(`emptyStore: ${target} is not inside the temp dir`);
  // Checked before anything is created, and again with symlinks resolved.
  if (!path.resolve(dir).startsWith(tmpdir() + path.sep)) throw refuse();
  mkdirSync(dir, { recursive: true });
  if (!realpathSync(dir).startsWith(realpathSync(tmpdir()) + path.sep)) throw refuse();
  if (isFile) rmSync(target, RM_TEMP);
  // The data root itself holds every other store.
  else if (target !== dataDir())
    for (const entry of readdirSync(target)) {
      const child = path.join(target, entry);
      // Under an isolated root some stores nest (`agents/runs` inside the agent definitions).
      if (!holdsStore(child)) rmSync(child, RM_TEMP);
    }
  return target;
}

/**
 * {@link emptyStore} holding a copy of what stands at `from`: fixtures a suite wrote elsewhere.
 * Adopting the store's own path keeps it, so a second boot sees what the first one left.
 */
export function adoptStore(name: StoreName, from: string | undefined): string {
  if (!from) throw new Error(`adoptStore: no source dir for ${name}`);
  if (path.resolve(from) === storePath(name)) return from;
  const target = emptyStore(name);
  if (existsSync(from)) cpSync(from, target, { recursive: true });
  return target;
}
