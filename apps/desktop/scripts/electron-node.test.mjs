import assert from "node:assert/strict";
import { test } from "node:test";
import { electronNodeVersion } from "./electron-node.mjs";

// Plain Node ignores ELECTRON_RUN_AS_NODE, so it stands in for the Electron binary.
test("reads node version from a run-as-node binary", () => {
  const version = electronNodeVersion(process.execPath);
  assert.match(version, /^\d+\.\d+\.\d+$/);
  assert.equal(version, process.versions.node);
});

test("missing binary throws an actionable error", () => {
  assert.throws(
    () => electronNodeVersion("/nonexistent/electron"),
    /Electron binary not runnable at \/nonexistent\/electron/,
  );
});
