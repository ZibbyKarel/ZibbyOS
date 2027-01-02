import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { TODO_MAX_ITEMS } from "@zibby/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TodoFullError, TodoStore } from "./todo.store";

describe("TodoStore", () => {
  let dir: string;
  let file: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "todo-store-"));
    file = path.join(dir, "todo", "items.json");
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  const U1 = "https://x.slack.com/archives/C1/p1";
  const U2 = "https://x.slack.com/archives/C2/p2";
  const seed = async (items: unknown[]) => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, JSON.stringify(items));
  };

  it("reads a legacy sourceUrl as sources and writes only sources", async () => {
    const createdAt = "2026-10-24T10:00:00.000Z";
    await seed([{ id: "todo_a", text: "linked", createdAt, sourceUrl: U1 }]);
    const store = new TodoStore(file);
    expect(await store.list()).toEqual([
      { id: "todo_a", text: "linked", createdAt, sources: [{ url: U1, at: createdAt }] },
    ]);
    await store.create("manual");
    const dirFiles = await fs.readdir(path.dirname(file));
    expect(dirFiles.filter((f) => f.includes(".corrupt-"))).toHaveLength(0);
    const written = await fs.readFile(file, "utf8");
    expect(written).toContain('"sources"');
    expect(written).not.toContain("sourceUrl");
  });

  it("merges a same-task sourced note into the existing item", async () => {
    const store = new TodoStore(file);
    const first = await store.addSourced("Opravit login", { url: U1 });
    const second = await store.addSourced("opravit login", { url: U2 });
    expect(first.merged).toBe(false);
    expect(second.merged).toBe(true);
    expect(second.item.id).toBe(first.item.id);
    const list = await store.list();
    expect(list).toHaveLength(1);
    expect(list[0]?.sources?.map((s) => s.url)).toEqual([U1, U2]);
  });

  it("does not repeat the same source URL", async () => {
    const store = new TodoStore(file);
    await store.addSourced("Opravit login", { url: U1 });
    await store.addSourced("Opravit login", { url: U1 });
    expect((await store.list())[0]?.sources).toHaveLength(1);
  });

  it("keeps different texts with the same URL as two items", async () => {
    const store = new TodoStore(file);
    await store.addSourced("Opravit login", { url: U1 });
    await store.addSourced("Napsat dokumentaci k exportu", { url: U1 });
    expect(await store.list()).toHaveLength(2);
  });

  it("never dedupes manual notes and never matches them from addSourced", async () => {
    const store = new TodoStore(file);
    await store.create("Opravit login");
    await store.create("Opravit login");
    const r = await store.addSourced("Opravit login", { url: U1 });
    expect(r.merged).toBe(false);
    expect(await store.list()).toHaveLength(3);
  });

  it("merges into a full list but still rejects a non-matching note", async () => {
    const store = new TodoStore(file);
    await store.addSourced("Opravit login", { url: U1 });
    for (let i = 1; i < TODO_MAX_ITEMS; i++) await store.create(`n${i}`);
    expect((await store.addSourced("opravit login", { url: U2 })).merged).toBe(true);
    await expect(
      store.addSourced("Napsat dokumentaci k exportu", { url: U2 }),
    ).rejects.toBeInstanceOf(TodoFullError);
  });

  it("merges legacy sourced duplicates on read, keeping the older id", async () => {
    await seed([
      {
        id: "todo_new",
        text: "opravit login",
        createdAt: "2026-10-25T10:00:00.000Z",
        sourceUrl: U2,
      },
      {
        id: "todo_old",
        text: "Opravit login",
        createdAt: "2026-10-24T10:00:00.000Z",
        sourceUrl: U1,
      },
    ]);
    const list = await new TodoStore(file).list();
    expect(list).toHaveLength(1);
    expect(list[0]?.id).toBe("todo_old");
    expect(list[0]?.sources?.map((s) => s.url)).toEqual([U1, U2]);
  });

  it("backs up the original before the first write that folded duplicates", async () => {
    const items = [
      {
        id: "todo_new",
        text: "opravit login",
        createdAt: "2026-10-25T10:00:00.000Z",
        sourceUrl: U2,
      },
      {
        id: "todo_old",
        text: "Opravit login",
        createdAt: "2026-10-24T10:00:00.000Z",
        sourceUrl: U1,
      },
    ];
    await seed(items);
    const store = new TodoStore(file);
    await store.list();
    expect((await fs.readdir(path.dirname(file))).some((f) => f.includes(".pre-merge-"))).toBe(
      false,
    );
    await store.create("manual");
    const backup = (await fs.readdir(path.dirname(file))).find((f) => f.includes(".pre-merge-"));
    expect(backup).toBeDefined();
    const saved = JSON.parse(
      await fs.readFile(path.join(path.dirname(file), backup ?? ""), "utf8"),
    );
    expect(saved.map((i: { id: string }) => i.id)).toEqual(["todo_new", "todo_old"]);
  });

  it("addSourced with an invalid optional field still persists a listable item", async () => {
    const store = new TodoStore(file);
    const { item } = await store.addSourced("task", { url: U1, at: "not-a-date" });
    expect(item.sources).toEqual([{ url: U1 }]);
    expect((await store.list()).map((i) => i.id)).toEqual([item.id]);
    const bad = await store.addSourced("other thing", { url: "nope" });
    expect(bad.item.sources).toBeUndefined();
    expect(await store.list()).toHaveLength(2);
  });

  it("reads an empty list when the file is missing", async () => {
    expect(await new TodoStore(file).list()).toEqual([]);
  });

  it("reads an empty list from a corrupt file", async () => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, "{ nope");
    expect(await new TodoStore(file).list()).toEqual([]);
  });

  it("creates items with opaque todo_ ids, oldest first, persisted", async () => {
    const store = new TodoStore(file);
    const a = await store.create("first");
    const b = await store.create("second @Kodér");
    expect(a.id).toMatch(/^todo_/);
    expect(a.id).not.toBe(b.id);
    expect((await store.list()).map((i) => i.text)).toEqual(["first", "second @Kodér"]);
    expect((await new TodoStore(file).list()).map((i) => i.id)).toEqual([a.id, b.id]);
  });

  it("removes an item and reports whether it existed", async () => {
    const store = new TodoStore(file);
    const a = await store.create("first");
    expect(await store.remove(a.id)).toBe(true);
    expect(await store.remove(a.id)).toBe(false);
    expect(await store.list()).toEqual([]);
  });

  it("rejects the 201st item with a cap error", async () => {
    const store = new TodoStore(file);
    for (let i = 0; i < TODO_MAX_ITEMS; i++) await store.create(`n${i}`);
    await expect(store.create("one too many")).rejects.toBeInstanceOf(TodoFullError);
    expect(await store.list()).toHaveLength(TODO_MAX_ITEMS);
  });

  it("persists two concurrent creates", async () => {
    const store = new TodoStore(file);
    await Promise.all([store.create("a"), store.create("b")]);
    expect((await store.list()).map((i) => i.text).sort()).toEqual(["a", "b"]);
  });

  it("keeps valid entries and preserves the file when one entry is invalid", async () => {
    const good = { id: "todo_a", text: "keep", createdAt: "2026-10-24T10:00:00.000Z" };
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, JSON.stringify([good, { id: "bad" }]));
    const store = new TodoStore(file);
    expect(await store.list()).toEqual([good]);
    await store.create("new");
    expect((await store.list()).map((i) => i.text)).toEqual(["keep", "new"]);
    const aside = (await fs.readdir(path.dirname(file))).filter((f) => f.includes(".corrupt-"));
    expect(aside).toHaveLength(1);
    expect(await fs.readFile(path.join(path.dirname(file), aside[0] as string), "utf8")).toContain(
      '"bad"',
    );
  });

  it("renames an unparseable file aside instead of overwriting it", async () => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, "{ not json");
    const store = new TodoStore(file);
    await store.create("fresh");
    expect((await store.list()).map((i) => i.text)).toEqual(["fresh"]);
    const aside = (await fs.readdir(path.dirname(file))).filter((f) => f.includes(".corrupt-"));
    expect(aside).toHaveLength(1);
    expect(await fs.readFile(path.join(path.dirname(file), aside[0] as string), "utf8")).toBe(
      "{ not json",
    );
  });

  it("markHandled stamps the first task, keeps the note and sorts it last", async () => {
    const store = new TodoStore(file);
    const a = await store.create("a");
    const b = await store.create("b");
    const now = new Date();
    expect(await store.markHandled(a.id, "task_1", now)).toBe(true);
    expect(await store.markHandled(a.id, "task_2")).toBe(true);
    expect(await store.markHandled("todo_nope", "task_3")).toBe(false);
    const list = await store.list();
    expect(list.map((i) => i.id)).toEqual([b.id, a.id]);
    expect(list[1]?.handled).toEqual({ taskId: "task_1", at: now.toISOString() });
  });

  it("handled notes do not count toward the cap", async () => {
    const at = new Date().toISOString();
    await seed(
      Array.from({ length: TODO_MAX_ITEMS }, (_, n) => ({
        id: `todo_${n}`,
        text: `n${n}`,
        createdAt: at,
        handled: { taskId: "task_1", at },
      })),
    );
    await expect(new TodoStore(file).create("y")).resolves.toMatchObject({ text: "y" });
  });

  it("prunes handled notes older than 7 days on write", async () => {
    const old = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString();
    await seed([
      { id: "todo_old", text: "old", createdAt: old, handled: { taskId: "t", at: old } },
      { id: "todo_open", text: "open", createdAt: old },
    ]);
    const store = new TodoStore(file);
    await store.create("z");
    expect((await store.list()).map((i) => i.text)).toEqual(["open", "z"]);
  });

  it("addSourced never merges into a handled note", async () => {
    const store = new TodoStore(file);
    const first = await store.addSourced("Opravit login", { url: U1 });
    await store.markHandled(first.item.id, "task_1");
    const second = await store.addSourced("Opravit login", { url: U1 });
    expect(second.merged).toBe(false);
    expect(await store.list()).toHaveLength(2);
  });
});
