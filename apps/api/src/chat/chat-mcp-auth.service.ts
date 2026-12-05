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

  /** Per-turn tokens: minted for a spawned turn, re-accepted after an API restart. */
  private readonly turnTokens = new Set<string>();

  /** This boot's bearer token for `POST /api/chat/mcp`. */
  get bearerToken(): string {
    return this.token;
  }

  /** Mint and register a per-turn token (survives only in memory; persisted on the turn record). */
  mintTurnToken(): string {
    const token = randomBytes(32).toString("hex");
    this.turnTokens.add(token);
    return token;
  }

  /** Re-register a token read back from a turn record after a restart. */
  acceptTurnToken(token: string): void {
    this.turnTokens.add(token);
  }

  revokeTurnToken(token: string): void {
    this.turnTokens.delete(token);
  }

  /** The boot token OR a registered turn token (constant-time, length-checked). */
  isValidToken(token: string): boolean {
    const provided = Buffer.from(token, "utf8");
    const candidates = [this.token, ...this.turnTokens];
    let ok = false;
    for (const c of candidates) {
      const expected = Buffer.from(c, "utf8");
      if (provided.length === expected.length && timingSafeEqual(provided, expected)) ok = true;
    }
    return ok;
  }
}
