import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Inject, Injectable } from "@nestjs/common";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ReadBuffer, serializeMessage } from "@modelcontextprotocol/sdk/shared/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import {
  AGENT_ID_REGEX,
  type McpProbeResult,
  McpProbeResultSchema,
  type McpServer,
  isExclusiveMcpServer,
} from "@zibby/contracts";
import { agentBaseEnv } from "../shared/agent-env";
import {
  ensureDir,
  isErrnoException,
  resolveSafeFile,
  safeJson,
  writeFileAtomic,
} from "../shared/file-storage";
import { McpCredentialsStore } from "./mcp-credentials.store";
import { McpExclusiveLocksService } from "./mcp-exclusive-locks.service";
import { type McpLaunchConfig, credentialSecrets, mcpLaunchConfig } from "./mcp-launch-config";

/** DI token for the gitignored dir holding each server's last probe result (`<id>.json`). */
export const MCP_STATE_DIR = "MCP_STATE_DIR";

const STDOUT_CAP = 4 * 1024 * 1024;
const STDERR_CAP = 16 * 1024;
const EXCERPT = 300;
const MAX_TOOLS = 500;
const MAX_DESC = 500;

interface Handshake {
  serverInfo?: { name?: string; version?: string };
  tools: { name: string; description?: string }[];
  /** `performance.now()` when tools/list answered — latency excludes the teardown. */
  doneAt: number;
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);

/** Replace every secret value (longest first, so a prefix can't leave a tail behind) with `***`. */
function redactor(secrets: readonly string[]): (text: string) => string {
  const sorted = [...secrets].sort((a, b) => b.length - a.length);
  return (text) => sorted.reduce((acc, secret) => acc.replaceAll(secret, "***"), text);
}

/** Rejects when `signal` aborts — raced against work that might not honour the signal. */
function deadline(signal: AbortSignal, ms: number): Promise<never> {
  return new Promise((_, reject) => {
    const fail = () => reject(new Error(`No answer within ${Math.round(ms / 1000)} s.`));
    if (signal.aborted) fail();
    else signal.addEventListener("abort", fail, { once: true });
  });
}

/** Signal the child's whole process group (it was spawned detached), so `npx`-style wrappers' children die too. */
function signalGroup(child: ChildProcessWithoutNullStreams, sig: NodeJS.Signals): void {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, sig);
  } catch {
    child.kill(sig); // no group (already gone, or a platform without groups)
  }
}

/** SIGTERM, then SIGKILL after `graceMs`; resolves once the child has exited. */
async function killChild(child: ChildProcessWithoutNullStreams, graceMs: number): Promise<void> {
  if (child.pid === undefined) return; // never started (spawn error)
  const running = child.exitCode === null && child.signalCode === null;
  const exited = running
    ? new Promise<void>((resolve) => child.once("exit", () => resolve()))
    : Promise.resolve();
  signalGroup(child, "SIGTERM");
  await Promise.race([exited, sleep(graceMs)]);
  signalGroup(child, "SIGKILL"); // a no-op when the group is already gone
  await exited;
}

/** A minimal SDK `Transport` over a child we spawned ourselves (so we own its lifetime and caps). */
class ChildStdioTransport implements Transport {
  onmessage?: (message: JSONRPCMessage) => void;
  onerror?: (error: Error) => void;
  onclose?: () => void;
  private readonly buffer = new ReadBuffer();

  constructor(private readonly child: ChildProcessWithoutNullStreams) {}

  async start(): Promise<void> {
    this.child.stdout.on("data", (chunk: Buffer) => {
      this.buffer.append(chunk);
      for (;;) {
        let message: JSONRPCMessage | null;
        try {
          message = this.buffer.readMessage();
        } catch {
          continue; // a non-JSON-RPC line (a server logging to stdout) — skip it
        }
        if (message === null) break;
        this.onmessage?.(message);
      }
    });
    this.child.once("close", () => this.onclose?.());
  }

  async send(message: JSONRPCMessage): Promise<void> {
    this.child.stdin.write(serializeMessage(message));
  }

  async close(): Promise<void> {
    // The probe kills the child itself, in its `finally`.
  }
}

