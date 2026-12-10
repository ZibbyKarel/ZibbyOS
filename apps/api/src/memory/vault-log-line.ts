import type { VaultService } from "./vault.service";

/**
 * Append one maintenance line to `vault-log` (created if missing). Fail-open: a log hiccup
 * never fails the job. A write through VaultService also drops its scan cache, which is how
 * callers that delete files behind its back make the deletion visible.
 */
export async function appendVaultLogLine(vault: VaultService, line: string): Promise<void> {
  try {
    await vault.appendToNote("vault-log", line);
  } catch {
    await vault
      .createNote({
        id: "vault-log",
        tier: "knowledge",
        title: "Vault change log",
        tags: ["log"],
        body: `${line}\n`,
      })
      .catch(() => undefined);
  }
}
