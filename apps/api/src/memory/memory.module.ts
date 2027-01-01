import { Module } from "@nestjs/common";
import {
  AUTOMATIONS_DIR,
  AutomationsStorageService,
} from "../automations/automations.storage.service";
import { CommandsModule } from "../commands/commands.module";
import { CompaniesModule } from "../companies/companies.module";
import { LOOPS_DIR, LoopsStorageService } from "../loops/loops.storage.service";
import { HooksModule } from "../hooks/hooks.module";
import { KbAuthModule } from "../kb/kb-auth.module";
import { KbMcpAuthGuard } from "../kb/kb-mcp-auth.guard";
import {
  INTEGRATIONS_DIR,
  INTEGRATION_STATE_DIR,
  IntegrationsStorageService,
} from "../integrations/integrations.storage.service";
import { McpModule } from "../mcp/mcp.module";
import { PROJECTS_DIR, ProjectsStorageService } from "../projects/projects.storage.service";
import { dataDir, recipesDir, resolveVaultDir } from "../shared/data-dir";
import { SkillsModule } from "../skills/skills.module";
import { ClaudeCliDistiller } from "./claude-cli-distiller";
import { EntityMcpController } from "./entity-mcp.controller";
import { GroundingService } from "./grounding.service";
import { KbRegistryService } from "./kb-registry.service";
import { MemoryController } from "./memory.controller";
import { MemoryImportService } from "./memory-import.service";
import { TodoModule } from "../todo/todo.module";
import { VaultLayoutMigrationService } from "./vault-layout-migration.service";
import { VaultSeedService } from "./vault-seed.service";
import { VaultIngestService } from "./vault-ingest.service";
import { VaultLintService } from "./vault-lint.service";
import { VaultPruneService } from "./vault-prune.service";
import { VAULT_DIR, VaultService } from "./vault.service";

/**
 * Default vault dir: see {@link resolveVaultDir} in `shared/data-dir` (`$TEST_VAULT_DIR` in tests,
 * else `~/Documents/AI/Vault` on the live root, else `<ZIBBY_DATA_DIR>/vault`). A genuinely
 * fresh/empty vault is seeded on boot by `VaultSeedService` (F4c), so first-run
 * grounding is never empty.
 */
export { resolveVaultDir };

/**
 * Phase 106: `EntityMcpController` (`list_entities` + `recall_memory`) needs
 * read access to nine catalogs. Five have leaf modules with no imports of their
 * own (`SkillsModule`/`McpModule`/`CommandsModule`/`HooksModule`/`CompaniesModule`)
 * — imported directly below, zero cycle risk. The other four
 * (projects/integrations/loops/automations) all transitively import
 * `MemoryModule` already (`ProjectsModule` directly; `LoopsModule`
 * via `ProjectsModule`; `IntegrationsModule` via `ProjectsModule` (forwardRef);
 * `AutomationsModule` via `MemoryDistillerModule`, which imports `MemoryModule`
 * directly) — importing THOSE modules here would close a Nest DI cycle. Instead
 * their storage services are re-provided directly (same precedent as
 * `ProjectsModule` re-providing its own `VAULT_DIR` rather than importing
 * `MemoryModule` for it): a second, independent instance, reading the same
 * on-disk directory. `EntityFileStore`/`MarkdownEntityStore` keep no in-memory
 * cache across instances, so two instances never diverge.
 */
@Module({
  imports: [
    SkillsModule,
    McpModule,
    CommandsModule,
    HooksModule,
    CompaniesModule,
    TodoModule,
    // The leaf auth module for EntityMcpController's run bearer — never re-provide the service.
    KbAuthModule,
  ],
  controllers: [MemoryController, EntityMcpController],
  providers: [
    KbMcpAuthGuard,
    { provide: VAULT_DIR, useFactory: resolveVaultDir },
    VaultService,
    VaultLintService,
    VaultIngestService,
    VaultPruneService,
    KbRegistryService,
    // Stateless; re-provided here (MemoryDistillerModule imports this module) for lint compaction.
    ClaudeCliDistiller,
    MemoryImportService,
    GroundingService,
    // Fresh-install seeding (F4c) — MemoryModule only, see VaultSeedService's doc.
    VaultSeedService,
    VaultLayoutMigrationService,
    { provide: PROJECTS_DIR, useFactory: () => process.env.PROJECTS_DIR ?? dataDir("projects") },
    ProjectsStorageService,
    {
      provide: INTEGRATIONS_DIR,
      useFactory: () => process.env.INTEGRATIONS_DIR ?? dataDir("integrations"),
    },
    {
      provide: INTEGRATION_STATE_DIR,
      useFactory: () => process.env.INTEGRATION_STATE_DIR ?? dataDir("integration-state"),
    },
    IntegrationsStorageService,
    { provide: LOOPS_DIR, useFactory: () => process.env.LOOPS_DIR ?? dataDir("loops") },
    LoopsStorageService,
    {
      provide: AUTOMATIONS_DIR,
      useFactory: () => process.env.AUTOMATIONS_DIR ?? recipesDir("automations"),
    },
    AutomationsStorageService,
  ],
  exports: [
    VaultService,
    VaultLintService,
    VaultIngestService,
    VaultPruneService,
    KbRegistryService,
    MemoryImportService,
    GroundingService,
  ],
})
export class MemoryModule {}
