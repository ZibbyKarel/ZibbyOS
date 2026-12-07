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

  async add(w: Omit<ChatRunWatch, "id" | "createdAt">): Promise<ChatRunWatch> {
    const list = await this.load();
    const watch: ChatRunWatch = {
      ...w,
      id: collisionResistantId("rw"),
      createdAt: new Date().toISOString(),
    };
    list.push(watch);
    await this.save(list);
    return watch;
  }

  /** Remove and return every watch on `runRef`. The in-memory removal is synchronous, so two concurrent takes never both get it. */
  async take(runRef: string): Promise<ChatRunWatch[]> {
    const list = await this.load();
    const taken = list.filter((w) => w.runRef === runRef);
    if (taken.length === 0) return [];
    // In place: a concurrent take holds this same array and must see the removal.
    for (const w of taken) list.splice(list.indexOf(w), 1);
    await this.save(list);
    return taken;
  }

  async pending(): Promise<ChatRunWatch[]> {
    return [...(await this.load())];
  }

  async countFor(conversationId: string): Promise<number> {
    return (await this.load()).filter((w) => w.conversationId === conversationId).length;
  }
}
