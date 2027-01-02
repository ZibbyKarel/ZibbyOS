import * as os from "node:os";
import type { McpCredentialsInput, McpServer } from "@zibby/contracts";

/** How a registry MCP server is started: a stdio command or an http/sse endpoint. */
export type McpLaunchConfig =
  | { type: "stdio"; command?: string; args?: string[]; env?: Record<string, string> }
  | { type: "http" | "sse"; url?: string; headers?: Record<string, string> };

/** `$HOME` / `${HOME}` in a recipe's command or args: the CLIs spawn without a shell. */
const expandHomeVar = (value: string): string =>
  value.replace(/\$\{HOME\}|\$HOME(?![A-Za-z0-9_])/g, () => os.homedir());

/**
 * A registry server's launch config with its stored secret merged in — the ONE place
 * both the runner's `--mcp-config` and the health probe build it. A stdio server gets
 * its secret `env`; an http/sse server gets its plain `headers`, the secret `headers`,
 * an `authToken` as `Authorization: Bearer`, then `extraHeaders` (the runner's run-id
 * capability headers; the probe passes none).
 */
export function mcpLaunchConfig(
  server: McpServer,
  creds: McpCredentialsInput | null,
  extraHeaders: Record<string, string> = {},
): McpLaunchConfig {
  if (server.type === "stdio") {
    return {
      type: "stdio",
      ...(server.command ? { command: expandHomeVar(server.command) } : {}),
      ...(server.args ? { args: server.args.map(expandHomeVar) } : {}),
      ...(creds?.env ? { env: creds.env } : {}),
    };
  }
  const headers = {
    ...(server.headers ?? {}),
    ...(creds?.headers ?? {}),
    ...(creds?.authToken ? { Authorization: `Bearer ${creds.authToken}` } : {}),
    ...extraHeaders,
  };
  return {
    type: server.type,
    ...(server.url ? { url: server.url } : {}),
    ...(Object.keys(headers).length > 0 ? { headers } : {}),
  };
}

/** Every secret value in a credentials record (env values, secret headers, the token). */
export function credentialSecrets(creds: McpCredentialsInput | null): string[] {
  if (!creds) return [];
  return [
    ...Object.values(creds.env ?? {}),
    ...Object.values(creds.headers ?? {}),
    ...(creds.authToken ? [creds.authToken] : []),
  ].filter((v) => v.length > 0);
}
