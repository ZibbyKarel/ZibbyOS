import { randomBytes, timingSafeEqual } from "node:crypto";
import { Injectable } from "@nestjs/common";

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
  private readonly turnTokens = new Map<string, string>();

  /** This boot's bearer token. Never handed to a spawned turn; every turn gets a bound token. */
  get bearerToken(): string {
    return this.token;
  }

  /** Mint and register a per-turn token for `conversationId` (persisted on the turn record). */
  mintTurnToken(conversationId: string): string {
    const token = randomBytes(32).toString("hex");
    this.turnTokens.set(token, conversationId);
    return token;
  }

  /** Re-register a token read back from a turn record after a restart. */
  acceptTurnToken(token: string, conversationId: string): void {
    this.turnTokens.set(token, conversationId);
  }

  revokeTurnToken(token: string): void {
    this.turnTokens.delete(token);
  }

  /**
   * The conversation a valid token may act on: its turn's id, `null` for the in-process
   * boot token (no binding), `undefined` for an invalid token. Constant-time, length-checked.
   */
  conversationFor(token: string): string | null | undefined {
    const provided = Buffer.from(token, "utf8");
    const same = (c: string): boolean => {
      const expected = Buffer.from(c, "utf8");
      return provided.length === expected.length && timingSafeEqual(provided, expected);
    };
    let bound: string | null | undefined = same(this.token) ? null : undefined;
    for (const [t, conversationId] of this.turnTokens) if (same(t)) bound = conversationId;
    return bound;
  }

  /** The boot token OR a registered turn token (constant-time, length-checked). */
  isValidToken(token: string): boolean {
    return this.conversationFor(token) !== undefined;
  }
}
