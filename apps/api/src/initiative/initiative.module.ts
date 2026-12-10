import { Module } from "@nestjs/common";
import { MemoryModule } from "../memory/memory.module";
import { ProjectsModule } from "../projects/projects.module";
import { dataDir } from "../shared/data-dir";
import { InitiativeController } from "./initiative.controller";
import { InitiativeService } from "./initiative.service";
import { INITIATIVE_DIR, InitiativeStore } from "./initiative.store";
import { OSV_HTTP, fetchOsvHttp } from "./osv.source";
import { ProjectDependencies } from "./project-dependencies";

/** Default dir of the curiosity ledger + seen index, anchored to the data root. */
export function resolveInitiativeDir(): string {
  return process.env.INITIATIVE_DIR ?? dataDir("initiative");
}

/**
 * Initiative engine I1 (read-only watchlist). Reads the vault (MemoryModule), the registered
 * projects (ProjectsModule) and the Autopilot level (global); nothing imports this module back.
 */
@Module({
  imports: [MemoryModule, ProjectsModule],
  controllers: [InitiativeController],
  providers: [
    { provide: INITIATIVE_DIR, useFactory: resolveInitiativeDir },
    { provide: OSV_HTTP, useFactory: () => fetchOsvHttp() },
    InitiativeStore,
    ProjectDependencies,
    InitiativeService,
  ],
})
export class InitiativeModule {}
