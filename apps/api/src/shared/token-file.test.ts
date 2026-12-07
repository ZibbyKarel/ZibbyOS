import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readOrCreateTokenFile, tokensMatch } from "./token-file";

describe("readOrCreateTokenFile", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "token-file-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("creates a 0600 file with a 64-hex token and returns the same value next time", () => {
    const file = join(dir, "zibby", "some-token");
    const first = readOrCreateTokenFile(file);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readOrCreateTokenFile(file)).toBe(first);
  });

  it("narrows an existing 0644 file to 0600 and keeps its token", () => {
    const file = join(dir, "some-token");
    writeFileSync(file, "existing-token\n");
    chmodSync(file, 0o644);
    expect(readOrCreateTokenFile(file)).toBe("existing-token");
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it.each([
    ["0-byte", ""],
    ["whitespace-only", "  \n\t\n"],
  ])("regenerates a %s file (0600) instead of failing closed forever", (_label, content) => {
    const file = join(dir, "some-token");
    writeFileSync(file, content);
    chmodSync(file, 0o644);
    const token = readOrCreateTokenFile(file);
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(readFileSync(file, "utf8").trim()).toBe(token);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readOrCreateTokenFile(file)).toBe(token);
    expect(readdirSync(dir)).toEqual(["some-token"]); // no temp file left behind
  });

  it("returns null when the file cannot be created", () => {
    const blocker = join(dir, "blocker");
    writeFileSync(blocker, ""); // a file where the dir should be
    expect(readOrCreateTokenFile(join(blocker, "some-token"))).toBeNull();
  });
});

describe("tokensMatch", () => {
  it("is false for a null expected, a missing, a different-length or a different token", () => {
    expect(tokensMatch(null, "abc")).toBe(false);
    expect(tokensMatch("abc", undefined)).toBe(false);
    expect(tokensMatch("abc", "abcd")).toBe(false);
    expect(tokensMatch("abc", "abd")).toBe(false);
  });

  it("is true for an equal token", () => {
    expect(tokensMatch("abc", "abc")).toBe(true);
  });
});
