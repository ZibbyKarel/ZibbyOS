import { promises as fs } from "node:fs";
import * as path from "node:path";
import { emptyStore } from "../shared/data-root.fixture";

export const FAKE_BLUECODE_KEY = "sk-test-0000000000000000000000";

/**
 * Test helper: the emptied ai-providers store, optionally holding a configured `bluecode.json`.
 * Returns the dir; `restore()` removes it.
 */
export async function withBlueCodeDir(configured: boolean) {
  const dir = emptyStore("AI_PROVIDERS_DIR");
  if (configured) {
    await fs.writeFile(
      path.join(dir, "bluecode.json"),
      JSON.stringify({
        baseUrl: "https://bluecode.example.test/projects/p1/v1",
        apiKey: FAKE_BLUECODE_KEY,
        models: {
          "llmfactory:local:GLM-5.3": {
            name: "GLM",
            variants: { low: {}, medium: { disabled: true }, high: {} },
          },
        },
      }),
    );
    // The store writes this at save time; the fixture writes it directly.
    await fs.writeFile(path.join(dir, "bluecode-probe.json"), '{"provider":{"bluecode":{}}}', {
      mode: 0o600,
    });
  }
  return {
    dir,
    restore: async () => {
      await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    },
  };
}
