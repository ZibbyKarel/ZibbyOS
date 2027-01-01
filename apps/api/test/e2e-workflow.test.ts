import { readFileSync } from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Phase 15 — guard the Playwright CI job. Phase 14.3 made the e2e suite token-free
 * (fake-claude `CLAUDE_BIN`) and cold-start-deterministic, which is what let the ubuntu
 * `playwright` job be re-enabled on PRs. todo-13 moved the push path to that same ubuntu
 * job too (the self-hosted runner sat unpicked and cancelled every push run). Two silent regressions would re-break that:
 * re-gating the job to `workflow_dispatch`-only (PRs lose e2e coverage), or dropping the
 * fake-claude `CLAUDE_BIN` from playwright.config (the runner would need a real `claude`).
 * This is a static-content guard on the load-bearing shape, not a CI/runner test.
 */
const ROOT = path.resolve(__dirname, "..", "..", "..");
const E2E_WORKFLOW = readFileSync(path.join(ROOT, ".github", "workflows", "e2e.yml"), "utf8");
const PW_CONFIG = readFileSync(path.join(ROOT, "playwright.config.ts"), "utf8");
const GLOBAL_SETUP = readFileSync(path.join(ROOT, "e2e", "global-setup.ts"), "utf8");

describe("e2e.yml playwright job (15)", () => {
  it("runs on push, pull_request and workflow_dispatch from one hosted job", () => {
    expect(E2E_WORKFLOW).toMatch(/on:[\s\S]*push:[\s\S]*pull_request:[\s\S]*workflow_dispatch:/);
    expect(E2E_WORKFLOW).not.toContain("github.event_name");
    expect(E2E_WORKFLOW).not.toContain("self-hosted");
    expect(E2E_WORKFLOW).toContain("runs-on: ubuntu-24.04");
  });

  it("caches the Playwright browsers keyed on the Playwright version", () => {
    expect(E2E_WORKFLOW).toContain("~/.cache/ms-playwright");
    expect(E2E_WORKFLOW).toContain("steps.pw.outputs.version");
  });

  it("runs the suite and uploads the report", () => {
    expect(E2E_WORKFLOW).toMatch(/run:\s*pnpm exec playwright test/);
    expect(E2E_WORKFLOW).toContain("upload-artifact");
    expect(E2E_WORKFLOW).toContain("playwright-report");
  });

  it("uploads test-results/ so an on-retry trace bundle is retrievable (15→16)", () => {
    expect(E2E_WORKFLOW).toContain("test-results/");
  });
});

describe("playwright.config token-free guarantee (15)", () => {
  it("pins CLAUDE_BIN at the fake-claude stub so CI needs no real claude", () => {
    // 14.3's deterministic, token-free agent run depends on this. Drop it and the gated
    // approval throughline would spawn real `claude`, which no CI runner has.
    expect(PW_CONFIG).toContain("CLAUDE_BIN");
    expect(PW_CONFIG).toContain("fake-claude.mjs");
  });
});

describe("playwright.config CI flake safety net (16)", () => {
  it("retries only in CI, never locally", () => {
    // A silent revert to `retries: 0` re-arms the no-diagnostic-flake foot-gun; a blanket
    // local retry would hide exactly the cross-spec flakes 14.3 fixed.
    expect(PW_CONFIG).toMatch(/retries:\s*process\.env\.CI\s*\?\s*2\s*:\s*0/);
  });

  it("captures a trace + screenshot + video on the retry/failure", () => {
    expect(PW_CONFIG).toContain('trace: "on-first-retry"');
    expect(PW_CONFIG).toContain('screenshot: "only-on-failure"');
    expect(PW_CONFIG).toContain('video: "retain-on-failure"');
  });
});

describe("playwright.config CI budget (todo-13)", () => {
  it("stops a broken CI suite before the 20-min job limit so the report still uploads", () => {
    expect(PW_CONFIG).toMatch(/maxFailures:\s*process\.env\.CI\s*\?\s*5\s*:\s*0/);
    expect(PW_CONFIG).toMatch(/globalTimeout:\s*process\.env\.CI\s*\?\s*15\s*\*\s*60_000\s*:\s*0/);
    expect(E2E_WORKFLOW).toContain("timeout-minutes: 20");
  });

  it("boots the servers with pnpm, not npm", () => {
    expect(PW_CONFIG).toContain('command: "pnpm run api:dev"');
    expect(PW_CONFIG).toContain('command: "pnpm run web:dev"');
    expect(PW_CONFIG).not.toMatch(/command:\s*"npm /);
  });
});

describe("e2e global-setup engine pin (todo-13)", () => {
  it("switches the engine to claude so the fake-claude stub actually runs", () => {
    expect(GLOBAL_SETUP).toMatch(/\.put\("\/api\/system\/ai-engine-switch"/);
    expect(GLOBAL_SETUP).toMatch(/engine:\s*"claude"/);
  });

  it("pins the engine before seeding any agent or task", () => {
    const pin = GLOBAL_SETUP.indexOf("await pinClaudeEngine(");
    expect(pin).toBeGreaterThan(-1);
    expect(pin).toBeLessThan(GLOBAL_SETUP.indexOf('"/api/agents"'));
    expect(pin).toBeLessThan(GLOBAL_SETUP.indexOf('"/api/tasks"'));
  });
});