/**
 * Operator-triggered MCP health probe: starts a registry server exactly as a run
 * would ({@link mcpLaunchConfig} + the stored credentials; stdio env from
 * {@link agentBaseEnv}, which drops the operator/instance tokens), runs
 * initialize → notifications/initialized → tools/list through the SDK `Client`, and
 * records the result in a gitignored sidecar (`<MCP_STATE_DIR>/<id>.json`).
 *
 * Bounds: one wall-clock `timeoutMs` for the whole check; a stdio child is spawned
 * without a shell in its own process group and always killed in `finally` (SIGTERM,
 * SIGKILL after `killGraceMs`); stdout/stderr are size-capped; http/sse never follow
 * a redirect nor leave the configured origin. Every server-originated string is
 * redacted of the stored secret values before it is returned or persisted. Nothing
 * is logged.
 */
@Injectable()
export class McpProbeService {
  /** Total budget for one check. Public for tests. */
  timeoutMs = 10_000;
  /** SIGTERM → SIGKILL grace. Public for tests. */
  killGraceMs = 1_000;

  constructor(
    @Inject(MCP_STATE_DIR) private readonly stateDir: string,
    private readonly credentials: McpCredentialsStore,
    private readonly locks: McpExclusiveLocksService,
  ) {}

  /**
   * Probe `server`, persist the result as its `lastProbe`, and return it. Only what a run
   * could use is started: a disabled row is refused (and recorded). A one-user server
   * (persistent browser profile) whose lock a run holds is refused WITHOUT recording, so
   * a healthy last result isn't overwritten by "busy".
   */
  async probe(server: McpServer): Promise<McpProbeResult> {
    const checkedAt = new Date().toISOString();
    if (!server.enabled) {
      const refused = {
        ok: false,
        checkedAt,
        error: "The server is disabled, so no run can use it.",
      };
      await this.write(server.id, refused);
      return refused;
    }
    const release = isExclusiveMcpServer(server) ? this.locks.tryAcquire([server.id]) : () => {};
    if (!release) return { ok: false, checkedAt, error: "A run is using this server right now." };
    try {
      const result = await this.handshake(server, checkedAt);
      await this.write(server.id, result);
      return result;
    } finally {
      release();
    }
  }

  /** The last recorded probe, or undefined when never checked / unreadable. */
  async last(serverId: string): Promise<McpProbeResult | undefined> {
    const file = this.file(serverId);
    if (file === null) return undefined;
    try {
      const parsed = McpProbeResultSchema.safeParse(safeJson(await fs.readFile(file, "utf8")));
      return parsed.success ? parsed.data : undefined;
    } catch (error) {
      if (isErrnoException(error) && error.code === "ENOENT") return undefined;
      throw error;
    }
  }

  /** Drop the sidecar (delete cascade). Missing is fine. */
  async forget(serverId: string): Promise<void> {
    const file = this.file(serverId);
    if (file === null) return;
    await fs.rm(file, { force: true });
  }

  private file(serverId: string): string | null {
    return resolveSafeFile(this.stateDir, serverId, ".json", AGENT_ID_REGEX);
  }

  private async write(serverId: string, result: McpProbeResult): Promise<void> {
    const file = this.file(serverId);
    if (file === null) return;
    await ensureDir(this.stateDir);
    await writeFileAtomic(file, JSON.stringify(result));
  }

