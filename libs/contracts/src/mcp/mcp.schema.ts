import { z } from "zod";
import { AGENT_ID_REGEX } from "../agents/agent.schema";

/**
 * Allowed shape of an MCP server `id` — the same restrictive pattern agents use
 * (the id doubles as the on-disk file name AND as the server key passed to
 * `--mcp-config`, so no separators / traversal). The id also forms the
 * `mcp__<id>__*` allow-token, so it must be a clean identifier.
 */
export const McpServerIdSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(AGENT_ID_REGEX, "id may only contain letters, numbers, '.', '_' and '-'");

/** Transport an MCP server speaks. `type` is immutable after create (drives config). */
export const McpTransportSchema = z.enum(["stdio", "http", "sse"]);
export type McpTransport = z.infer<typeof McpTransportSchema>;

/**
 * A connected MCP server (managed from the UI). On disk: one `<id>.json` under
 * `data/mcp-servers`. The runner injects every ENABLED server into each run via
 * `--mcp-config` and widens `--allowedTools` with `mcp__<id>__*`. Secrets (auth
 * tokens, stdio env, secret headers) live in a separate gitignored store and are
 * never persisted on, nor served from, the entity — only `hasCredentials` is
 * exposed (Law 3 / credentials hygiene). `command`/`args` apply to stdio; `url`/
 * `headers` to http/sse (non-secret headers only — secret ones go in credentials).
 */
export const McpServerSchema = z.object({
  id: McpServerIdSchema,
  name: z.string().min(1).optional(),
  desc: z.string().optional(),
  type: McpTransportSchema,
  command: z.string().min(1).optional(),
  args: z.array(z.string()).optional(),
  url: z.string().url().optional(),
  headers: z.record(z.string(), z.string()).optional(),
  enabled: z.boolean().default(true),
  /** Inject only into runs whose agent `tools`/`toolGrants` reference this server (heavy servers like Playwright). */
  grantOnly: z.boolean().optional(),
  /**
   * One run at a time may use this server (a persistent browser profile allows ONE
   * browser). Unset = auto: a stdio server whose args carry `--user-data-dir` (and not
   * `--isolated`) is exclusive; `false` opts such a server out. See `isExclusiveMcpServer`.
   */
  exclusive: z.boolean().optional(),
  /** Computed at read time: whether a credentials file exists. Never persisted. */
  hasCredentials: z.boolean().default(false),
});
export type McpServer = z.infer<typeof McpServerSchema>;

/**
 * Result of an operator-triggered health probe (`POST /api/mcp-servers/:id/probe`):
 * initialize → tools/list against the server as a run would launch it. A failed
 * probe is still a 200 with `ok: false` and a short, secret-stripped `error`. The
 * last result is kept in a gitignored state sidecar and served as `lastProbe`.
 */
export const McpProbeResultSchema = z.object({
  ok: z.boolean(),
  checkedAt: z.string().datetime(),
  latencyMs: z.number().int().nonnegative().optional(),
  serverInfo: z.object({ name: z.string().optional(), version: z.string().optional() }).optional(),
  tools: z.array(z.object({ name: z.string(), description: z.string().optional() })).optional(),
  error: z.string().optional(),
});
export type McpProbeResult = z.infer<typeof McpProbeResultSchema>;

/** `GET /api/mcp-servers/:id` — the entity plus its last probe result, if any. */
export const McpServerDetailSchema = McpServerSchema.extend({
  lastProbe: McpProbeResultSchema.optional(),
});
export type McpServerDetail = z.infer<typeof McpServerDetailSchema>;

/**
 * Create body — id + type + the transport's connection fields. A `stdio` server
 * requires `command`; an `http`/`sse` server requires `url` (enforced by the
 * superRefine, surfaced as 422 by the controller). Status/computed fields are
 * server-owned, so omitted.
 */
export const CreateMcpServerSchema = z
  .object({
    id: McpServerIdSchema,
    name: z.string().min(1).optional(),
    desc: z.string().optional(),
    type: McpTransportSchema,
    command: z.string().min(1).optional(),
    args: z.array(z.string()).optional(),
    url: z.string().url().optional(),
    headers: z.record(z.string(), z.string()).optional(),
    enabled: z.boolean().optional(),
    /** Inject only into runs whose agent `tools`/`toolGrants` reference this server (heavy servers like Playwright). */
    grantOnly: z.boolean().optional(),
    /**
     * One run at a time may use this server (a persistent browser profile allows ONE
     * browser). Unset = auto: a stdio server whose args carry `--user-data-dir` (and not
     * `--isolated`) is exclusive; `false` opts such a server out. See `isExclusiveMcpServer`.
     */
    exclusive: z.boolean().optional(),
  })
  .superRefine((val, ctx) => {
    if (val.type === "stdio" && !val.command) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "stdio server requires a command",
        path: ["command"],
      });
    }
    if ((val.type === "http" || val.type === "sse") && !val.url) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "http/sse server requires a url",
        path: ["url"],
      });
    }
  });
export type CreateMcpServerInput = z.infer<typeof CreateMcpServerSchema>;

/**
 * Update body — `id`, `type` (drives the config union) and the computed
 * `hasCredentials` are immutable; the rest is partial.
 */
export const UpdateMcpServerSchema = McpServerSchema.omit({
  id: true,
  type: true,
  hasCredentials: true,
}).partial();
export type UpdateMcpServerInput = z.infer<typeof UpdateMcpServerSchema>;

/**
 * Closed, write-only credentials body. `env` injects secret env vars into a stdio
 * server's process; `headers` add secret request headers to an http/sse server;
 * `authToken` is shorthand for a Bearer header. Nothing else parses, so a
 * misdirected secret can't be stored. Write-only over HTTP — no read endpoint.
 */
export const McpCredentialsInputSchema = z
  .object({
    env: z.record(z.string(), z.string()).optional(),
    headers: z.record(z.string(), z.string()).optional(),
    authToken: z.string().min(1).optional(),
  })
  .strict();
export type McpCredentialsInput = z.infer<typeof McpCredentialsInputSchema>;

/**
 * Whether a server admits only one user at a time (a stage/run using it takes a lock
 * first). An explicit `exclusive` wins; otherwise a stdio server whose args carry
 * `--user-data-dir` (a persistent browser profile) and not `--isolated` is exclusive.
 */
export function isExclusiveMcpServer(
  server: Pick<McpServer, "exclusive" | "type" | "args">,
): boolean {
  if (server.exclusive !== undefined) return server.exclusive;
  if (server.type !== "stdio") return false;
  const joined = (server.args ?? []).join(" ");
  const has = (flag: string) => new RegExp(`(^|[\\s"'])${flag}(=|[\\s"']|$)`).test(joined);
  return has("--user-data-dir") && !has("--isolated");
}
