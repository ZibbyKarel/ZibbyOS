import * as os from "node:os";
import { McpServerSchema } from "@zibby/contracts";
import { describe, expect, it } from "vitest";
import { mcpLaunchConfig } from "./mcp-launch-config";

describe("mcpLaunchConfig", () => {
  it("expands $HOME in a stdio server's command and args", () => {
    const server = McpServerSchema.parse({
      id: "browser",
      type: "stdio",
      command: "$HOME/bin/playwright-mcp",
      args: ["--user-data-dir", "${HOME}/profiles", "$HOMEDIR"],
    });
    expect(mcpLaunchConfig(server, null)).toMatchObject({
      command: `${os.homedir()}/bin/playwright-mcp`,
      args: ["--user-data-dir", `${os.homedir()}/profiles`, "$HOMEDIR"],
    });
  });
});
