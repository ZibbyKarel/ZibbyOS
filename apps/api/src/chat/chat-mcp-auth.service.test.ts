import { describe, expect, it } from "vitest";
import { ChatMcpAuthService } from "./chat-mcp-auth.service";

describe("ChatMcpAuthService turn profiles", () => {
  it("only a token minted or re-accepted for an interactive turn is interactive", () => {
    const auth = new ChatMcpAuthService();
    const interactive = auth.mintTurnToken("c1", "interactive");
    const remote = auth.mintTurnToken("c1", "remote");
    const unspecified = auth.mintTurnToken("c1");
    expect(auth.isInteractive(interactive)).toBe(true);
    expect(auth.isInteractive(remote)).toBe(false);
    // Fail closed: a caller that does not say otherwise gets the remote profile.
    expect(auth.isInteractive(unspecified)).toBe(false);
    expect(auth.isInteractive(auth.bearerToken)).toBe(false);
    expect(auth.isInteractive("not-a-token")).toBe(false);
    expect(auth.isInteractive("")).toBe(false);
    expect(auth.conversationFor(interactive)).toBe("c1");
  });

  it("keeps the profile across a re-accept and forgets it on revoke", () => {
    const auth = new ChatMcpAuthService();
    auth.acceptTurnToken("a".repeat(64), "c1", "interactive");
    auth.acceptTurnToken("b".repeat(64), "c1");
    expect(auth.isInteractive("a".repeat(64))).toBe(true);
    expect(auth.isInteractive("b".repeat(64))).toBe(false);
    auth.revokeTurnToken("a".repeat(64));
    expect(auth.isInteractive("a".repeat(64))).toBe(false);
    expect(auth.isValidToken("a".repeat(64))).toBe(false);
  });
});
