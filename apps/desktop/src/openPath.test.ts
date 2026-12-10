import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ shell: { openPath: vi.fn(async () => "") } }));

const { openLocalPath, openPathDenial } = await import("./openPath");
const { shell } = await import("electron");

const HOME = "/Users/op";
const file = { isFile: true, mode: 0o644 };

describe("openPathDenial", () => {
  it("allows a plain document under home", () => {
    expect(openPathDenial(`${HOME}/Documents/report.pdf`, HOME, file)).toBeNull();
  });

  it.each([
    ["/etc/hosts", file],
    ["/Users/op2/a.pdf", file],
    [HOME, file],
    [`${HOME}/.ssh/config`, file],
    [`${HOME}/repo/.git/HEAD`, file],
    [`${HOME}/Library/Cookies/x`, file],
    [`${HOME}/k/server.pem`, file],
    [`${HOME}/k/api-token.txt`, file],
    [`${HOME}/Apps/Tool.app`, { isFile: false, mode: 0o755 }],
    [`${HOME}/bin/run.sh`, { isFile: true, mode: 0o755 }],
    [`${HOME}/Desktop/go.command`, file],
    [`${HOME}/Downloads/setup.pkg`, file],
    ["relative/a.pdf", file],
  ])("denies %s", (p, st) => {
    expect(openPathDenial(p, HOME, st)).not.toBeNull();
  });
});

describe("openLocalPath", () => {
  it("refuses a Finder alias (bookmark data, no extension, 0644) and opens a plain file", async () => {
    const home = realpathSync(mkdtempSync(path.join(tmpdir(), "open-path-")));
    const alias = path.join(home, "report");
    // A Finder alias file's data fork starts with the bookmark magic "book\0\0\0\0mark".
    writeFileSync(
      alias,
      Buffer.concat([Buffer.from("book\0\0\0\0mark\0\0\0\0"), Buffer.alloc(64)]),
    );
    const doc = path.join(home, "notes.txt");
    writeFileSync(doc, "hello");
    expect(await openLocalPath(alias, home)).toBe("alias file");
    expect(shell.openPath).not.toHaveBeenCalled();
    expect(await openLocalPath(doc, home)).toBe("");
    expect(shell.openPath).toHaveBeenCalledWith(doc);
  });
});
