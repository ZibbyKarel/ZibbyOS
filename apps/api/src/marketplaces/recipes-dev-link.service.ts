import { readFileSync } from "node:fs";
import * as path from "node:path";
import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from "@nestjs/common";
import { onRecipesSync } from "../recipes-sync/recipes-sync";
import { isPrimaryInstance } from "../shared/instance-role";
import { MarketplacesService, RECIPES_ROOT } from "./marketplaces.service";

/**
 * Keeps Claude Code's marketplace linked to the recipes checkout: once after boot and
 * again after a sync that changed the plugin version. Never blocks or fails boot.
 */
@Injectable()
export class RecipesDevLinkService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(RecipesDevLinkService.name);
  private unsubscribe?: () => void;
  private version?: string;

  constructor(
    private readonly marketplaces: MarketplacesService,
    @Inject(RECIPES_ROOT) private readonly root: string,
  ) {}

  onApplicationBootstrap(): void {
    // An isolated root (tests, a scratch data dir) or a secondary never touches ~/.claude.
    if (process.env.ZIBBY_DATA_DIR || process.env.VITEST || !isPrimaryInstance()) return;
    this.unsubscribe = onRecipesSync(() => {
      if (this.pluginVersion() !== this.version) void this.ensure();
    });
    void this.ensure();
  }

  onModuleDestroy(): void {
    this.unsubscribe?.();
  }

  async ensure(): Promise<void> {
    this.version = this.pluginVersion();
    const error = await this.marketplaces.ensureRecipesLink();
    if (error) this.log.warn(`Claude Code dev-link of the recipes failed: ${error}`);
  }

  private pluginVersion(): string | undefined {
    try {
      const file = path.join(this.root, ".claude-plugin", "plugin.json");
      return (JSON.parse(readFileSync(file, "utf8")) as { version?: string }).version;
    } catch {
      return undefined;
    }
  }
}
