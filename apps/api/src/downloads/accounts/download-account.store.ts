import { promises as fs } from "node:fs";
import * as path from "node:path";
import { Inject, Injectable } from "@nestjs/common";
import { DownloadProviderIdSchema } from "@zibby/contracts";
import { z } from "zod";
import { ensureDir, resolveSafeFile, safeJson, writeFileAtomic } from "../../shared/file-storage";

/** Listed in `storedSecretDirs()`, so agents are denied it. */
export const DOWNLOAD_CREDENTIALS_DIR = Symbol("DOWNLOAD_CREDENTIALS_DIR");

const StoredAccountSchema = z.object({
  /** What the provider needs to log in again. Never the password itself. */
  secret: z.record(z.string(), z.string()),
  resume: z.enum(["unverified", "verified", "rejected"]),
});
export type StoredAccount = z.infer<typeof StoredAccountSchema>;

const PROVIDER_ID = /^[a-z][a-z0-9-]{0,39}$/;

/**
 * One owner-only `<providerId>.json` per account, like the integrations' `CredentialsStore`:
 * write-only over HTTP, and this class never logs.
 */
@Injectable()
export class DownloadAccountStore {
  private readonly dir: string;

  constructor(@Inject(DOWNLOAD_CREDENTIALS_DIR) dir: string) {
    this.dir = path.resolve(dir);
  }

  private file(providerId: string): string {
    const file = resolveSafeFile(this.dir, providerId, ".json", PROVIDER_ID);
    if (!file || !DownloadProviderIdSchema.safeParse(providerId).success)
      throw new Error("Invalid download provider id");
    return file;
  }

  async read(providerId: string): Promise<StoredAccount | null> {
    const raw = await fs.readFile(this.file(providerId), "utf8").catch(() => null);
    const parsed = raw === null ? null : StoredAccountSchema.safeParse(safeJson(raw));
    return parsed?.success ? parsed.data : null;
  }

  async write(providerId: string, account: StoredAccount): Promise<void> {
    await ensureDir(this.dir, 0o700);
    await writeFileAtomic(this.file(providerId), JSON.stringify(account), 0o600);
  }

  async remove(providerId: string): Promise<void> {
    await fs.rm(this.file(providerId), { force: true });
  }
}
