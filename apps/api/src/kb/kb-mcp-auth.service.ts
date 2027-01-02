import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Inject, Injectable, Optional } from "@nestjs/common";
import { dataDir } from "../shared/data-dir";

/** Optional DI token: where the persisted run bearer token lives
 * (default `dataDir(".secrets", "kb-run-token")`). */
export const KB_RUN_TOKEN_FILE = "KB_RUN_TOKEN_FILE";

const TOKEN_SHAPE = /^[0-9a-f]{64}$/;

/** Read the persisted run token (64 hex chars), or mint one and write it
 * atomically with mode 0600. A missing/short/garbage file is replaced. */
function loadOrMintRunToken(file: string): string {
  try {
    const existing = readFileSync(file, "utf8").trim();
    if (TOKEN_SHAPE.test(existing)) {
      chmodSync(file, 0o600);
      return existing;
    }
  } catch {
    // absent or unreadable → mint below
  }
  const minted = randomBytes(32).toString("hex");
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${minted}\n`, { mode: 0o600 });
  renameSync(tmp, file);
  return minted;
}

/**
 * TWO shared secrets for the `zibby-kb` MCP endpoint (`POST
 * /api/kb/mcp`) — a **run token** and a **chat token** — each minted once at
 * construction (`randomBytes(32).toString("hex")`). The CHAT token is in
 * memory only (per boot). The RUN token is persisted (0600, see
 * {@link KB_RUN_TOKEN_FILE}) so a run that survives an API restart keeps
 * authenticating its `zibby-kb` / `zibby-run` MCP calls; it is read from that
 * file at construction or minted once. No env var, no rotation. Mirrors `ChatMcpAuthService`'s
 * posture (`../chat/chat-mcp-auth.service.ts`) exactly, doubled.
 *
 * WHY TWO (fix round 1, finding F3 — the caller path was fail-OPEN):
 * `KbMcpController` used to decide its roots-resolution path on
 * `X-Zibby-Run-Id present ? rootsForRun : rootsForChat`. That header is
 * scoping input any same-uid process can omit at will — so a live agent run
 * could read its own seeded row's token out of its own 0600 MCP config, drop
 * the header, and reach `rootsForChat(undefined)`: every team's KB, with no
 * forgery needed at all.
 *
 * The fix makes the CREDENTIAL — not the header — the thing that decides the
 * path. `KbMcpAuthGuard` accepts EITHER token and records which one matched
 * as `req.kbCaller`; `KbMcpController` branches on THAT, never on header
 * presence:
 *
 * - The run token can only ever resolve via `KbScopeService.rootsForRun`,
 *   which fails CLOSED to `[]` without a real, currently-live run id.
 * - The chat token always resolves via `KbScopeService.rootsForChat`, full
 *   stop — with or without an `X-Zibby-Run-Id` header.
 *
 * See `KbMcpAuthGuard` for the constant-time matching (both tokens compared
 * with the SAME length-check-then-`timingSafeEqual` discipline as a single
 * token would be — having two doesn't weaken either comparison) and
 * `KbMcpController`'s class doc for the full four-row truth table this buys.
 *
 * BE ACCURATE ABOUT WHAT THIS BUYS: this is **leash integrity** for the
 * model's sanctioned surface — it now fails closed by default — NOT a hard
 * boundary against an arbitrary local process. Either token still sits in a
 * 0600 file readable by any same-uid process, exactly as one token would.
 * Do not build this out into a credential framework; it is two minted
 * strings and a branch.
 *
 * SINGLE source of truth: this class is provided by the leaf `KbAuthModule`
 * (`./kb-auth.module.ts` — no imports of its own), which `KbModule` imports
 * and re-exports, so `import`ing `KbModule` still resolves it. `McpModule`
 * and `ClaudeRunModule` import `KbAuthModule` directly instead (NOT the full
 * `KbModule`) — see `KbAuthModule`'s doc for why importing the full
 * `KbModule` back would close a real ES-import-level cycle. NestJS shares
 * ONE app-wide singleton across every importer, so `McpServersStorageService`
 * (`../mcp/mcp.storage.service.ts`, both its `McpModule` instance and
 * `ClaudeRunModule`'s independently-constructed duplicate) always resolves
 * the SAME instance as `KbMcpAuthGuard` — never a second, mismatched token
 * pair. That instance writes the RUN token — never the chat token — into the
 * seeded `zibby-kb` row's credentials. The chat token is not written
 * anywhere and is not reachable through `GET /api/mcp-servers`.
 */
@Injectable()
export class KbMcpAuthService {
  private readonly runToken: string;
  private readonly chatToken = randomBytes(32).toString("hex");

  constructor(
    @Optional() @Inject(KB_RUN_TOKEN_FILE) tokenFile: string = dataDir(".secrets", "kb-run-token"),
  ) {
    this.runToken = loadOrMintRunToken(tokenFile);
    // A second, server-only secret next to the run token: every run holds the run token, so
    // it cannot be the key that proves which run a request comes from.
    this.runIdKey = loadOrMintRunToken(join(dirname(tokenFile), "run-id-key"));
  }

  private readonly runIdKey: string;

  /** The `X-Zibby-Run-Sig` for `runId`: HMAC-SHA256 under the server-only run-id key. */
  signRunId(runId: string): string {
    return createHmac("sha256", this.runIdKey).update(runId, "utf8").digest("hex");
  }

  /**
   * The run a request acts as: `runId` only when `sig` is its signature, else `undefined`
   * (treated like no run id, which fails closed). One run cannot act as another, because it
   * only ever receives its own signature.
   */
  verifiedRunId(runId: string | undefined, sig: string | undefined): string | undefined {
    if (!runId || !sig) return undefined;
    const expected = Buffer.from(this.signRunId(runId), "utf8");
    const provided = Buffer.from(sig, "utf8");
    return provided.length === expected.length && timingSafeEqual(provided, expected)
      ? runId
      : undefined;
  }

  /**
   * The `X-Zibby-Stage` value for a workflow stage: the phase id, signed together with the run
   * id, so a run cannot name a phase of another run. Bound to the run, not to the process: a
   * process an earlier phase left behind can still send its old phase.
   */
  signStage(runId: string, phaseId: string): string {
    return `${encodeURIComponent(phaseId)}.${this.signRunId(`stage\n${runId}\n${phaseId}`)}`;
  }

  /** The phase of a verified run, from its `X-Zibby-Stage` header; else `undefined`. */
  verifiedStage(runId: string | undefined, header: string | undefined): string | undefined {
    if (!runId || !header) return undefined;
    const dot = header.lastIndexOf(".");
    let phaseId: string;
    try {
      phaseId = decodeURIComponent(header.slice(0, dot));
    } catch {
      return undefined;
    }
    const expected = Buffer.from(this.signStage(runId, phaseId), "utf8");
    const provided = Buffer.from(header, "utf8");
    return phaseId && provided.length === expected.length && timingSafeEqual(provided, expected)
      ? phaseId
      : undefined;
  }

  /** The (boot-stable, persisted) bearer token for an agent/workflow run's `--mcp-config`
   * header — the ONLY token that can ever resolve via `rootsForRun`. */
  get runBearerToken(): string {
    return this.runToken;
  }

  /** This boot's bearer token for the operator-as-principal (chat) path —
   * always resolves via `rootsForChat`, `X-Zibby-Run-Id` or not. */
  get chatBearerToken(): string {
    return this.chatToken;
  }

  /** Per-turn chat tokens (one token per chat turn, shared with the chat MCP
   * server); each resolves as the **chat** caller, never run. */
  private readonly chatTurnTokens = new Set<string>();

  acceptChatTurnToken(token: string): void {
    this.chatTurnTokens.add(token);
  }

  revokeChatTurnToken(token: string): void {
    this.chatTurnTokens.delete(token);
  }

  /** The boot chat token OR a registered per-turn token (constant-time, length-checked). */
  isChatToken(token: string): boolean {
    const provided = Buffer.from(token, "utf8");
    let ok = false;
    for (const c of [this.chatToken, ...this.chatTurnTokens]) {
      const expected = Buffer.from(c, "utf8");
      if (provided.length === expected.length && timingSafeEqual(provided, expected)) ok = true;
    }
    return ok;
  }
}
