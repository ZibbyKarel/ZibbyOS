/** The pieces the engine has verified, kept in staging. Loaded by the child too: no Nest code here. */
import { constants } from "node:fs";
import { open, rename } from "node:fs/promises";
import path from "node:path";
import { BITFIELD_FILE } from "./torrent-engine";

const { O_RDONLY, O_WRONLY, O_CREAT, O_TRUNC, O_NOFOLLOW, O_NONBLOCK } = constants;

/** The saved bits, or `undefined`: anything but a plain file of the right length is ignored. */
export async function readBitfield(
  dir: string,
  pieceCount: number,
): Promise<Uint8Array | undefined> {
  try {
    // O_NONBLOCK: a planted FIFO must not hang the open.
    const file = await open(path.join(dir, BITFIELD_FILE), O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    try {
      const stats = await file.stat();
      if (!stats.isFile() || stats.size !== Math.ceil(pieceCount / 8)) return undefined;
      return new Uint8Array(await file.readFile());
    } finally {
      await file.close();
    }
  } catch {
    return undefined;
  }
}

/** Replaces the saved bits as a whole; a planted link is never written through. */
export async function writeBitfield(dir: string, bits: Uint8Array): Promise<void> {
  const target = path.join(dir, BITFIELD_FILE);
  const file = await open(`${target}.tmp`, O_WRONLY | O_CREAT | O_TRUNC | O_NOFOLLOW);
  try {
    await file.writeFile(bits);
  } finally {
    await file.close();
  }
  await rename(`${target}.tmp`, target);
}
