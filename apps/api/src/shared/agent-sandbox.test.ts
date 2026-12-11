import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AGENT_SANDBOX_ENV, agentSandboxProfile, sandboxAgentCommand } from "./agent-sandbox";

describe("agent sandbox (lead 3)", () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it("is off when switched off, and under vitest unless asked for", () => {
    const plain = { command: "claude", args: ["-p", "x"] };
    expect(sandboxAgentCommand("claude", ["-p", "x"], { [AGENT_SANDBOX_ENV]: "0" })).toEqual(plain);
    expect(sandboxAgentCommand("claude", ["-p", "x"], { VITEST: "true" })).toEqual(plain);
  });

  it.runIf(process.platform === "darwin")("is on by default", () => {
    expect(sandboxAgentCommand("claude", [], {}).command).toBe("/usr/bin/sandbox-exec");
  });

  it.runIf(process.platform === "darwin")("wraps the command when the switch is on", () => {
    const wrapped = sandboxAgentCommand("claude", ["-p", "x"], { [AGENT_SANDBOX_ENV]: "1" });
    expect(wrapped.command).toBe("/usr/bin/sandbox-exec");
    expect(wrapped.args.slice(0, 1)).toEqual(["-p"]);
    expect(wrapped.args[1]).toContain(".config/zibby");
    expect(wrapped.args.slice(2)).toEqual(["claude", "-p", "x"]);
  });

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
});
