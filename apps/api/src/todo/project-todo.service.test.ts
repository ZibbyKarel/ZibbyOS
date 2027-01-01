import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ProjectTodoService, pruneTodoLines } from "./project-todo.service";

const SAMPLE = [
  "# TODO",
  "1. [x] done one",
  "2. [ ] open",
  "   a. [x] sub done",
  "   b. [ ] sub open",
  "3. [x] done parent",
  "   a. [ ] orphaned sub",
  "4. [ ] last",
  "",
].join("\n");

describe("ProjectTodoService", () => {
  let dir: string;
  let svc: ProjectTodoService;
  const file = () => path.join(dir, "projects", "acme", "TODO.md");

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "ptodo-"));
    await fs.mkdir(path.dirname(file()), { recursive: true });
    await fs.writeFile(file(), SAMPLE);
    svc = new ProjectTodoService(dir);
  });
  afterEach(() => fs.rm(dir, { recursive: true, force: true }));

  it("lists top-level items positionally", async () => {
    expect(await svc.list("acme")).toEqual([
      { number: 1, text: "done one", done: true },
      { number: 2, text: "open", done: false },
      { number: 3, text: "done parent", done: true },
      { number: 4, text: "last", done: false },
    ]);
    expect(await svc.list("nope")).toEqual([]);
  });

  it("ticks one item in place and leaves the rest untouched", async () => {
    expect(await svc.setDone("acme", 4, true)).toEqual({ number: 4, text: "last", done: true });
    expect(await fs.readFile(file(), "utf8")).toBe(SAMPLE.replace("4. [ ] last", "4. [x] last"));
    expect(await svc.setDone("acme", 9, true)).toBeNull();
  });

  it("prunes done items (parent takes subs) and renumbers; pruneAll writes it", async () => {
    expect(pruneTodoLines(["# TODO", "1. [ ] a"])).toBeNull();
    expect(await svc.pruneAll()).toBe(4);
    expect(await fs.readFile(file(), "utf8")).toBe(
      ["# TODO", "1. [ ] open", "   a. [ ] sub open", "2. [ ] last", ""].join("\n"),
    );
  });

  const URL42 = "https://github.com/o/r/pull/42";

  it("findOpen returns the open line and null for a done or missing one", async () => {
    expect((await svc.findOpen("acme", 2))?.text).toBe("open");
    expect(await svc.findOpen("acme", 1)).toBeNull();
    expect(await svc.findOpen("acme", 9)).toBeNull();
  });

  it("closes by text after renumbering, cascading the ref to open sub-items", async () => {
    await fs.writeFile(file(), "1. [ ] b\n   a. [ ] s\n");
    expect(await svc.closeByText("acme", "b", URL42)).toMatchObject({ number: 1, done: true });
    expect(await fs.readFile(file(), "utf8")).toBe(
      `1. [x] b ([42](${URL42}))\n   a. [x] s ([42](${URL42}))\n`,
    );
  });

  it("writes nothing when the line is gone, changed or already ticked", async () => {
    for (const text of ["zzz", "done one", "ope"]) {
      expect(await svc.closeByText("acme", text, URL42)).toBeNull();
    }
    await fs.writeFile(file(), "1. [ ] pay invoice (March)\n");
    expect(await svc.closeByText("acme", "pay invoice")).toBeNull();
    expect(await fs.readFile(file(), "utf8")).toBe("1. [ ] pay invoice (March)\n");
  });

  it("keeps both ticks when two lines are closed at the same time", async () => {
    await fs.writeFile(file(), "1. [ ] a\n2. [ ] b\n");
    await Promise.all([svc.closeByText("acme", "a"), svc.closeByText("acme", "b")]);
    expect(await fs.readFile(file(), "utf8")).toBe("1. [x] a\n2. [x] b\n");
  });
});
