import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { appLayout } from "./smoke-packaged.mjs";

test("the macOS layout is the bundle's binary and Resources", () => {
  assert.deepEqual(appLayout("darwin", "/x/ZibbyOS.app"), {
    bin: "/x/ZibbyOS.app/Contents/MacOS/ZibbyOS",
    resources: "/x/ZibbyOS.app/Contents/Resources",
  });
});

test("the Linux binary is the executable that is not a Chromium helper or library", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "layout-"));
  try {
    mkdirSync(path.join(dir, "resources"));
    for (const name of ["chrome-sandbox", "chrome_crashpad_handler", "libffmpeg.so", "@zibby"]) {
      writeFileSync(path.join(dir, name), "", { mode: 0o755 });
    }
    writeFileSync(path.join(dir, "LICENSE"), "", { mode: 0o644 });
    assert.equal(appLayout("linux", dir).bin, path.join(dir, "@zibby"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
