import { promises as fs } from "node:fs";
import * as path from "node:path";
import { Inject, Injectable } from "@nestjs/common";
import { z } from "zod";
import { collisionResistantId, ensureDir, safeJson, writeFileAtomic } from "../shared/file-storage";
import { CHAT_DIR } from "./chat-transcript.store";

const WATCHES_FILE = "run-watches.json";

/** todo-4: "when run X ends, resume conversation Y with `then`" — survives an API restart. */
export const ChatRunWatchSchema = z.object({
  id: z.string(),
  conversationId: z.string().min(1),
  runRef: z.string().min(1),
  then: z.string(),
  /** How many run-watch continuations led to the turn that created this watch (1 = from an operator turn). */
  chain: z.number().int().nonnegative(),
  createdAt: z.string(),
});
export type ChatRunWatch = z.infer<typeof ChatRunWatchSchema>;

/** Pending watches in `<chatDir>/run-watches.json` (atomic rewrite, cached; one process writes). */
@Injectable()
export class ChatRunWatchStore {
  private cache: ChatRunWatch[] | null = null;

  constructor(@Inject(CHAT_DIR) private readonly dir: string) {}

  private async load(): Promise<ChatRunWatch[]> {
    if (this.cache) return this.cache;
    const raw = safeJson(
      await fs.readFile(path.join(this.dir, WATCHES_FILE), "utf8").catch(() => "[]"),
    );
    this.cache = [];
    for (const v of Array.isArray(raw) ? raw : []) {
      const parsed = ChatRunWatchSchema.safeParse(v);
      if (parsed.success) this.cache.push(parsed.data);
    }
    return this.cache;
  }

  private async save(list: ChatRunWatch[]): Promise<void> {
    await ensureDir(this.dir);
    await writeFileAtomic(path.join(this.dir, WATCHES_FILE), `${JSON.stringify(list, null, 2)}\n`);
  }

  /** Every operation runs one at a time: no duplicate cold loads, no out-of-order saves. */
  private tail: Promise<unknown> = Promise.resolve();
  private exclusive<T>(fn: (list: ChatRunWatch[]) => Promise<T>): Promise<T> {
    const run = this.tail.then(async () => fn(await this.load()));
    this.tail = run.catch(() => undefined);
    return run;
  }

  add(w: Omit<ChatRunWatch, "id" | "createdAt">): Promise<ChatRunWatch> {
    return this.exclusive(async (list) => {
      const watch: ChatRunWatch = {
        ...w,
        id: collisionResistantId("rw"),
        createdAt: new Date().toISOString(),
      };
      list.push(watch);
      await this.save(list);
      return watch;
    });
  }

  /** Remove and return every watch on `runRef` (at most one caller ever gets a given watch). */
  take(runRef: string): Promise<ChatRunWatch[]> {
    return this.exclusive(async (list) => {
      const taken = list.filter((w) => w.runRef === runRef);
      if (taken.length === 0) return [];
      for (const w of taken) list.splice(list.indexOf(w), 1);
      await this.save(list);
      return taken;
    });
  }

  pending(): Promise<ChatRunWatch[]> {
    return this.exclusive(async (list) => [...list]);
  }

  countFor(conversationId: string): Promise<number> {
    return this.exclusive(
      async (list) => list.filter((w) => w.conversationId === conversationId).length,
    );
  }
}
