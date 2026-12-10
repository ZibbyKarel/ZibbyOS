import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import * as path from "node:path";
import { Inject, Injectable } from "@nestjs/common";
import {
  RECEIPT_GENESIS_HASH,
  type Receipt,
  ReceiptSchema,
  type ReceiptVerification,
} from "@zibby/contracts";
import {
  collisionResistantId,
  ensureDir,
  isErrnoException,
  safeJson,
} from "../shared/file-storage/file-utils";

export const RECEIPTS_DIR = "RECEIPTS_DIR";

/** What a caller supplies; the log stamps `id`, `seq`, `at`, `prevHash` and `hash`. */
export type ReceiptInput = Omit<Receipt, "id" | "seq" | "at" | "prevHash" | "hash">;

const FILE_RE = /^\d{4}-\d{2}\.jsonl$/;

/** The hash of a receipt: sha256 over the previous hash and the receipt without its own hash. */
function hashOf(prevHash: string, withoutHash: Record<string, unknown>): string {
  return createHash("sha256")
    .update(`${prevHash}\n${JSON.stringify(withoutHash)}`)
    .digest("hex");
}

/** A parsed line, or null when the line is not a receipt (a torn write). */
function parseLine(line: string): Receipt | null {
  const parsed = ReceiptSchema.safeParse(safeJson(line));
  return parsed.success ? parsed.data : null;
}

/** Why `receipt` does not follow `prev` in the chain, or null. `raw` is the line as stored. */
function chainBreak(raw: string, receipt: Receipt, prev: { seq: number; hash: string }) {
  if (receipt.seq !== prev.seq + 1) return `seq ${receipt.seq} after ${prev.seq}`;
  if (receipt.prevHash !== prev.hash) return "prevHash does not match the previous receipt";
  // Hash the stored object as stored (its own key order), not the schema's view of it.
  const stored = withoutHash(safeJson(raw) as Record<string, unknown>);
  return hashOf(receipt.prevHash, stored) === receipt.hash ? null : "hash does not match";
}

/** A copy of `receipt` without its `hash`, keys in their original order. */
function withoutHash(receipt: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(receipt).filter(([key]) => key !== "hash"));
}

/**
 * The receipt log (North Star: Receipt): one append-only, hash-chained record of every action
 * with an outside effect, as `<YYYY-MM>.jsonl` files under {@link RECEIPTS_DIR}. The chain
 * runs across files. Unlike the activity log, {@link append} THROWS when it cannot write:
 * the broker refuses an action it cannot record.
 *
 * ponytail: every append re-reads the chain head from disk (O(month file)) so a second API
 * process on the same data dir cannot fork the chain; receipts are rare. Index the head if
 * that ever shows up in a profile. Same-process appends are serialized by a promise queue;
 * two processes appending in the same millisecond can still interleave: `verify` shows it.
 */
@Injectable()
export class ReceiptLogService {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(@Inject(RECEIPTS_DIR) private readonly dir: string) {}

  /** Stamp, chain and append one receipt. Throws when the log cannot be read or written. */
  append(input: ReceiptInput, now: Date = new Date()): Promise<Receipt> {
    const next = this.queue.then(() => this.appendNow(input, now));
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async appendNow(input: ReceiptInput, now: Date): Promise<Receipt> {
    await ensureDir(this.dir);
    const head = await this.head();
    // Parsed first, so what is hashed is exactly what is stored (the schema's key order).
    const stored = withoutHash(
      ReceiptSchema.parse({
        id: collisionResistantId("rcp"),
        seq: head.seq + 1,
        at: now.toISOString(),
        ...input,
        prevHash: head.hash,
        hash: "",
      }),
    );
    const receipt = { ...stored, hash: hashOf(head.hash, stored) } as Receipt;
    const file = path.join(this.dir, `${receipt.at.slice(0, 7)}.jsonl`);
    // A torn previous write leaves no trailing newline; start on a fresh line regardless.
    await fs.appendFile(file, `${head.torn ? "\n" : ""}${JSON.stringify(receipt)}\n`, "utf8");
    return receipt;
  }

  /** Newest first, at most `limit`. */
  async list(limit = 100): Promise<Receipt[]> {
    const out: Receipt[] = [];
    for (const file of (await this.files()).reverse()) {
      const lines = (await fs.readFile(path.join(this.dir, file), "utf8")).split("\n");
      for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) {
        const receipt = lines[i] ? parseLine(lines[i]!) : null;
        if (receipt) out.push(receipt);
      }
      if (out.length >= limit) break;
    }
    return out;
  }

  /** Walk the whole chain from the first receipt. */
  async verify(): Promise<ReceiptVerification> {
    let prev = { seq: 0, hash: RECEIPT_GENESIS_HASH };
    let count = 0;
    let garbageLines = 0;
    for (const file of await this.files()) {
      const lines = (await fs.readFile(path.join(this.dir, file), "utf8")).split("\n");
      for (const [index, raw] of lines.entries()) {
        if (!raw) continue;
        const receipt = parseLine(raw);
        if (!receipt) {
          garbageLines++;
          continue;
        }
        const reason = chainBreak(raw, receipt, prev);
        if (reason) {
          return { ok: false, count, garbageLines, brokenAt: { file, line: index + 1, reason } };
        }
        prev = { seq: receipt.seq, hash: receipt.hash };
        count++;
      }
    }
    return { ok: true, count, garbageLines };
  }

  /** The last receipt on disk (genesis when none), and whether the newest file ends torn. */
  private async head(): Promise<{ seq: number; hash: string; torn: boolean }> {
    const files = (await this.files()).reverse();
    let torn = false;
    for (const [fileIndex, file] of files.entries()) {
      const text = await fs.readFile(path.join(this.dir, file), "utf8");
      if (fileIndex === 0) torn = text.length > 0 && !text.endsWith("\n");
      const lines = text.split("\n");
      for (let i = lines.length - 1; i >= 0; i--) {
        const receipt = lines[i] ? parseLine(lines[i]!) : null;
        if (receipt) return { seq: receipt.seq, hash: receipt.hash, torn };
      }
    }
    return { seq: 0, hash: RECEIPT_GENESIS_HASH, torn };
  }

  /** The month files, oldest first. A missing dir is an empty log; any other error throws. */
  private async files(): Promise<string[]> {
    try {
      return (await fs.readdir(this.dir)).filter((f) => FILE_RE.test(f)).sort();
    } catch (error) {
      if (isErrnoException(error) && error.code === "ENOENT") return [];
      throw error;
    }
  }
}
