import { Test } from "@nestjs/testing";
import { describe, expect, it } from "vitest";
import { KbMcpAuthService } from "../kb/kb-mcp-auth.service";
import { ClaudeRunCommandService } from "./claude-run-command.service";
import { ClaudeRunModule } from "./claude-run.module";

describe("ClaudeRunModule wiring", () => {
  it("gives the command builder the app's KbMcpAuthService, so run ids go out signed", async () => {
    const moduleRef = await Test.createTestingModule({ imports: [ClaudeRunModule] }).compile();
    const svc = moduleRef.get(ClaudeRunCommandService);
    expect((svc as unknown as { kbAuth?: unknown }).kbAuth).toBe(moduleRef.get(KbMcpAuthService));
    await moduleRef.close();
  });
});
