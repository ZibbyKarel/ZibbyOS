import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readInstanceToken } from "./instanceToken";

/** A partial env: the type would otherwise demand NODE_ENV. */
const env = (vars: Record<string, string>) => vars as NodeJS.ProcessEnv;

describe("readInstanceToken", () => {
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(path.join(tmpdir(), "instance-token-"));
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  function writeDefault(value: string): void {
    mkdirSync(path.join(home, ".config", "zibby"), { recursive: true });
    writeFileSync(path.join(home, ".config", "zibby", "instance-token"), value);
  }

  it("prefers the trimmed env value over the file", () => {
    writeDefault("from-file");
    expect(readInstanceToken(env({ ZIBBY_INSTANCE_TOKEN: "  from-env \n" }), home)).toBe(
      "from-env",
    );
  });

  it("falls through a blank env value to the default file, trimmed", () => {
    writeDefault("abc123\n");
    expect(readInstanceToken(env({ ZIBBY_INSTANCE_TOKEN: "  " }), home)).toBe("abc123");
  });

  it("reads ZIBBY_INSTANCE_TOKEN_FILE when set", () => {
    const file = path.join(home, "custom-token");
    writeFileSync(file, " custom \n");
    expect(readInstanceToken(env({ ZIBBY_INSTANCE_TOKEN_FILE: file }), home)).toBe("custom");
  });

  it("returns null for a missing or empty file, and never creates one", () => {
    expect(readInstanceToken(env({}), home)).toBeNull();
    writeDefault("\n");
    expect(readInstanceToken(env({}), home)).toBeNull();
  });
});
