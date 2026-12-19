import { randomBytes } from "node:crypto";
import { copyFile, readFile, rename } from "node:fs/promises";
import * as path from "node:path";
import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  TODO_MAX_ITEMS,
  TODO_MAX_SOURCES,
  type TodoItem,
  TodoItemSchema,
  type TodoSource,
} from "@zibby/contracts";
import { ensureDir, safeJson, withPathLock, writeFileAtomic } from "../shared/file-storage";

import { isSameTask } from "./todo-dedupe";

export const TODO_FILE = "TODO_FILE";

/** Thrown when the list already holds {@link TODO_MAX_ITEMS} notes. */
export class TodoFullError extends Error {
  constructor() {
    super(`The TODO list is full (${TODO_MAX_ITEMS} notes) — delete one first`);
    this.name = "TodoFullError";
  }
}

/** Append `extra` sources whose URL is new, up to {@link TODO_MAX_SOURCES}. */
function withSources(item: TodoItem, extra: TodoSource[]): TodoItem {
  const sources = [...(item.sources ?? [])];
  for (const s of extra) {
    if (sources.length < TODO_MAX_SOURCES && !sources.some((x) => x.url === s.url)) sources.push(s);
  }
  return { ...item, sources };
}

const urlsOf = (i: TodoItem): string[] => (i.sources ?? []).map((s) => s.url);

/** Legacy `sourceUrl` → `sources`, then fold same-task sourced items into the oldest one. */
function normalize(raw: TodoItem[]): TodoItem[] {
  const mapped = raw.map(({ sourceUrl, ...rest }): TodoItem => {
    const item: TodoItem = rest;
    return sourceUrl ? withSources(item, [{ url: sourceUrl, at: item.createdAt }]) : item;
  });
  const out: TodoItem[] = [];
  const byAge = [...mapped].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  for (const item of byAge) {
    const i = item.sources
      ? out.findIndex(
          (k) =>
            k.sources &&
            isSameTask({ text: k.text, urls: urlsOf(k) }, { text: item.text, urls: urlsOf(item) }),
        )
      : -1;
    const kept = out[i];
    if (kept) out[i] = withSources(kept, item.sources ?? []);
    else out.push(item);
  }
  return out;
}

/**
 * The operator's TODO notes (`data/todo/items.json`) — one small file, re-read on every
 * operation (the file is the source of truth), written atomically, and every
 * read-modify-write serialised through one path lock. A missing or corrupt file is an
 * empty list, never an error.
 */
@Injectable()
export class TodoStore {
  constructor(@Inject(TODO_FILE) private readonly file: string) {}

  private readonly logger = new Logger(TodoStore.name);

  /**
   * Read the file. Valid records are salvaged one by one; `damaged` is set when the file
   * is unparseable (`unreadable`) or holds any invalid record, so a write never silently
   * discards what it could not read.
   */
  private async load(): Promise<{ items: TodoItem[]; damaged: boolean; unreadable: boolean }> {
    let raw: string;
    try {
      raw = await readFile(this.file, "utf8");
    } catch {
      return { items: [], damaged: false, unreadable: false };
    }
    const json = safeJson(raw);
    if (!Array.isArray(json)) return { items: [], damaged: true, unreadable: true };
    const items: TodoItem[] = [];
    for (const entry of json) {
      const parsed = TodoItemSchema.safeParse(entry);
      if (parsed.success) items.push(parsed.data);
    }
    return { items: normalize(items), damaged: items.length !== json.length, unreadable: false };
  }

  /** Keep a copy of a damaged file beside it before a write replaces it. */
  private async setAside(unreadable: boolean): Promise<void> {
    const aside = `${this.file}.corrupt-${Date.now()}`;
    try {
      if (unreadable) await rename(this.file, aside);
      else await copyFile(this.file, aside);
      this.logger.warn(`TODO file was damaged; preserved the original as ${aside}`);
    } catch (error) {
      this.logger.warn(`Could not preserve damaged TODO file: ${String(error)}`);
    }
  }

  private async save(items: TodoItem[]): Promise<void> {
    await ensureDir(path.dirname(this.file));
    await writeFileAtomic(this.file, `${JSON.stringify(items, null, 2)}\n`);
  }

  /** Every note, oldest first. */
  async list(): Promise<TodoItem[]> {
    const { items } = await this.load();
    return [...items].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  private async append(
    items: TodoItem[],
    damaged: boolean,
    unreadable: boolean,
    item: TodoItem,
  ): Promise<void> {
    if (items.length >= TODO_MAX_ITEMS) throw new TodoFullError();
    if (damaged) await this.setAside(unreadable);
    await this.save([...items, item]);
  }

  private newItem(text: string): TodoItem {
    return {
      id: `todo_${randomBytes(6).toString("hex")}`,
      text,
      createdAt: new Date().toISOString(),
    };
  }

  /** Append a manual note (text already trimmed by the contract); never deduped. Throws {@link TodoFullError} at the cap. */
  async create(text: string): Promise<TodoItem> {
    return withPathLock(this.file, async () => {
      const { items, damaged, unreadable } = await this.load();
      const item = this.newItem(text);
      await this.append(items, damaged, unreadable, item);
      return item;
    });
  }

  /**
   * Add a note that came from a source; when the same task is already tracked the source
   * is attached to it instead (even on a full list).
   */
  async addSourced(text: string, source: TodoSource): Promise<{ item: TodoItem; merged: boolean }> {
    return withPathLock(this.file, async () => {
      const { items, damaged, unreadable } = await this.load();
      const at = items.findIndex(
        (i) =>
          i.sources && isSameTask({ text: i.text, urls: urlsOf(i) }, { text, urls: [source.url] }),
      );
      const hit = items[at];
      if (hit) {
        const item = withSources(hit, [source]);
        if (damaged) await this.setAside(unreadable);
        await this.save(items.map((i, n) => (n === at ? item : i)));
        return { item, merged: true };
      }
      const item = { ...this.newItem(text), sources: [source] };
      await this.append(items, damaged, unreadable, item);
      return { item, merged: false };
    });
  }

  /** Delete a note; `false` when it does not exist. */
  async remove(id: string): Promise<boolean> {
    return withPathLock(this.file, async () => {
      const { items, damaged, unreadable } = await this.load();
      const next = items.filter((i) => i.id !== id);
      if (next.length === items.length) return false;
      if (damaged) await this.setAside(unreadable);
      await this.save(next);
      return true;
    });
  }
}
