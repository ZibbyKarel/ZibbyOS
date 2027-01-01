import * as fs from "node:fs";
import * as path from "node:path";
import { defineConfig, devices } from "@playwright/test";

/**
 * Playwright e2e — the only browser-driven layer (a 6th project, deliberately
 * outside the vitest workspace). Covers a few critical UI throughlines where the
 * contract → DS wiring is the thing under test; runner/approval/loop *correctness*
 * lives in the fast NestJS + supertest e2e instead.
 *
 * Both servers are started with isolated `.e2e-data` dirs (gitignored) and demo
 * mode, so runs are deterministic and token-free. The app's default locale is
 * Czech; `global-setup` writes a `locale=en` cookie so selectors can use the
 * stable English strings.
 *
 * Requires browsers (`npx playwright install chromium`). In a sandbox without a
 * download, point at a system binary via PLAYWRIGHT_CHROMIUM_EXECUTABLE.
 */
const E2E_DATA = path.resolve(".e2e-data");
const dir = (name: string) => path.join(E2E_DATA, name);

const apiEnv: Record<string, string> = {
  // The data-root switch: every file-backed store that has no explicit `*_DIR` below
  // (activity, tasks, projects, chat, system-config, …) lands under `.e2e-data`
  // instead of the live `.zibby/data`. Without this a store added after the harness
  // was written reads/writes the real data root, so global-setup's seed and the UI
  // diverge (Phase 111 root cause). The explicit `*_DIR` vars still win where set.
  ZIBBY_DATA_DIR: E2E_DATA,
  AGENTS_DIR: dir("agents"),
  AGENT_RUNS_DIR: dir("agent-runs"),
  SKILLS_DIR: dir("skills"),
  SKILL_RUNS_DIR: dir("skill-runs"),
  WORKFLOWS_DIR: dir("workflows"),
  WORKFLOW_RUNS_DIR: dir("workflow-runs"),
  APPROVALS_DIR: dir("approvals"),
  POLICY_DIR: dir("policy"),
  TEST_VAULT_DIR: dir("vault"),
  AUTOMATIONS_DIR: dir("automations"),
  INTEGRATIONS_DIR: dir("integrations"),
  CREDENTIALS_DIR: dir("credentials"),
  CHANNELS_DIR: dir("channels"),
  // CHANNEL_FAKE_DIR being set selects the fake channel adapter for every kind (the
  // test-only seam; there is no operator-facing adapter-mode knob).
  CHANNEL_FAKE_DIR: dir("channel-fake"),
  MANDATE_FILE: path.join(E2E_DATA, "mandate.json"),
  // The tick heartbeats (task/channel/automation) are no longer env-driven — they
  // moved into the file-backed SystemConfig (operator-editable from /settings).
  // `global-setup` seeds the fast channel tick via `PUT /api/system/config` so the
  // channels throughline runs unprompted without a 30s wait.
  AGENT_DEMO_STEPS: "3",
  AGENT_DEMO_DELAY_MS: "80",
  PORT: "3333",
  // Approval decisions require this header token; global-setup seeds the same value into the
  // browser's localStorage (`zibby.operatorToken`) and sends it on its own API calls.
  ZIBBY_OPERATOR_TOKEN: "e2e-operator-token",
  // The instance token (todo-39): every /api route needs it. global-setup seeds the same
  // value as the browser's `zibby_instance` cookie and sends it as a header on its own calls.
  ZIBBY_INSTANCE_TOKEN: "e2e-instance-token",
  // Deterministic, token-free agent runner: point the `claude` seam at the same
  // fake-claude stub the api e2e uses, and give it a benign mid-run INTENT. The
  // seeded gated agent (`requires_approval: true`) desugars to a catch-all `ask`
  // rule, so this reliably pauses the run and surfaces ONE pending agent approval
  // for approval.spec — instead of spawning real `claude` (slow, non-deterministic,
  // sometimes never gating), which is why the agent card used to be flaky/absent.
  CLAUDE_BIN: path.resolve("apps/api/test/fixtures/fake-claude.mjs"),
  FAKE_CLAUDE_INTENT: JSON.stringify({ action: "send_message", context: "post the drafted reply" }),
  // The reply researcher (`--safe-mode`) answers with this text; unset, the fixture
  // yields "no concrete answer" and — by design — no channel approval is ever drafted.
  FAKE_CLAUDE_DRAFT: "The deadline is driven by the release branch — README.md:12.",
  FAKE_CLAUDE_STEPS: "4",
  FAKE_CLAUDE_DELAY_MS: "40",
};

const sandboxChrome =
  process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ??
  "/opt/pw-browsers/chromium-1194/chrome-linux/chrome";
const launchOptions = fs.existsSync(sandboxChrome) ? { executablePath: sandboxChrome } : undefined;

export default defineConfig({
  testDir: "./e2e",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  // Phase 16: retry only in CI (GHA sets CI=true; the self-hosted job sets CI=1). A genuine
  // one-off browser hiccup retries and passes; a real failure still fails on every attempt.
  // Locally `0` — flakes stay loud during development, never silently retried (a retry is a
  // CI safety net + flake detector, not a fix for a real flake).
  retries: process.env.CI ? 2 : 0,
  // CI fail-fast budget (todo-13): an all-red suite used to burn 16 x 3 attempts, get
  // cancelled at the job's 20-min limit and upload no report. Playwright ends the run
  // itself first, so the report and traces are always there.
  maxFailures: process.env.CI ? 5 : 0,
  globalTimeout: process.env.CI ? 15 * 60_000 : 0,
  globalSetup: "./e2e/global-setup.ts",
  reporter: [["list"]],
  use: {
    baseURL: "http://localhost:3000",
    storageState: "e2e/.auth/state.json",
    // Diagnostic bundle on the retry/failure so a CI flake is debuggable in the Trace Viewer
    // (the trace is dead config without retries — see `retries` above).
    trace: "on-first-retry",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
    ...(launchOptions ? { launchOptions } : {}),
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: [
    {
      command: "pnpm run api:dev",
      url: "http://localhost:3333/api/health",
      env: apiEnv,
      // Never reuse: a reused server is the operator's dev API on the real `.zibby/data`,
      // so `apiEnv` is ignored and global-setup's seeds (1s channel tick, fixture
      // agents/integrations) land in live data. A busy :3333 must fail the run instead.
      reuseExistingServer: false,
      timeout: 120_000,
      stdout: "ignore",
      stderr: "pipe",
    },
    {
      command: "pnpm run web:dev",
      url: "http://localhost:3000",
      env: { NEXT_PUBLIC_API_URL: "http://localhost:3333" },
      reuseExistingServer: !process.env.CI,
      timeout: 180_000,
      stdout: "ignore",
      stderr: "pipe",
    },
  ],
});
