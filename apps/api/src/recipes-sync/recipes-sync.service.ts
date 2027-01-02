import { Injectable, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import type { RecipesStatus, RecipesSyncResult, WatcherId } from "@zibby/contracts";
import { resolveRecipesRoot } from "../shared/data-dir";
import { LoggerService, type ScopedLogger } from "../shared/logging/logger.service";
import { TickingWatcherBase } from "../shared/ticking-watcher-base";
import { recipesStatus } from "./recipes-status";
import { recipesSyncStateFile, syncRecipes } from "./recipes-sync";

const TICK_MS = 5 * 60_000;

/** The button, the status read and the periodic sync (boot sync: `main.ts`). */
@Injectable()
export class RecipesSyncService
  extends TickingWatcherBase
  implements OnModuleInit, OnModuleDestroy
{
  protected readonly watcherId: WatcherId = "recipes-sync";
  protected readonly log: ScopedLogger;

  constructor(logger: LoggerService) {
    super();
    this.log = logger.child(RecipesSyncService.name);
  }

  onModuleInit(): void {
    this.arm();
  }

  onModuleDestroy(): void {
    this.stopTimer();
  }

  /** Off in isolated roots (tests), where the sync itself refuses to run. */
  protected tickMs(): number {
    return process.env.ZIBBY_DATA_DIR || process.env.VITEST ? 0 : TICK_MS;
  }

  protected async runTick(): Promise<void> {
    await this.sync();
  }

  sync(): Promise<RecipesSyncResult> {
    return syncRecipes(resolveRecipesRoot(), {
      log: (msg) => this.log.info(msg),
      warn: (msg) => this.log.warn(msg),
    });
  }

  status(): Promise<RecipesStatus> {
    return recipesStatus(resolveRecipesRoot(), recipesSyncStateFile());
  }
}
