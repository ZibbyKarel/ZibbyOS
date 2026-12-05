import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExecutionContext } from "@nestjs/common";
import { UnauthorizedException } from "@nestjs/common";
import { describe, expect, it } from "vitest";
import type { KbAuthedRequest } from "./kb-mcp-auth.guard";
import { KbMcpAuthGuard } from "./kb-mcp-auth.guard";
import { KbMcpAuthService } from "./kb-mcp-auth.service";

const tokenFile = () =>
  join(mkdtempSync(join(tmpdir(), "kb-run-token-")), ".secrets", "kb-run-token");

function ctx(token: string): { context: ExecutionContext; req: KbAuthedRequest } {
  const req = {
    headers: { authorization: `Bearer ${token}` },
    socket: { remoteAddress: "127.0.0.1" },
  } as unknown as KbAuthedRequest;
  return { context: { switchToHttp: () => ({ getRequest: () => req }) } as never, req };
}

describe("KbMcpAuthService run token persistence", () => {
  it("two instances over the same file share runBearerToken (stable across boots)", () => {
    const file = tokenFile();
    const a = new KbMcpAuthService(file);
    const b = new KbMcpAuthService(file);
    expect(a.runBearerToken).toMatch(/^[0-9a-f]{64}$/);
    expect(b.runBearerToken).toBe(a.runBearerToken);
    expect(readFileSync(file, "utf8").trim()).toBe(a.runBearerToken);
  });

  it("writes the file with mode 0600", () => {
    const file = tokenFile();
    new KbMcpAuthService(file);
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("replaces a garbage or short file with a fresh valid token", () => {
    const file = tokenFile();
    new KbMcpAuthService(file);
    writeFileSync(file, "short-garbage");
    const svc = new KbMcpAuthService(file);
    expect(svc.runBearerToken).toMatch(/^[0-9a-f]{64}$/);
    expect(new KbMcpAuthService(file).runBearerToken).toBe(svc.runBearerToken);
  });

  it("keeps the chat token per boot", () => {
    const file = tokenFile();
    expect(new KbMcpAuthService(file).chatBearerToken).not.toBe(
      new KbMcpAuthService(file).chatBearerToken,
    );
  });

  it("the guard accepts the persisted token as run on a later boot and 401s a wrong-length one", () => {
    const file = tokenFile();
    const first = new KbMcpAuthService(file);
    const guard = new KbMcpAuthGuard(new KbMcpAuthService(file));
    const { context, req } = ctx(first.runBearerToken);
    expect(guard.canActivate(context)).toBe(true);
    expect(req.kbCaller).toBe("run");
    expect(() => guard.canActivate(ctx(first.runBearerToken.slice(0, 32)).context)).toThrow(
      UnauthorizedException,
    );
  });
});
