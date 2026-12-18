import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatCommandsService } from "./chat-commands.service";

let root: string;
let claudeDir: string;
let projectDir: string;

const clearSession = vi.fn();
const isConversationBusy = vi.fn();
const getSession = vi.fn();
const conversationExists = vi.fn();
const getProject = vi.fn();
const register = vi.fn();
const registerTrusted = vi.fn();

class TestService extends ChatCommandsService {
  protected override claudeDir(): string {
    return claudeDir;
  }
}

function make(): TestService {
  return new TestService(
    { clearSession, isConversationBusy } as never,
    { getSession, conversationExists } as never,
    { get: getProject } as never,
    { register, registerTrusted } as never,
  );
}

function write(file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), "chat-cmds-"));
  claudeDir = path.join(root, "claude");
  projectDir = path.join(root, "proj");
  vi.resetAllMocks();
  getProject.mockResolvedValue({ id: "p1", path: projectDir });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("list", () => {
  it("builtins first, then custom commands alphabetically", async () => {
    write(path.join(claudeDir, "commands", "zeta.md"), "Z");
    write(path.join(claudeDir, "commands", "alpha.md"), "A");
    const list = await make().list("claude");
    expect(list.map((c) => c.name)).toEqual([
      "compact",
      "clear",
      "memory",
      "model",
      "context",
      "cost",
      "focus",
      "help",
      "alpha",
      "zeta",
    ]);
  });

  it("scans nested dirs, frontmatter, ignores non-md and survives a missing dir", async () => {
    write(
      path.join(claudeDir, "commands", "a", "b.md"),
      '---\ndescription: "Do the thing"\nargument-hint: [file]\n---\nbody',
    );
    write(path.join(claudeDir, "commands", "notes.txt"), "x");
    const list = await make().list("claude");
    const custom = list.filter((c) => c.source === "user");
    expect(custom).toEqual([
      {
        name: "a:b",
        description: "Do the thing",
        argumentHint: "[file]",
        source: "user",
        execution: "passthrough",
        available: true,
      },
    ]);
    rmSync(path.join(claudeDir, "commands"), { recursive: true });
    expect((await make().list("claude")).filter((c) => c.source !== "builtin")).toEqual([]);
  });

  it("a project command shadows a user command of the same name", async () => {
    write(path.join(claudeDir, "commands", "deploy.md"), "---\ndescription: user\n---\n");
    write(
      path.join(projectDir, ".claude", "commands", "deploy.md"),
      "---\ndescription: proj\n---\n",
    );
    write(path.join(projectDir, ".claude", "commands", "only.md"), "x");
    const custom = (await make().list("claude", "p1")).filter((c) => c.source !== "builtin");
    expect(custom.map((c) => [c.name, c.source, c.description])).toEqual([
      ["deploy", "project", "proj"],
      ["only", "project", ""],
    ]);
  });

  it("ignores project commands when the project does not resolve", async () => {
    getProject.mockRejectedValue(new Error("nope"));
    expect((await make().list("claude", "zz")).length).toBe(8);
  });

  it("marks custom commands unavailable on opencode", async () => {
    write(path.join(claudeDir, "commands", "x.md"), "x");
    const x = (await make().list("opencode")).find((c) => c.name === "x");
    expect(x?.available).toBe(false);
  });
});

describe("custom command hygiene", () => {
  const customNames = async () =>
    (await make().list("claude")).filter((c) => c.source !== "builtin").map((c) => c.name);

  it("skips names the composer cannot use (empty, spaces, colliding dots)", async () => {
    const dir = path.join(claudeDir, "commands");
    write(path.join(dir, ".md"), "x");
    write(path.join(dir, "has space.md"), "x");
    write(path.join(dir, "a:b.md"), "x");
    write(path.join(dir, "ok-1.md"), "x");
    write(path.join(dir, "a", "b.md"), "x");
    expect(await customNames()).toEqual(["a:b", "ok-1"]);
  });

  it("follows symlinks that stay under the commands root, not ones that escape", async () => {
    const dir = path.join(claudeDir, "commands");
    write(path.join(dir, "real", "inner.md"), "x");
    write(path.join(dir, "target.md"), "x");
    symlinkSync(path.join(dir, "target.md"), path.join(dir, "linkfile.md"));
    symlinkSync(path.join(dir, "real"), path.join(dir, "linkdir"));
    write(path.join(root, "outside", "evil.md"), "x");
    symlinkSync(path.join(root, "outside"), path.join(dir, "escape"));
    symlinkSync(dir, path.join(dir, "real", "loop"));
    expect(await customNames()).toEqual(["linkdir:inner", "linkfile", "real:inner", "target"]);
  });
});

describe("run", () => {
  beforeEach(() => {
    conversationExists.mockResolvedValue(true);
    getSession.mockResolvedValue({ sessionId: null, engine: "claude" });
    isConversationBusy.mockReturnValue(false);
  });

  it("clear calls clearSession", async () => {
    clearSession.mockResolvedValue({ cleared: true });
    expect(await make().run("c1", "clear")).toEqual({ status: "ok", result: { kind: "done" } });
    expect(clearSession).toHaveBeenCalledWith("c1");
  });

  it("clear is a conflict while the conversation runs", async () => {
    isConversationBusy.mockReturnValue(true);
    expect(await make().run("c1", "clear")).toEqual({ status: "busy" });
    expect(clearSession).not.toHaveBeenCalled();
  });

  it("clear refused by the session (raced busy) is a conflict", async () => {
    clearSession.mockResolvedValue({ cleared: false });
    expect(await make().run("c1", "clear")).toEqual({ status: "busy" });
  });

  it("unknown conversation, unknown name, non-server and unavailable commands are not found", async () => {
    conversationExists.mockResolvedValueOnce(false);
    expect((await make().run("nope", "clear")).status).toBe("notFound");
    expect((await make().run("c1", "xyz")).status).toBe("notFound");
    expect((await make().run("c1", "memory")).status).toBe("notFound");
    getSession.mockResolvedValue({ sessionId: "s", engine: "opencode" });
    expect((await make().run("c1", "compact")).status).toBe("notFound");
    expect(clearSession).not.toHaveBeenCalled();
  });
});

describe("memoryFiles", () => {
  it("returns registered ids for existing files only", async () => {
    const userFile = path.join(claudeDir, "CLAUDE.md");
    registerTrusted.mockImplementation(async (p: string) =>
      p === userFile
        ? { ok: true, fileId: "u1", path: p }
        : { ok: false, reason: "file not found" },
    );
    register.mockResolvedValue({ ok: false, reason: "file not found" });
    expect(await make().memoryFiles("p1")).toEqual({
      files: [{ fileId: "u1", path: userFile, title: "User CLAUDE.md" }],
    });
    expect(register).toHaveBeenCalledWith(path.join(projectDir, "CLAUDE.md"));
  });

  it("includes the project file and skips an unresolved project", async () => {
    registerTrusted.mockImplementation(async (p: string) => ({
      ok: true,
      fileId: path.basename(path.dirname(p)),
      path: p,
    }));
    register.mockImplementation(async (p: string) => ({
      ok: true,
      fileId: "p",
      path: p,
    }));
    const withProject = await make().memoryFiles("p1");
    expect(withProject.files.map((f) => f.title)).toEqual(["User CLAUDE.md", "Project CLAUDE.md"]);
    getProject.mockRejectedValue(new Error("x"));
    expect((await make().memoryFiles("p1")).files).toHaveLength(1);
    expect((await make().memoryFiles()).files).toHaveLength(1);
  });
});
