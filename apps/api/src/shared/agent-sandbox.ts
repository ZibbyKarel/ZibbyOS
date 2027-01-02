import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { dataDir } from "./data-dir";

/** On by default on macOS; `ZIBBY_AGENT_SANDBOX=0` switches the agent sandbox below off. */
export const AGENT_SANDBOX_ENV = "ZIBBY_AGENT_SANDBOX";
const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

/**
 * Env every sandboxed agent (and so every MCP server it starts) gets: macOS refuses a nested
 * seatbelt, so Chrome's own sandbox fails to initialise inside ours ("sandbox initialization
 * failed: Operation not permitted") and the browser dies at launch. This tells every
 * `playwright-mcp` — generated or hand-made recipe — to launch Chrome with `--no-sandbox`; the
 * outer agent sandbox still binds Chrome and all its child processes.
 */
export const SANDBOXED_AGENT_ENV: Readonly<Record<string, string>> = {
  PLAYWRIGHT_MCP_SANDBOX: "false",
};

/**
 * The data-dir directories that hold stored secrets (security audit leads 8/9): integration,
 * MCP, AI-provider, project and download-provider credentials, the download link collector (what the operator copied), the `.secrets` bearers (KB run token, run-id key)
 * and the chat dir (live chat MCP bearers). The ONE list: RunnerCore pins it in
 * `ZIBBY_SECRET_DIRS` for the approval hook and the agent sandbox denies it. Mirrors each
 * store's own resolver (`resolveCredentialsDir`, `resolveMcpCredentialsDir`, `aiProvidersDir`,
 * `resolveProjectSecretsDir`, `resolveDownloadCredentialsDir`, `resolveDownloadCollectorDir`, `resolveChatDir`, the KB token file); the module files are not
 * imported here, which would pull their Nest modules into the runner.
 */
export function storedSecretDirs(): string[] {
  return [
    dataDir("credentials"),
    dataDir("mcp-credentials"),
    dataDir("ai-providers"),
    dataDir("project-secrets"),
    dataDir("download-credentials"),
    dataDir("download-collector"),
    dataDir(".secrets"),
    dataDir("chat"),
  ];
}

/**
 * `p` as written and as the kernel sees it: the real path of its deepest existing ancestor
 * plus the rest, so a dir created after the spawn under a symlinked parent still matches.
 */
function withRealPath(p: string): string[] {
  const abs = path.resolve(p);
  let head = abs;
  while (!existsSync(head) && path.dirname(head) !== head) head = path.dirname(head);
  try {
    return [abs, path.join(realpathSync.native(head), path.relative(head, abs))];
  } catch {
    return [abs];
  }
}

/** The directories the agent sandbox denies: the operator/instance tokens (lead 3) + {@link storedSecretDirs}. */
export function agentSecretDirs(): string[] {
  const dirs = [path.join(homedir(), ".config", "zibby"), ...storedSecretDirs()];
  for (const name of ["ZIBBY_OPERATOR_TOKEN_FILE", "ZIBBY_INSTANCE_TOKEN_FILE"]) {
    const file = process.env[name];
    if (file) dirs.push(path.dirname(path.resolve(file)));
  }
  return [...new Set(dirs.flatMap(withRealPath))];
}

/**
 * Directories whose files ZIBBY itself trusts at boot, so a sandboxed agent may read but never
 * write them: the download state (a batch file with `acceptedAt` starts a transfer) and the
 * approvals (an approved `download-batch` starts one too), and the roadmap (a `todo` item or a
 * flipped `autoImplement` in `_config.json` starts paid work). Agents reach them only through the
 * API, never by file.
 */
export function agentReadOnlyDirs(): string[] {
  const dirs = [dataDir("downloads"), dataDir("approvals"), dataDir("roadmap")];
  return [...new Set(dirs.flatMap(withRealPath))];
}

/**
 * Everything allowed except reading or writing the secret directories — an OS-level denial —
 * and writing the `readOnly` ones.
 * `readable` files (a turn's own `--mcp-config`, which the CLI must read) are carved back out,
 * read-only: the later rule wins.
 */
export function agentSandboxProfile(
  dirs: string[] = agentSecretDirs(),
  readable: string[] = [],
  readOnly: string[] = agentReadOnlyDirs(),
): string {
  const quote = (kind: string, ps: string[]) =>
    ps.map((p) => `(${kind} ${JSON.stringify(p)})`).join(" ");
  const deny =
    (dirs.length ? `(deny file-read* file-write* ${quote("subpath", dirs)})` : "") +
    (readOnly.length ? `(deny file-write* ${quote("subpath", readOnly)})` : "");
  const files = [...new Set(readable.filter(Boolean).flatMap(withRealPath))];
  if (!files.length) return `(version 1)(allow default)${deny}`;
  // A runtime's realpath lstat()s every parent, so the file's own dir gets its metadata
  // (stat only: listing it is file-read-data, still denied).
  const parents = [...new Set(files.map((f) => path.dirname(f)))];
  return (
    `(version 1)(allow default)${deny}(allow file-read* ${quote("literal", files)})` +
    `(allow file-read-metadata ${quote("literal", parents)})`
  );
}

/** Whether agents run inside the macOS sandbox, so the files it protects can be trusted. */
export function agentSandboxActive(env: Record<string, string | undefined> = process.env): boolean {
  const flag = env[AGENT_SANDBOX_ENV];
  const on = flag === "1" || (flag !== "0" && !env.VITEST);
  return on && process.platform === "darwin" && existsSync(SANDBOX_EXEC);
}

/**
 * Wraps an agent command so the kernel refuses it (and every child it starts) the secret
 * directories, whatever tool or path trick it uses. macOS only; {@link AGENT_SANDBOX_ENV}=`0`
 * switches it off, and under vitest it is on only when set to `1` (tests spawn fake commands).
 * `readable`: files inside those dirs the command itself must read (see {@link agentSandboxProfile}).
 * The command runs through `/usr/bin/env` with {@link SANDBOXED_AGENT_ENV} set (`env` execs it,
 * so the pid stays the command's own).
 */
export function sandboxAgentCommand(
  command: string,
  args: string[],
  env: Record<string, string | undefined> = process.env,
  readable: string[] = [],
): { command: string; args: string[] } {
  if (!agentSandboxActive(env)) return { command, args };
  return {
    command: SANDBOX_EXEC,
    args: [
      "-p",
      agentSandboxProfile(agentSecretDirs(), readable),
      "/usr/bin/env",
      ...Object.entries(SANDBOXED_AGENT_ENV).map(([k, v]) => `${k}=${v}`),
      command,
      ...args,
    ],
  };
}
