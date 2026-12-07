import { Injectable, Logger, type OnModuleInit } from "@nestjs/common";
import { homedir } from "node:os";
import { join } from "node:path";
import { readOrCreateTokenFile } from "../shared/token-file";

/** Env var carrying the instance token value. */
export const INSTANCE_TOKEN_ENV = "ZIBBY_INSTANCE_TOKEN";
/** Env var overriding the instance token file path (absolute; dotenv does not expand `~`). */
export const INSTANCE_TOKEN_FILE_ENV = "ZIBBY_INSTANCE_TOKEN_FILE";

/**
 * This machine's instance token: every `/api` route but health and the MCP callbacks
 * needs it (todo-39). Env wins; otherwise a 0600 file per OS user, created at boot, so
 * the packaged app and the dev API share one token (cookies ignore ports). Not in
 * `machine/config.json`, which `GET /api/machine/config` serves. See
 * docs/api/instance-auth.md.
 */
@Injectable()
export class InstanceTokenService implements OnModuleInit {
  private readonly logger = new Logger(InstanceTokenService.name);
  private cached: string | null = null;

  onModuleInit(): void {
    const token = this.token();
    if (process.env.VITEST) return;
    if (!token) {
      this.logger.warn(
        `No instance token could be resolved (${this.filePath()}) — every /api call will 401.`,
      );
    } else if (process.env[INSTANCE_TOKEN_ENV]?.trim()) {
      this.logger.log(`Instance token from ${INSTANCE_TOKEN_ENV} env.`);
    } else {
      this.logger.log(`Instance token at ${this.filePath()}.`);
    }
  }

  /** The token, or null (fail closed). Only a non-null token is cached; null retries next call. */
  token(): string | null {
    if (this.cached) return this.cached;
    this.cached = process.env[INSTANCE_TOKEN_ENV]?.trim() || readOrCreateTokenFile(this.filePath());
    return this.cached;
  }

  private filePath(): string {
    return (
      process.env[INSTANCE_TOKEN_FILE_ENV] ?? join(homedir(), ".config", "zibby", "instance-token")
    );
  }
}
