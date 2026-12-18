import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  shell: { openPath: vi.fn(async () => ""), showItemInFolder: vi.fn() },
}));

const { openLocalPath, openPathDenial, revealDenial, showLocalPathInFolder } =
  await import("./openPath");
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

describe("revealDenial", () => {
  it("allows any file or folder under home, executables included (it is only shown, not run)", () => {
    expect(revealDenial(`${HOME}/Downloads/film.mkv`, HOME)).toBeNull();
    expect(revealDenial(`${HOME}/bin/run.sh`, HOME)).toBeNull();
  });

  it.each([
    "/etc/hosts",
    HOME,
    `${HOME}/.ssh/config`,
    `${HOME}/Library/Cookies/x`,
    `${HOME}/k/server.pem`,
    "relative/a.pdf",
  ])("denies %s", (p) => {
    expect(revealDenial(p, HOME)).not.toBeNull();
  });
});

describe("showLocalPathInFolder", () => {
  it("reveals an existing file under home and refuses a missing or hidden one", async () => {
    const home = realpathSync(mkdtempSync(path.join(tmpdir(), "show-path-")));
    const doc = path.join(home, "film.mkv");
    writeFileSync(doc, "x");
    expect(await showLocalPathInFolder(path.join(home, "missing.mkv"), home)).toBe(
      "file not found",
    );
    expect(await showLocalPathInFolder(42, home)).toBe("invalid path");
    expect(await showLocalPathInFolder("/etc/hosts", home)).not.toBe("");
    expect(shell.showItemInFolder).not.toHaveBeenCalled();
    expect(await showLocalPathInFolder(doc, home)).toBe("");
    expect(shell.showItemInFolder).toHaveBeenCalledWith(doc);
  });
});
