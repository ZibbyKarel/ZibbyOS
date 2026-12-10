import { Injectable } from "@nestjs/common";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { randomBytes } from "node:crypto";
import type { Attachment } from "@zibby/contracts";
import { dataDir } from "../shared/data-dir";

interface UploadedFile {
  originalname: string;
  size: number;
  mimetype?: string;
  buffer: Buffer;
}

export class AttachmentSetNotFoundError extends Error {
  constructor() {
    super("Attachment set or file not found");
  }
}

/** One plain path segment: never `.`/`..`, never a separator (the id becomes a path under the root). */
function isSafeSetId(setId: string): boolean {
  return typeof setId === "string" && /^[^/\\\0]+$/.test(setId) && setId !== "." && setId !== "..";
}

function safeSetId(setId: string): string {
  if (!isSafeSetId(setId)) throw new AttachmentSetNotFoundError();
  return setId;
}

/** `a.txt` -> `a (2).txt`, `a (3).txt`, ... until the name is free in `taken`. */
function uniqueName(name: string, taken: ReadonlySet<string>): string {
  if (!taken.has(name)) return name;
  const ext = path.extname(name);
  const base = ext ? name.slice(0, -ext.length) : name;
  for (let n = 2; ; n++) {
    const candidate = `${base} (${n})${ext}`;
    if (!taken.has(candidate)) return candidate;
  }
}

@Injectable()
export class AttachmentStorageService {
  private root(): string {
    return dataDir("tasks", "attachments");
  }

  newSetId(): string {
    return `set_${Date.now().toString(36)}_${randomBytes(4).toString("hex")}`;
  }

  /** The set's directory. Throws {@link AttachmentSetNotFoundError} for an id that is not one plain segment. */
  dir(setId: string): string {
    return path.join(this.root(), safeSetId(setId));
  }

  private metaPath(setId: string): string {
    return path.join(this.root(), `${safeSetId(setId)}.meta.json`);
  }

  /**
   * Stores `files` as a NEW set, or — with `existingSetId` — appends them to that set
   * (the composer's pending, not-yet-sent set) and returns the FULL resulting file list.
   * A name that already exists in the set is suffixed (`a (2).txt`) instead of
   * overwriting it. Throws {@link AttachmentSetNotFoundError} for an unknown set.
   */
  async save(
    files: UploadedFile[],
    existingSetId?: string,
  ): Promise<{ attachmentSetId: string; files: Attachment[] }> {
    let attachmentSetId: string;
    let metas: Attachment[];
    if (existingSetId) {
      attachmentSetId = safeSetId(existingSetId);
      if (!(await this.exists(attachmentSetId))) throw new AttachmentSetNotFoundError();
      metas = await this.list(attachmentSetId);
    } else {
      attachmentSetId = this.newSetId();
      metas = [];
    }
    const dir = this.dir(attachmentSetId);
    await fs.mkdir(dir, { recursive: true });
    const taken = new Set(metas.map((m) => m.name));
    for (const f of files) {
      const name = uniqueName(path.basename(f.originalname), taken);
      taken.add(name);
      await fs.writeFile(path.join(dir, name), f.buffer);
      metas.push({ name, size: f.size, ...(f.mimetype ? { mediaType: f.mimetype } : {}) });
    }
    await fs.writeFile(this.metaPath(attachmentSetId), JSON.stringify(metas), "utf8");
    return { attachmentSetId, files: metas };
  }

  /** Whether a set with this id was ever saved (its metadata file exists). */
  async exists(setId: string): Promise<boolean> {
    try {
      await fs.stat(this.metaPath(setId));
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Drops ONE file from a set (bytes + metadata) and returns the remaining list, so a
   * removal in the composer really stops that file reaching the message. Throws
   * {@link AttachmentSetNotFoundError} when the set or the file is unknown.
   */
  async removeFile(setId: string, name: string): Promise<Attachment[]> {
    if (!(await this.exists(setId))) throw new AttachmentSetNotFoundError();
    const metas = await this.list(setId);
    const safeName = path.basename(name);
    if (!metas.some((m) => m.name === safeName)) throw new AttachmentSetNotFoundError();
    const remaining = metas.filter((m) => m.name !== safeName);
    await fs.rm(path.join(this.dir(setId), safeName), { force: true });
    await fs.writeFile(this.metaPath(setId), JSON.stringify(remaining), "utf8");
    return remaining;
  }

  async list(setId: string): Promise<Attachment[]> {
    if (!isSafeSetId(setId)) return [];
    const raw = await fs.readFile(this.metaPath(setId), "utf8").catch(() => null);
    return raw ? (JSON.parse(raw) as Attachment[]) : [];
  }

  async remove(setId: string): Promise<void> {
    await fs.rm(this.dir(setId), { recursive: true, force: true });
    await fs.rm(this.metaPath(setId), { force: true });
  }

  async listSetIds(): Promise<{ id: string; mtimeMs: number }[]> {
    const entries = await fs.readdir(this.root(), { withFileTypes: true }).catch(() => []);
    const out: { id: string; mtimeMs: number }[] = [];
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const stat = await fs.stat(path.join(this.root(), e.name)).catch(() => null);
      if (stat) out.push({ id: e.name, mtimeMs: stat.mtimeMs });
    }
    return out;
  }
}
