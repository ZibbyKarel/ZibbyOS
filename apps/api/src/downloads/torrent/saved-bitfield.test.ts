import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readBitfield, writeBitfield } from "./saved-bitfield";

describe("saved bitfield", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "bitfield-"));
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  const bits = new Uint8Array([0b10100000, 0x01]);

  it("reads back what it wrote", async () => {
    await writeBitfield(dir, bits);
    await expect(readBitfield(dir, 9)).resolves.toEqual(bits);
  });

  it("ignores a bitfield of another length", async () => {
    await writeBitfield(dir, bits);
    await expect(readBitfield(dir, 17)).resolves.toBeUndefined();
  });

  it("ignores a missing file, a folder and a symlink", async () => {
    await expect(readBitfield(dir, 9)).resolves.toBeUndefined();
    await mkdir(path.join(dir, "bitfield"));
    await expect(readBitfield(dir, 9)).resolves.toBeUndefined();
    await rm(path.join(dir, "bitfield"), { recursive: true });
    await writeFile(path.join(dir, "outside"), bits);
    await symlink(path.join(dir, "outside"), path.join(dir, "bitfield"));
    await expect(readBitfield(dir, 9)).resolves.toBeUndefined();
  });

  it("does not write through a planted link", async () => {
    await writeFile(path.join(dir, "outside"), "keep");
    await symlink(path.join(dir, "outside"), path.join(dir, "bitfield.tmp"));
    await expect(writeBitfield(dir, bits)).rejects.toThrow();
    await expect(readFile(path.join(dir, "outside"), "utf8")).resolves.toBe("keep");
  });
});