  private async handshake(server: McpServer, checkedAt: string): Promise<McpProbeResult> {
    const creds = await this.credentials.read(server.id).catch(() => null);
    const redact = redactor(credentialSecrets(creds));
    const config = mcpLaunchConfig(server, creds);
    const signal = AbortSignal.timeout(this.timeoutMs);
    const stderr = { text: "" };
    const started = performance.now();
    try {
      const { serverInfo, tools, doneAt } =
        config.type === "stdio"
          ? await this.viaStdio(config, signal, stderr)
          : await this.viaHttp(config, signal);
      return {
        ok: true,
        checkedAt,
        latencyMs: Math.round(doneAt - started),
        ...(serverInfo
          ? {
              serverInfo: {
                ...(serverInfo.name ? { name: clip(redact(serverInfo.name), 200) } : {}),
                ...(serverInfo.version ? { version: clip(redact(serverInfo.version), 100) } : {}),
              },
            }
          : {}),
        tools: tools.slice(0, MAX_TOOLS).map((tool) => ({
          name: clip(redact(tool.name), 200),
          ...(tool.description ? { description: clip(redact(tool.description), MAX_DESC) } : {}),
        })),
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // Redact before clipping, so a secret cut in half by the clip can't survive.
      const tail = stderr.text.trim()
        ? ` stderr: ${clip(redact(stderr.text.trim()), EXCERPT)}`
        : "";
      return { ok: false, checkedAt, error: clip(redact(message), EXCERPT) + tail };
    }
  }

  /** Spawn the command (argv, no shell, own process group, throwaway cwd) and handshake over stdio. */
  private async viaStdio(
    config: Extract<McpLaunchConfig, { type: "stdio" }>,
    signal: AbortSignal,
    stderr: { text: string },
  ): Promise<Handshake> {
    if (!config.command) throw new Error("No command is configured.");
    // A run spawns its servers in its sandbox; a probe has none, so it gets an empty temp dir.
    const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "zibby-mcp-probe-"));
    const child = spawn(config.command, config.args ?? [], {
      cwd,
      env: agentBaseEnv(config.env),
      shell: false,
      detached: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdoutBytes = 0;
    const failed = new Promise<never>((_, reject) => {
      child.once("error", (error) =>
        reject(new Error(`Could not start the command: ${error.message}`)),
      );
      child.once("exit", (code, sig) =>
        reject(new Error(`The server exited before answering (${sig ?? `code ${code}`}).`)),
      );
      child.stdout.on("data", (chunk: Buffer) => {
        stdoutBytes += chunk.length;
        if (stdoutBytes > STDOUT_CAP) reject(new Error("The server wrote too much output."));
      });
    });
    failed.catch(() => {}); // observed via the race below; never an unhandled rejection
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderr.text.length < STDERR_CAP) stderr.text += chunk.toString("utf8");
    });
    child.stdin.on("error", () => {}); // EPIPE when the server dies mid-write — reported via `failed`
    try {
      return await Promise.race([
        this.listTools(new ChildStdioTransport(child), signal),
        failed,
        deadline(signal, this.timeoutMs),
      ]);
    } finally {
      await killChild(child, this.killGraceMs);
      await fs.rm(cwd, { recursive: true, force: true });
    }
  }

  /** One streamable-http (or legacy sse) session to the configured URL only. */
  private async viaHttp(
    config: Extract<McpLaunchConfig, { type: "http" | "sse" }>,
    signal: AbortSignal,
  ): Promise<Handshake> {
    if (!config.url) throw new Error("No URL is configured.");
    const url = new URL(config.url);
    // Redirects are refused outright (a followed one would carry the secret headers along),
    // and no request may leave the configured origin.
    const guardedFetch = async (input: string | URL, init?: RequestInit): Promise<Response> => {
      if (new URL(input).origin !== url.origin) {
        throw new Error("The server pointed the client at another origin.");
      }
      const response = await fetch(input, {
        ...init,
        redirect: "manual",
        signal: init?.signal ? AbortSignal.any([init.signal, signal]) : signal,
      });
      if (response.status >= 300 && response.status < 400) {
        throw new Error(`The server answered with a redirect (HTTP ${response.status}).`);
      }
      return response;
    };
    const options = { requestInit: { headers: config.headers ?? {} }, fetch: guardedFetch };
    const transport =
      config.type === "sse"
        ? new SSEClientTransport(url, options)
        : new StreamableHTTPClientTransport(url, options);
    return Promise.race([this.listTools(transport, signal), deadline(signal, this.timeoutMs)]);
  }

  /** initialize → notifications/initialized (the SDK sends it) → tools/list, first page. */
  private async listTools(transport: Transport, signal: AbortSignal): Promise<Handshake> {
    const client = new Client({ name: "zibby-mcp-probe", version: "1.0.0" });
    try {
      await client.connect(transport, { signal, timeout: this.timeoutMs });
      // ponytail: first page only; follow `nextCursor` if a server pages a short tool list.
      const { tools } = await client.listTools(undefined, { signal, timeout: this.timeoutMs });
      const info = client.getServerVersion();
      return {
        ...(info ? { serverInfo: { name: info.name, version: info.version } } : {}),
        tools: tools.map((tool) => ({ name: tool.name, description: tool.description })),
        doneAt: performance.now(),
      };
    } finally {
      await client.close().catch(() => {});
    }
  }
}
