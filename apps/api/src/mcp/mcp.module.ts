import { ApprovalsModule } from "../approvals/approvals.module";
import { Module } from "@nestjs/common";
import { KbAuthModule } from "../kb/kb-auth.module";
import { dataDir, recipesDir } from "../shared/data-dir";
import { MCP_CREDENTIALS_DIR, McpCredentialsStore } from "./mcp-credentials.store";
import { McpExclusiveLocksService } from "./mcp-exclusive-locks.service";
import { MCP_STATE_DIR, McpProbeService } from "./mcp-probe.service";
import { McpController } from "./mcp.controller";
import { MCP_DIR, McpServersStorageService } from "./mcp.storage.service";

/** Default MCP servers dir, anchored to `apps/api/data/mcp-servers` (committed config). */
export function resolveMcpDir(): string {
  return process.env.MCP_DIR ?? recipesDir("mcp-servers");
}

/** Default MCP credentials dir (gitignored), anchored to `apps/api/data/mcp-credentials`. */
export function resolveMcpCredentialsDir(): string {
  return process.env.MCP_CREDENTIALS_DIR ?? dataDir("mcp-credentials");
}

/** Last probe results (gitignored runtime state, like the integrations sync sidecar). */
export function resolveMcpStateDir(): string {
  return process.env.MCP_STATE_DIR ?? dataDir("mcp-state");
}

/**
 * Connected MCP servers plus their separate, gitignored credentials store. The
 * storage service + credentials store are exported so the {@link ClaudeRunCommandService}
 * can read the enabled set when building a run's `--mcp-config`.
 *
 * Imports `KbAuthModule` (not the full `KbModule`) for `KbMcpAuthService`
 * (fix round 1, F3) — the ONLY cross-module dependency `McpServersStorageService`
 * has, needed to write the current boot's `zibby-kb` RUN token into
 * `McpCredentialsStore` on seeding. `KbAuthModule` is a deliberate leaf (no
 * imports of its own) precisely so this import can't close a cycle: the full
 * `KbModule` transitively imports `ProjectsModule` → `MemoryModule` →
 * `McpModule`, which would ring straight back here. See `KbAuthModule`'s doc.
 */
@Module({
  // ApprovalsModule: the operator-token guard on every write (it imports nothing, no cycle).
  imports: [KbAuthModule, ApprovalsModule],
  controllers: [McpController],
  providers: [
    { provide: MCP_DIR, useFactory: resolveMcpDir },
    { provide: MCP_CREDENTIALS_DIR, useFactory: resolveMcpCredentialsDir },
    McpServersStorageService,
    McpCredentialsStore,
    McpExclusiveLocksService,
    { provide: MCP_STATE_DIR, useFactory: resolveMcpStateDir },
    McpProbeService,
  ],
  exports: [McpServersStorageService, McpCredentialsStore, McpExclusiveLocksService],
})
export class McpModule {}
