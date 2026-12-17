import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DownloadHttp, TransportResponse } from "./download-http";
import { QUARANTINE_ATTRIBUTE, quarantineFile, quarantineValue } from "./quarantine";
import { type TransferOptions, transfer } from "./transfer";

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
  afterEach(() => rm(root, { recursive: true, force: true }));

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
