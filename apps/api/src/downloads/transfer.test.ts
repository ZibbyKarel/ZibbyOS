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
import { type TransferOptions, transfer } from "./transfer";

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
    const calls = { part: [] as (string | null)[], resume: [] as boolean[], bytes: 0 };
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
      onPart: (p) => calls.part.push(p),
      onBytes: (n) => (calls.bytes = n),
      onSize: () => undefined,
      onResume: (worked) => calls.resume.push(worked),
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
