import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
const XATTR = "/usr/bin/xattr";
export const QUARANTINE_ATTRIBUTE = "com.apple.quarantine";

/** The attribute value Gatekeeper reads: `flags;hex seconds;agent;`. */
export function quarantineValue(now: number = Date.now()): string {
  return `0081;${Math.floor(now / 1000).toString(16)};ZibbyOS;`;
}

/** Marks a file as downloaded from the internet. */
export type Quarantine = (file: string) => Promise<void>;

/**
 * Gatekeeper then asks before an app, script or installer that came from a hoster runs, as for
 * a browser download. macOS only; elsewhere it does nothing.
 */
export const quarantineFile: Quarantine = async (file) => {
  if (process.platform !== "darwin") return;
  await run(XATTR, ["-w", QUARANTINE_ATTRIBUTE, quarantineValue(), file]);
};

/** The same for a folder and everything in it. */
export const quarantineTree: Quarantine = async (dir) => {
  if (process.platform !== "darwin") return;
  await run(XATTR, ["-r", "-w", QUARANTINE_ATTRIBUTE, quarantineValue(), dir]);
};
