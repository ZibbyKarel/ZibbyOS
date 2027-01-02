import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const checkBundle = createRequire(import.meta.url)("./check-bundle.cjs").default;

test("a bundle without its node_modules fails the build", async () => {
  const appOutDir = mkdtempSync(path.join(os.tmpdir(), "bundle-"));
  const context = {
    appOutDir,
    electronPlatformName: "darwin",
    packager: { appInfo: { productFilename: "ZibbyOS" } },
  };
  try {
    await assert.rejects(checkBundle(context), /api\/node_modules\/@nestjs\/core/);
    const resources = path.join(appOutDir, "ZibbyOS.app/Contents/Resources");
    for (const pkg of [
      "api/node_modules/@nestjs/core",
      "web/apps/web/node_modules/next",
      "web/node_modules/styled-jsx",
    ]) {
      mkdirSync(path.join(resources, pkg), { recursive: true });
      writeFileSync(path.join(resources, pkg, "package.json"), "{}");
    }
    await checkBundle(context);
  } finally {
    rmSync(appOutDir, { recursive: true, force: true });
  }
});
