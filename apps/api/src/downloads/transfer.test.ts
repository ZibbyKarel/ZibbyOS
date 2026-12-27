import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DownloadHttp, TransportResponse } from "./download-http";
import { QUARANTINE_ATTRIBUTE, quarantineFile, quarantineValue } from "./quarantine";
import { ResumeRejectedError, type TransferOptions, removePart, transfer } from "./transfer";

/** Lets a test act right after the final name was taken, or make the rename fail. */
const hooks = vi.hoisted(() => ({
  afterPlaceholder: undefined as (() => Promise<void>) | undefined,
  rename: undefined as ((from: string, to: string) => Promise<void>) | undefined,
}));
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...real,
    open: async (...args: Parameters<typeof real.open>) => {
      const handle = await real.open(...args);
      if (args[1] === "wx" && !String(args[0]).endsWith(".part")) await hooks.afterPlaceholder?.();
      return handle;
    },
    rename: (from: string, to: string) =>
      hooks.rename ? hooks.rename(from, to) : real.rename(from, to),
  };
});

const BODY = Buffer.from("0123456789abcdefghij");

describe("transfer", () => {
  let root: string;
  let home: string;
  let folder: string;

  beforeEach(async () => {
    root = await realpath(await mkdtemp(path.join(os.tmpdir(), "dl-transfer-")));
    home = path.join(root, "home");
    folder = path.join(home, "Downloads");
    await mkdir(folder, { recursive: true });
  });
  afterEach(async () => {
    hooks.afterPlaceholder = undefined;
    hooks.rename = undefined;
    await rm(root, { recursive: true, force: true });
  });

  /** The download folder is replaced by a link to `outside`; the real folder moves aside. */
  async function swapForLink(outside: string): Promise<void> {
    await rename(folder, `${folder}-real`);
    await symlink(outside, folder);
  }

  const reply = (
    status: number,
    body: Buffer,
    headers: Record<string, string> = {},
    before?: () => Promise<void>,
  ): TransportResponse => ({
    status,
    headers: { "content-length": String(body.length), ...headers },
    body: Readable.from(
      (async function* () {
        await before?.();
        yield body;
      })(),
    ),
  });

  function options(
    respond: (headers: Record<string, string>) => TransportResponse | Promise<TransportResponse>,
    over: Partial<TransferOptions> = {},
  ) {
    const calls = {
      part: [] as (string | null)[],
      etag: [] as (string | undefined)[],
      resume: [] as boolean[],
      restart: [] as [string, boolean][],
      bytes: 0,
    };
    const o: TransferOptions = {
      http: {
        get: async (_url: string, req: { headers?: Record<string, string> }) =>
          respond(req.headers ?? {}),
      } as unknown as DownloadHttp,
      url: "https://cdn.example/file",
      headers: {},
      hosts: [/./],
      resumable: true,
      size: BODY.length,
      folder,
      home,
      name: "file.bin",
      partPath: null,
      freeBytes: async () => 1e12,
      reservedBytes: 0,
      signal: new AbortController().signal,
      quarantine: async () => undefined,
      onPart: (p, etag) => {
        calls.part.push(p);
        if (p !== null) calls.etag.push(etag);
      },
      onBytes: (n) => (calls.bytes = n),
      onSize: () => undefined,
      onResume: (worked) => calls.resume.push(worked),
      onRestart: (reason, attempted) => calls.restart.push([reason, attempted]),
      ...over,
    };
    return { o, calls };
  }

  it("saves the file under its name and marks it as downloaded from the internet", async () => {
    const quarantine = vi.fn(async () => undefined);
    const { o } = options(() => reply(200, BODY), { quarantine });
    const result = await transfer(o);
    expect(result).toEqual({ path: path.join(folder, "file.bin"), size: BODY.length });
    expect(await readFile(result.path)).toEqual(BODY);
    expect(await readdir(folder)).toEqual(["file.bin"]);
    expect(quarantine).toHaveBeenCalledWith(result.path);
  });

  it("keeps the download when marking it fails", async () => {
    const { o } = options(() => reply(200, BODY), {
      quarantine: async () => {
        throw new Error("xattr: no such tool");
      },
    });
    const result = await transfer(o);
    expect(await readFile(result.path)).toEqual(BODY);
  });

  describe("a folder swapped for a link", () => {
    it("is refused before the part is created, leaving nothing in the link target", async () => {
      const outside = path.join(root, "outside");
      await mkdir(outside);
      const { o } = options(async () => {
        await swapForLink(outside);
        return reply(200, BODY);
      });
      await expect(transfer(o)).rejects.toMatchObject({ reason: "destination-denied" });
      expect(await readdir(outside)).toEqual([]);
    });

    it("is refused at the end, before anything is published", async () => {
      const { o } = options(() =>
        reply(200, BODY, {}, async () => {
          // The link points at the very folder that holds the part: only its path is wrong.
          await rename(folder, `${folder}-real`);
          await symlink(`${folder}-real`, folder);
        }),
      );
      await expect(transfer(o)).rejects.toMatchObject({ reason: "destination-denied" });
      expect(await readdir(`${folder}-real`)).toEqual(["file.bin.part"]);
    });

    it("is caught right after the final name was taken: nothing is moved, a stranger's file stays", async () => {
      const outside = path.join(root, "outside");
      await mkdir(outside);
      await writeFile(path.join(outside, "file.bin"), "not ours");
      hooks.afterPlaceholder = async () => {
        hooks.afterPlaceholder = undefined;
        await swapForLink(outside);
      };
      const { o } = options(() => reply(200, BODY));
      await expect(transfer(o)).rejects.toMatchObject({ reason: "destination-denied" });
      expect(await readdir(outside)).toEqual(["file.bin"]);
      expect(await readFile(path.join(outside, "file.bin"), "utf8")).toBe("not ours");
    });
  });

  describe("a slow drip", () => {
    const drip = (): TransportResponse => ({
      status: 200,
      headers: { "content-length": String(BODY.length) },
      body: Readable.from(
        (async function* () {
          for (let i = 0; i < BODY.length; i++) {
            await new Promise((resolve) => setTimeout(resolve, 10));
            yield BODY.subarray(i, i + 1);
          }
        })(),
      ),
    });

    it("ends a transfer under the minimum speed, to be retried", async () => {
      const { o } = options(drip, { minSpeed: { bytes: 1000, windowMs: 50 } });
      await expect(transfer(o)).rejects.toMatchObject({ reason: "network", retryable: true });
    });

    it("lets a transfer above the minimum speed finish", async () => {
      const { o } = options(drip, { minSpeed: { bytes: 1, windowMs: 100 } });
      await expect(transfer(o)).resolves.toMatchObject({ size: BODY.length });
    });
  });

  describe("resuming a partial file", () => {
    const HEAD = BODY.subarray(0, 8);
    const TAIL = BODY.subarray(8);
    const partial = async () => {
      const partPath = path.join(folder, "file.bin.part");
      await writeFile(partPath, HEAD);
      return partPath;
    };

    it("appends the tail of a 206 whose Content-Range matches", async () => {
      const partPath = await partial();
      const { o, calls } = options(
        (headers) => {
          expect(headers.range).toBe("bytes=8-");
          return reply(206, TAIL, { "content-range": `bytes 8-19/${BODY.length}` });
        },
        { partPath },
      );
      const result = await transfer(o);
      expect(await readFile(result.path)).toEqual(BODY);
      expect(calls.resume).toEqual([true]);
    });

    it.each([
      ["another start", "bytes 0-11/20"],
      ["another total", "bytes 8-19/99"],
      ["none", undefined],
    ])("drops the part and starts over when a 206 carries %s", async (_label, range) => {
      const partPath = await partial();
      const { o, calls } = options(
        () => reply(206, TAIL, range ? { "content-range": range } : {}),
        { partPath },
      );
      await expect(transfer(o)).rejects.toMatchObject({
        reason: "bad-response",
        retryable: true,
        message: expect.stringContaining("could not be continued"),
      });
      expect(await readdir(folder)).toEqual([]);
      expect(calls.resume).toEqual([false]);
      expect(calls.part.at(-1)).toBeNull();
    });

    it.each([['"v1"'], [undefined]])(
      "asks for the same version with If-Range when the part has etag %s",
      async (etag) => {
        const partPath = await partial();
        const { o } = options(
          (headers) => {
            expect(headers.range).toBe("bytes=8-");
            expect(headers["if-range"]).toBe(etag);
            return reply(206, TAIL, { "content-range": `bytes 8-19/${BODY.length}` });
          },
          { partPath, ...(etag ? { etag } : {}) },
        );
        await transfer(o);
      },
    );

    it("drops the part when a 206 carries another version", async () => {
      const partPath = await partial();
      const { o } = options(
        () => reply(206, TAIL, { "content-range": `bytes 8-19/${BODY.length}`, etag: '"v2"' }),
        { partPath, etag: '"v1"' },
      );
      await expect(transfer(o)).rejects.toBeInstanceOf(ResumeRejectedError);
      expect(await readdir(folder)).toEqual([]);
    });

    it.each([
      ['"v1"', '"v1"'],
      ['W/"v1"', undefined],
    ])("remembers the etag %s of a new part as %s", async (header, stored) => {
      const { o, calls } = options(() => reply(200, BODY, { etag: header }));
      await transfer(o);
      expect(calls.etag).toEqual([stored]);
    });

    it("starts over from byte 0 when the server answers 200 instead of 206", async () => {
      const partPath = await partial();
      const { o, calls } = options(() => reply(200, BODY), { partPath });
      const result = await transfer(o);
      expect(await readFile(result.path)).toEqual(BODY);
      expect(await readdir(folder)).toEqual(["file.bin"]);
      expect(calls.resume).toEqual([false]);
    });

    it.each([503, 429])(
      "keeps the part and says nothing about resume on HTTP %i",
      async (status) => {
        const partPath = await partial();
        let ranged = false;
        const { o, calls } = options(
          (headers) => {
            ranged = headers.range !== undefined;
            return reply(status, Buffer.alloc(0));
          },
          { partPath },
        );
        const error: unknown = await transfer(o).catch((e: unknown) => e);
        expect(ranged).toBe(true);
        expect(error).toMatchObject({ retryable: true, reason: "bad-response" });
        expect(error).not.toBeInstanceOf(ResumeRejectedError);
        expect(calls.resume).toEqual([]);
        expect(calls.part).toEqual([]);
        expect(await readdir(folder)).toEqual(["file.bin.part"]);
      },
    );

    it("reports a restart when the server ignores the range", async () => {
      const partPath = await partial();
      const { o, calls } = options(() => reply(200, BODY), { partPath });
      await transfer(o);
      expect(calls.restart).toEqual([["range-ignored", true]]);
    });

    it("reports a restart when a part exists but the link is not resumable", async () => {
      const partPath = await partial();
      const { o, calls } = options(() => reply(200, BODY), { partPath, resumable: false });
      await transfer(o);
      expect(calls.restart).toEqual([["resume-unavailable", false]]);
    });

    it("reports no restart for a successful resume or a fresh download", async () => {
      const partPath = await partial();
      const resumed = options(
        () =>
          reply(206, BODY.subarray(HEAD.length), {
            "content-range": `bytes ${HEAD.length}-${BODY.length - 1}/${BODY.length}`,
          }),
        { partPath },
      );
      await transfer(resumed.o);
      expect(resumed.calls.restart).toEqual([]);
      const fresh = options(() => reply(200, BODY), { name: "fresh.bin" });
      await transfer(fresh.o);
      expect(fresh.calls.restart).toEqual([]);
    });

    it("never resumes a part outside the folder, or a file that is not smaller than announced", async () => {
      await mkdir(path.join(home, "elsewhere"));
      const strange = path.join(home, "elsewhere", "file.bin.part");
      await writeFile(strange, HEAD);
      const { o } = options(
        (headers) => {
          expect(headers.range).toBeUndefined();
          return reply(200, BODY);
        },
        { partPath: strange },
      );
      await transfer(o);
      const full = path.join(folder, "other.bin.part");
      await writeFile(full, BODY);
      const second = options(
        (headers) => {
          expect(headers.range).toBeUndefined();
          return reply(200, BODY);
        },
        { partPath: full, name: "other.bin" },
      );
      await transfer(second.o);
    });

    it("does not follow a part that was swapped for a link", async () => {
      const target = path.join(root, "victim.txt");
      await writeFile(target, "keep me");
      const partPath = path.join(folder, "file.bin.part");
      await symlink(target, partPath);
      const { o } = options(() => reply(200, BODY), { partPath });
      await transfer(o);
      expect(await readFile(target, "utf8")).toBe("keep me");
      expect(await readFile(path.join(folder, "file.bin"))).toEqual(BODY);
    });
  });

  describe("next to a torrent's staging folder", () => {
    const staging = async (name: string) => {
      const dir = path.join(folder, name);
      await mkdir(path.join(dir, "content"), { recursive: true });
      await writeFile(path.join(dir, "content", "a.bin"), "half");
      return dir;
    };

    it("removePart deletes a .torrent.part folder only when told it is a folder", async () => {
      const dir = await staging("x.torrent.part");
      await removePart(dir);
      expect(await readdir(dir)).toEqual(["content"]);
      await removePart(dir, { folder: true });
      expect(await readdir(folder)).toEqual([]);
    });

    it("removePart leaves any other folder alone", async () => {
      const dir = await staging("x.part");
      await removePart(dir);
      await removePart(dir, { folder: true });
      expect(await readdir(dir)).toEqual(["content"]);
    });

    it("removePart deletes a plain file called x.torrent.part", async () => {
      await writeFile(path.join(folder, "x.torrent.part"), "half");
      await removePart(path.join(folder, "x.torrent.part"));
      expect(await readdir(folder)).toEqual([]);
    });

    it("removePart removes a link, not what it points to", async () => {
      const outside = path.join(root, "outside");
      await mkdir(outside);
      await writeFile(path.join(outside, "keep"), "mine");
      await symlink(outside, path.join(folder, "x.torrent.part"));
      await removePart(path.join(folder, "x.torrent.part"), { folder: true });
      expect(await readdir(folder)).toEqual([]);
      expect(await readdir(outside)).toEqual(["keep"]);
    });

    it("a file whose recorded part is now a staging folder takes another part and leaves it", async () => {
      const partPath = await staging("x.torrent.part");
      const { o, calls } = options(() => reply(200, BODY), { name: "x.torrent", partPath });
      const result = await transfer(o);
      expect(calls.part).toEqual([null, path.join(folder, "x (1).torrent.part"), null]);
      expect(result.path).toBe(path.join(folder, "x.torrent"));
      expect(await readFile(result.path)).toEqual(BODY);
      expect(await readFile(path.join(partPath, "content", "a.bin"), "utf8")).toBe("half");
    });

    it("a file named x.torrent is saved and the staging folder is untouched", async () => {
      const dir = await staging("x.torrent.part");
      const { o } = options(() => reply(200, BODY), { name: "x.torrent" });
      const result = await transfer(o);
      // Only the part file needs another name; the final one is free.
      expect(result.path).toBe(path.join(folder, "x.torrent"));
      expect(await readFile(result.path)).toEqual(BODY);
      expect(await readFile(path.join(dir, "content", "a.bin"), "utf8")).toBe("half");
    });
  });

  describe("a failed rename", () => {
    it("takes the final name back and keeps the part", async () => {
      hooks.rename = async () => {
        throw Object.assign(new Error("no"), { code: "EACCES" });
      };
      const { o } = options(() => reply(200, BODY));
      await expect(transfer(o)).rejects.toMatchObject({ reason: "write-failed" });
      expect(await readdir(folder)).toEqual(["file.bin.part"]);
    });
  });

  describe("quarantine attribute", () => {
    it("is the value Gatekeeper reads", () => {
      expect(quarantineValue(1_700_000_000_000)).toBe("0081;6553f100;ZibbyOS;");
      expect(QUARANTINE_ATTRIBUTE).toBe("com.apple.quarantine");
    });

    it.runIf(process.platform === "darwin")("is set on a real file", async () => {
      const file = path.join(folder, "q.bin");
      await writeFile(file, "x");
      await quarantineFile(file);
      const { execFileSync } = await import("node:child_process");
      expect(
        execFileSync("/usr/bin/xattr", ["-p", QUARANTINE_ATTRIBUTE, file], { encoding: "utf8" }),
      ).toMatch(/^0081;[0-9a-f]+;ZibbyOS;/);
    });

    it.runIf(process.platform !== "darwin")("does nothing elsewhere", async () => {
      await expect(quarantineFile(path.join(folder, "none"))).resolves.toBeUndefined();
    });
  });
});
