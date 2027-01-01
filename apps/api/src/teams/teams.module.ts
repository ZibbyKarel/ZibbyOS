import { Module } from "@nestjs/common";
import { KbAnswerService } from "../kb/kb-answer.service";
import { KbReaderService } from "../kb/kb-reader.service";
import { MemoryModule } from "../memory/memory.module";
import { recipesDir } from "../shared/data-dir";
import { TeamKbSyncService } from "./team-kb-sync.service";
import { TeamsController } from "./teams.controller";
import { TEAMS_DIR, TeamsStorageService } from "./teams.storage.service";

/** The teams registry: `<recipes>/zibbyos/teams`. */
export function resolveTeamsDir(): string {
  return recipesDir("teams");
}

@Module({
  imports: [MemoryModule], // KbRegistryService: team KBs live in the mozek registry
  controllers: [TeamsController],
  providers: [
    { provide: TEAMS_DIR, useFactory: resolveTeamsDir },
    TeamsStorageService,
    KbReaderService,
    KbAnswerService,
    TeamKbSyncService,
  ],
  exports: [TeamsStorageService],
})
export class TeamsModule {}
