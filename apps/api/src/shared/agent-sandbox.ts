import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

/** Opt-in switch: `ZIBBY_AGENT_SANDBOX=1` wraps agent processes in the macOS sandbox below. */
export const AGENT_SANDBOX_ENV = "ZIBBY_AGENT_SANDBOX";
const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

/** The directories that hold the operator and instance tokens (security audit run-1, lead 3). */
export function operatorSecretDirs(): string[] {
  const dirs = [path.join(homedir(), ".config", "zibby")];
  for (const name of ["ZIBBY_OPERATOR_TOKEN_FILE", "ZIBBY_INSTANCE_TOKEN_FILE"]) {
    const file = process.env[name];
    if (file) dirs.push(path.dirname(path.resolve(file)));
  }
  // The sandbox matches resolved paths, so name both the path as written and its real path.
  return [...new Set(dirs.flatMap((d) => (existsSync(d) ? [d, realpathSync(d)] : [d])))];
}

/** Everything allowed except reading or writing the token directories — an OS-level denial. */
export function agentSandboxProfile(dirs: string[] = operatorSecretDirs()): string {
  const paths = dirs.map((d) => `(subpath ${JSON.stringify(d)})`).join(" ");
  return `(version 1)(allow default)(deny file-read* file-write* ${paths})`;
}

/**
 * Wraps an agent command so the kernel refuses it (and every child it starts) the token
 * directories, whatever tool or path trick it uses. Off unless {@link AGENT_SANDBOX_ENV} is `1`,
 * and only on macOS; otherwise the command comes back unchanged.
 */
export function sandboxAgentCommand(
  command: string,
  args: string[],
  env: Record<string, string | undefined> = process.env,
): { command: string; args: string[] } {
  if (env[AGENT_SANDBOX_ENV] !== "1" || process.platform !== "darwin" || !existsSync(SANDBOX_EXEC))
    return { command, args };
  return { command: SANDBOX_EXEC, args: ["-p", agentSandboxProfile(), command, ...args] };
}
