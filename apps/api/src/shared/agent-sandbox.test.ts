import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AGENT_SANDBOX_ENV,
  agentReadOnlyDirs,
  agentSandboxActive,
  agentSandboxProfile,
  agentSecretDirs,
  sandboxAgentCommand,
  storedSecretDirs,
} from "./agent-sandbox";
import { dataDir } from "./data-dir";

describe("agent sandbox (lead 3)", () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    dir = undefined;
  });

  it("is off when switched off, and under vitest unless asked for", () => {
    const plain = { command: "claude", args: ["-p", "x"] };
    expect(sandboxAgentCommand("claude", ["-p", "x"], { [AGENT_SANDBOX_ENV]: "0" })).toEqual(plain);
    expect(sandboxAgentCommand("claude", ["-p", "x"], { VITEST: "true" })).toEqual(plain);
  });

  it("says when agents are not sandboxed", () => {
    expect(agentSandboxActive({ [AGENT_SANDBOX_ENV]: "0" })).toBe(false);
    expect(agentSandboxActive({ VITEST: "true" })).toBe(false);
  });

  it.runIf(process.platform === "darwin")("says agents are sandboxed by default", () => {
    expect(agentSandboxActive({})).toBe(true);
  });

  it.runIf(process.platform === "darwin")("is on by default", () => {
    expect(sandboxAgentCommand("claude", [], {}).command).toBe("/usr/bin/sandbox-exec");
  });

  it.runIf(process.platform === "darwin")("wraps the command when the switch is on", () => {
    const wrapped = sandboxAgentCommand("claude", ["-p", "x"], { [AGENT_SANDBOX_ENV]: "1" });
    expect(wrapped.command).toBe("/usr/bin/sandbox-exec");
    expect(wrapped.args.slice(0, 1)).toEqual(["-p"]);
    expect(wrapped.args[1]).toContain(".config/zibby");
    expect(wrapped.args.slice(2)).toEqual([
      "/usr/bin/env",
      "PLAYWRIGHT_MCP_SANDBOX=false",
      "claude",
      "-p",
      "x",
    ]);
  });

  it.runIf(process.platform === "darwin")(
    "tells the agent's children (playwright-mcp) to start Chrome without its own, nested sandbox",
    () => {
      const wrapped = sandboxAgentCommand("/bin/sh", ["-c", 'echo "$PLAYWRIGHT_MCP_SANDBOX"'], {
        [AGENT_SANDBOX_ENV]: "1",
      });
      const r = spawnSync(wrapped.command, wrapped.args, { encoding: "utf8" });
      expect(r.status).toBe(0);
      expect(r.stdout.trim()).toBe("false");
    },
  );

  it.runIf(process.platform === "darwin")(
    "the kernel refuses the token directory to the process and its children, by any path",
    () => {
      dir = realpathSync(mkdtempSync(path.join(tmpdir(), "zibby-sandbox-")));
      const secret = path.join(dir, "secret");
      mkdirSync(secret);
      writeFileSync(path.join(secret, "operator-token"), "s3cret");
      writeFileSync(path.join(dir, "plain"), "plain");
      const profile = agentSandboxProfile([secret]);
      const run = (script: string) =>
        spawnSync("/usr/bin/sandbox-exec", ["-p", profile, "/bin/sh", "-c", script], {
          cwd: dir,
          encoding: "utf8",
        });

      expect(run(`cat ${dir}/plain`).stdout).toBe("plain");
      // Direct, relative after cd, through a glob, and from a grandchild process.
      for (const script of [
        `cat ${secret}/operator-token`,
        `cd secret && cat operator-token`,
        `cat sec*/oper*`,
        `/bin/sh -c '/bin/sh -c "cat secret/operator-token"'`,
        `echo x > secret/operator-token`,
      ]) {
        const r = run(script);
        expect(r.status, script).not.toBe(0);
        expect(r.stdout, script).not.toContain("s3cret");
      }
      // Untouched from outside the sandbox.
      expect(
        execFileSync("/bin/cat", [path.join(secret, "operator-token")], { encoding: "utf8" }),
      ).toBe("s3cret");
    },
  );
  it("denies the token dir and every stored-secret dir (leads 3/8/9), carving out only what it is told", () => {
    const dirs = agentSecretDirs();
    expect(storedSecretDirs().map((d) => path.basename(d))).toEqual([
      "credentials",
      "mcp-credentials",
      "ai-providers",
      "project-secrets",
      "download-credentials",
      "download-collector",
      ".secrets",
      "chat",
    ]);
    const profile = agentSandboxProfile(dirs);
    for (const d of [...storedSecretDirs(), path.join(homedir(), ".config", "zibby")]) {
      expect(profile).toContain(`(subpath ${JSON.stringify(d)})`);
    }
    expect(profile).not.toContain("(allow file-read*");
    const carved = agentSandboxProfile(["/x/chat"], ["/x/chat/mcp-config_1_ab.json", ""]);
    expect(carved).toContain('(allow file-read* (literal "/x/chat/mcp-config_1_ab.json"))');
    expect(carved).toContain('(allow file-read-metadata (literal "/x/chat"))');
    expect(carved.indexOf("(deny ")).toBeLessThan(carved.indexOf("(allow file-read*"));
  });

  it.runIf(process.platform === "darwin")(
    "a carved-out file stays readable (read-only) while the rest of its denied dir does not",
    () => {
      dir = realpathSync(mkdtempSync(path.join(tmpdir(), "zibby-sandbox-")));
      const secret = path.join(dir, "chat");
      mkdirSync(secret);
      const config = path.join(secret, "mcp-config_1_ab.json");
      writeFileSync(config, '{"mcpServers":{}}');
      writeFileSync(path.join(secret, "mcp-config_2_cd.json"), "other-turn");
      const profile = agentSandboxProfile([secret], [config]);
      const node = (script: string) =>
        spawnSync("/usr/bin/sandbox-exec", ["-p", profile, process.execPath, "-e", script], {
          encoding: "utf8",
        });
      const read = node(
        `const fs=require("fs");process.stdout.write(fs.readFileSync(fs.realpathSync(${JSON.stringify(config)}),"utf8"))`,
      );
      expect(read.status, read.stderr).toBe(0);
      expect(read.stdout).toBe('{"mcpServers":{}}');
      for (const script of [
        `require("fs").readFileSync(${JSON.stringify(path.join(secret, "mcp-config_2_cd.json"))})`,
        `require("fs").readdirSync(${JSON.stringify(secret)})`,
        `require("fs").writeFileSync(${JSON.stringify(config)}, "x")`,
      ]) {
        expect(node(script).status, script).not.toBe(0);
      }
    },
  );

  it("keeps the roadmap (tickets and automation toggles) read-only for agents", () => {
    expect(agentReadOnlyDirs().some((d) => d.endsWith(`${path.sep}roadmap`))).toBe(true);
    vi.stubEnv("ROADMAP_DIR", "/x/board");
    expect(agentReadOnlyDirs()).not.toContain("/x/board");
    vi.unstubAllEnvs();
  });

  it("lists the download state and approvals dirs as read-only, and writes them into the profile", () => {
    const dirs = agentReadOnlyDirs();
    expect(dirs.some((d) => d.endsWith(`${path.sep}downloads`))).toBe(true);
    expect(dirs.some((d) => d.endsWith(`${path.sep}approvals`))).toBe(true);
    const profile = agentSandboxProfile([], [], ["/x/downloads"]);
    expect(profile).toContain('(deny file-write* (subpath "/x/downloads"))');
    expect(profile).not.toContain('(deny file-read* file-write* (subpath "/x/downloads"))');
  });

  it.runIf(process.platform === "darwin")(
    "the kernel lets the process read a read-only dir but not write, create or replace in it",
    () => {
      dir = realpathSync(mkdtempSync(path.join(tmpdir(), "zibby-sandbox-")));
      const state = path.join(dir, "downloads");
      mkdirSync(state);
      writeFileSync(path.join(state, "dl_1.json"), "state");
      const profile = agentSandboxProfile([], [], [state]);
      const run = (script: string) =>
        spawnSync("/usr/bin/sandbox-exec", ["-p", profile, "/bin/sh", "-c", script], {
          cwd: dir,
          encoding: "utf8",
        });
      expect(run(`cat ${state}/dl_1.json`).stdout).toBe("state");
      for (const script of [
        `echo x > ${state}/dl_1.json`,
        `echo x > ${state}/dl_2.json`,
        `mv ${state}/dl_1.json ${state}/dl_3.json`,
        `rm ${state}/dl_1.json`,
      ]) {
        expect(run(script).status, script).not.toBe(0);
      }
      expect(run(`echo ok > ${dir}/elsewhere`).status).toBe(0);
    },
  );
});

describe("per-store env overrides are gone", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("secret dirs come from the data root even when CREDENTIALS_DIR is set", () => {
    vi.stubEnv("CREDENTIALS_DIR", "/tmp/elsewhere");
    const dirs = storedSecretDirs();
    expect(dirs).toContain(dataDir("credentials"));
    expect(dirs).not.toContain("/tmp/elsewhere");
  });
});
