import { randomBytes, timingSafeEqual } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { type ChatTurnProfile, DEFAULT_TURN_PROFILE } from "./chat-turn-profile";

/**
 * Per-boot shared secret for the in-process chat MCP endpoint (`POST /api/chat/mcp`).
 * Minted ONCE at construction — `randomBytes(32).toString("hex")` — kept in memory
 * only: no env var, no persistence, no rotation. It dies with the process; a restart
 * mints a fresh one, which is fine because the same process that serves the route
 * also spawns the `claude` CLI that consumes it (see `ChatSessionService`).
 *
 * SINGLE source of truth: inject this into both {@link "./chat-mcp-auth.guard".ChatMcpAuthGuard}
 * (verifies the bearer header) and `ChatSessionService` (propagates the token to the
 * spawned CLI's `--mcp-config` headers, off argv) — never mint the token twice.
 */
@Injectable()
export class ChatMcpAuthService {
  private readonly token = randomBytes(32).toString("hex");

  /**
   * Per-turn tokens, each bound to the conversation its turn runs in: minted for a spawned
   * turn, re-accepted after an API restart. The guard refuses a token for any other
   * conversation, so one turn can never drive another conversation's tools or gate.
   */
  private readonly turnTokens = new Map<
    string,
    { conversationId: string; profile: ChatTurnProfile }
  >();

  /** This boot's bearer token. Never handed to a spawned turn; every turn gets a bound token. */
  get bearerToken(): string {
    return this.token;
  }

  /**
   * Mint and register a per-turn token for `conversationId` (persisted on the turn record).
   * `profile` defaults to `remote` (fail closed); only the operator's own composer turn passes
   * `interactive`, which lets the token's tools act as the operator ({@link isInteractive}).
   */
  mintTurnToken(conversationId: string, profile: ChatTurnProfile = DEFAULT_TURN_PROFILE): string {
    const token = randomBytes(32).toString("hex");
    this.turnTokens.set(token, { conversationId, profile });
    return token;
  }

  /** Re-register a token read back from a turn record after a restart, with its turn's profile. */
  acceptTurnToken(
    token: string,
    conversationId: string,
    profile: ChatTurnProfile = DEFAULT_TURN_PROFILE,
  ): void {
    this.turnTokens.set(token, { conversationId, profile });
  }

  revokeTurnToken(token: string): void {
    this.turnTokens.delete(token);
  }

  /**
   * The conversation a valid token may act on: its turn's id, `null` for the in-process
   * boot token (no binding), `undefined` for an invalid token. Constant-time, length-checked.
   */
  conversationFor(token: string): string | null | undefined {
    const turn = this.turnFor(token);
    if (turn) return turn.conversationId;
    return this.same(token, this.token) ? null : undefined;
  }

  /**
   * Whether `token` belongs to an operator's interactive chat turn: its tools act as the operator
   * (e.g. `propose_downloads` adds to the queue directly). The boot token, a remote turn's token,
   * a revoked or unknown token are all `false`. Constant-time, length-checked.
   */
  isInteractive(token: string): boolean {
    return this.turnFor(token)?.profile === "interactive";
  }

  private turnFor(token: string): { conversationId: string; profile: ChatTurnProfile } | undefined {
    let found: { conversationId: string; profile: ChatTurnProfile } | undefined;
    for (const [t, turn] of this.turnTokens) if (this.same(token, t)) found = turn;
    return found;
  }

  private same(token: string, candidate: string): boolean {
    const provided = Buffer.from(token, "utf8");
    const expected = Buffer.from(candidate, "utf8");
    return provided.length === expected.length && timingSafeEqual(provided, expected);
  }

  /** The boot token OR a registered turn token (constant-time, length-checked). */
  isValidToken(token: string): boolean {
    return this.conversationFor(token) !== undefined;
  }
}
