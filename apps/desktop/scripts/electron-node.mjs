#!/usr/bin/env node
// The Node inside the installed Electron binary, and (as a CLI) the check that its major
// matches .nvmrc, so tests and CI cannot drift from what the packaged app runs.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { electronNodeProblems } from "./release-lib.mjs";

/** In a plain Node process `require("electron")` is the path of the binary. Electron 42+ has no
 *  postinstall: this first `require` is what downloads it. */
function installedElectron() {
  return createRequire(import.meta.url)("electron");
}

export function electronNodeVersion(electronBinary) {
  let bin = electronBinary;
  try {
    bin ??= installedElectron();
    return execFileSync(bin, ["-p", "process.versions.node"], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch {
    throw new Error(
      `Electron binary not runnable at ${bin ?? "(not installed)"} — run pnpm --filter @zibby/desktop exec install-electron`,
    );
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
  const nvmrc = readFileSync(path.join(root, ".nvmrc"), "utf8");
  try {
    const version = electronNodeVersion();
    const problems = electronNodeProblems({ nvmrc, electronNodeVersion: version });
    if (problems.length) throw new Error(problems.join("; "));
    console.log(`electron node ${version} matches .nvmrc ${nvmrc.trim()}`);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
