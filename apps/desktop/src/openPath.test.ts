import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  shell: { openPath: vi.fn(async () => ""), showItemInFolder: vi.fn() },
}));

const {
  browseRootOf,
  desktopFileScope,
  openLocalPath,
  openPathDenial,
  revealDenial,
  showLocalPathInFolder,
} = await import("./openPath");
const { shell } = await import("electron");

const HOME = "/Users/op";
const SCOPE = {
  home: HOME,
  volumesDir: "/Volumes",
  roots: ["/private/var/folders/xx/T", "/private/tmp"],
};
const file = { isFile: true, mode: 0o644 };

beforeEach(() => vi.clearAllMocks());

describe("openPathDenial", () => {
  it("allows a plain document under home, on a volume and in temp", () => {
    expect(openPathDenial(`${HOME}/Documents/report.pdf`, SCOPE, file)).toBeNull();
    expect(openPathDenial("/Volumes/home/Downloads/film.mkv", SCOPE, file)).toBeNull();
    expect(openPathDenial("/private/tmp/a.pdf", SCOPE, file)).toBeNull();
  });

  it.each([
    ["/etc/hosts", file],
    ["/", file],
    ["/Volumes", file],
    ["/Volumes/home", file],
    ["/Volumes/home/.Trashes/x", file],
    ["/Volumes/B/Users/op/Library/x", file],
    ["/Volumes/h/../../etc/hosts", file],
    ["/Volumes/home/run.sh", { isFile: true, mode: 0o755 }],
    ["/Volumes/home/setup.pkg", file],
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
    expect(openPathDenial(p, SCOPE, st)).not.toBeNull();
  });
});

describe("browseRootOf", () => {
  it("a volume is /Volumes/<first>, /Volumes is none, the longest root wins", () => {
    expect(browseRootOf("/Volumes/NAS/a/b", SCOPE)).toBe("/Volumes/NAS");
    expect(browseRootOf("/Volumes", SCOPE)).toBeNull();
    const nested = { ...SCOPE, roots: [...SCOPE.roots, "/private/var/folders/xx/T/wt"] };
    expect(browseRootOf("/private/var/folders/xx/T/wt/run", nested)).toBe(
      "/private/var/folders/xx/T/wt",
    );
  });

  it("refuses hidden and system volumes as a root", () => {
    for (const v of [".timemachine", ".hidden", "Recovery", "Preboot", "VM", "Update"]) {
      expect(browseRootOf(`/Volumes/${v}/a/b`, SCOPE)).toBeNull();
      expect(revealDenial(`/Volumes/${v}/a/b.txt`, SCOPE)).not.toBeNull();
    }
  });
});

describe("openLocalPath", () => {
  it("refuses a Finder alias (bookmark data, no extension, 0644) and opens a plain file", async () => {
    const home = realpathSync(mkdtempSync(path.join(tmpdir(), "open-path-")));
    const scope = { home, volumesDir: path.join(home, "..", "no-volumes"), roots: [] };
    const alias = path.join(home, "report");
    // A Finder alias file's data fork starts with the bookmark magic "book\0\0\0\0mark".
    writeFileSync(
      alias,
      Buffer.concat([Buffer.from("book\0\0\0\0mark\0\0\0\0"), Buffer.alloc(64)]),
    );
    const doc = path.join(home, "notes.txt");
    writeFileSync(doc, "hello");
    expect(await openLocalPath(alias, scope)).toBe("alias file");
    expect(shell.openPath).not.toHaveBeenCalled();
    expect(await openLocalPath(doc, scope)).toBe("");
    expect(shell.openPath).toHaveBeenCalledWith(doc);
  });

  it("opens a file on a volume; refuses the boot alias and a link into hidden home", async () => {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), "open-vol-")));
    const home = path.join(root, "home");
    const vols = path.join(root, "vols");
    mkdirSync(path.join(home, ".ssh"), { recursive: true });
    mkdirSync(path.join(vols, "NAS"), { recursive: true });
    writeFileSync(path.join(home, ".ssh", "cfg"), "x");
    writeFileSync(path.join(vols, "NAS", "film.mkv"), "x");
    chmodSync(path.join(vols, "NAS", "film.mkv"), 0o644);
    symlinkSync("/", path.join(vols, "Boot"));
    symlinkSync(path.join(home, ".ssh", "cfg"), path.join(vols, "NAS", "peek.txt"));
    const scope = { home, volumesDir: vols, roots: [] };
    expect(await openLocalPath(path.join(vols, "NAS", "film.mkv"), scope)).toBe("");
    expect(shell.openPath).toHaveBeenCalledTimes(1);
    expect(await openLocalPath(path.join(vols, "Boot", "etc", "hosts"), scope)).not.toBe("");
    expect(await openLocalPath(path.join(vols, "NAS", "peek.txt"), scope)).toBe("hidden path");
    expect(shell.openPath).toHaveBeenCalledTimes(1);
  });
});

describe("revealDenial", () => {
  it("allows any file or folder in a root, executables included (it is only shown, not run)", () => {
    expect(revealDenial(`${HOME}/Downloads/film.mkv`, SCOPE)).toBeNull();
    expect(revealDenial(`${HOME}/bin/run.sh`, SCOPE)).toBeNull();
    expect(revealDenial("/Volumes/home/run.sh", SCOPE)).toBeNull();
  });

  it.each([
    "/etc/hosts",
    HOME,
    `${HOME}/.ssh/config`,
    `${HOME}/Library/Cookies/x`,
    `${HOME}/k/server.pem`,
    "relative/a.pdf",
  ])("denies %s", (p) => {
    expect(revealDenial(p, SCOPE)).not.toBeNull();
  });
});

describe("showLocalPathInFolder", () => {
  it("reveals an existing file under home and refuses a missing or outside one", async () => {
    const home = realpathSync(mkdtempSync(path.join(tmpdir(), "show-path-")));
    const scope = { home, volumesDir: path.join(home, "..", "no-volumes"), roots: [] };
    const doc = path.join(home, "film.mkv");
    writeFileSync(doc, "x");
    expect(await showLocalPathInFolder(path.join(home, "missing.mkv"), scope)).toBe(
      "file not found",
    );
    expect(await showLocalPathInFolder(42, scope)).toBe("invalid path");
    expect(await showLocalPathInFolder("/etc/hosts", scope)).not.toBe("");
    expect(shell.showItemInFolder).not.toHaveBeenCalled();
    expect(await showLocalPathInFolder(doc, scope)).toBe("");
    expect(shell.showItemInFolder).toHaveBeenCalledWith(doc);
  });
});

describe("desktopFileScope", () => {
  it("returns realpaths and dedupes", async () => {
    const scope = await desktopFileScope(tmpdir());
    expect(scope.home).toBe(realpathSync(tmpdir()));
    expect(new Set(scope.roots).size).toBe(scope.roots.length);
    expect(scope.roots).toContain(realpathSync(tmpdir()));
  });
});
