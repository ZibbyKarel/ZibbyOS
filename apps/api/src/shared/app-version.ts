import { promises as fs } from "node:fs";
import * as path from "node:path";
import { installRoot } from "./data-dir";

let cached: Promise<string | undefined> | undefined;

/** The running ZibbyOS.app version: `ZIBBY_APP_VERSION` (set by the desktop app
 * when it spawns the API), else `apps/desktop/package.json` in the install. */
export function readAppVersion(): Promise<string | undefined> {
  const fromEnv = process.env.ZIBBY_APP_VERSION?.trim();
  if (fromEnv) return Promise.resolve(fromEnv);
  cached ??= fs
    .readFile(path.join(installRoot(), "apps", "desktop", "package.json"), "utf8")
    .then((raw) => {
      const version: unknown = (JSON.parse(raw) as { version?: unknown }).version;
      return typeof version === "string" && version ? version : undefined;
    })
    .catch(() => undefined);
  return cached;
}
