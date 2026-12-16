import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { DownloadBatch, DownloadItem } from "@zibby/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeWebshare } from "../../test/fake-webshare";
import { fakeSystemConfigStore } from "../system/system-config.fixture";
import * as instanceRole from "../shared/instance-role";
import { DownloadEventsService } from "./download-events.service";
import { DownloadHttp } from "./download-http";
import {
  DEFAULT_DOWNLOADS_OPTIONS,
  type DownloadsOptions,
  DownloadsService,
} from "./downloads.service";
import { DownloadsStore } from "./downloads.store";
import type { DownloadProvider } from "./providers/provider";
import { WebshareProvider } from "./providers/webshare.provider";

class FastWebshare extends WebshareProvider {
  override readonly capabilities = {
    anonymous: { maxParallel: 2, resumable: false },
    transferHosts: [/^free\.\d+\.dl\.(webshare|wsfiles)\.cz$/],
    slotReleaseMs: 60,
  };
}

/** A second hoster with resume and more slots, served by the same fake server. */
const otherProvider = (fake: FakeWebshare): DownloadProvider => ({
  id: "other",
  name: "Other",
  capabilities: {
    anonymous: { maxParallel: 5, resumable: true },
    transferHosts: [/^cdn\.other\.example$/],
    slotReleaseMs: 0,
  },
  matches: (url) => url.hostname === "other.example",
  probe: async (url) => {
    const file = fake.files.get(url.split("/").pop() ?? "");
    if (!file) throw new Error("no such file");
    return { kind: "file", name: file.name, size: file.body.length };
  },
  resolve: async (url) =>
    url.endsWith("captcha")
      ? { kind: "needs-operator", reason: "captcha", message: "solve the captcha" }
      : {
          kind: "ready",
          url: `https://cdn.other.example/${url.split("/").pop()}`,
          headers: {},
          resumable: true,
        },
});

describe("DownloadsService", () => {
  let root: string;
  let home: string;
  let dir: string;
  let fake: FakeWebshare;
  const services: DownloadsService[] = [];

  beforeEach(async () => {
    root = await realpath(await mkdtemp(path.join(os.tmpdir(), "dl-service-")));
    home = path.join(root, "home");
    dir = path.join(home, "Downloads");
    await mkdir(dir, { recursive: true });
    fake = await new FakeWebshare().listen();
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await Promise.all(services.splice(0).map((s) => s.onModuleDestroy()));
    await fake.close();
    await rm(root, { recursive: true, force: true });
  });

  async function boot(max = 3, options: Partial<DownloadsOptions> = {}) {
    const config = fakeSystemConfigStore({ maxConcurrentDownloads: max });
    const http = new DownloadHttp(fake.transport);
    const events = new DownloadEventsService();
    const service = new DownloadsService(
      new DownloadsStore(path.join(root, "state")),
      config,
      events,
      http,
      [new FastWebshare(http), otherProvider(fake)],
      {
        ...DEFAULT_DOWNLOADS_OPTIONS,
        home,
        freeBytes: async () => 1e12,
        retryBackoffMs: [],
        ...options,
      },
    );
    await service.onApplicationBootstrap();
    services.push(service);
    return { service, config, events };
  }

  const other = (id: string, transfer: "ok" | "hold" = "ok") => {
    fake.add(id, { transfer });
    return `https://other.example/${id}`;
  };
  async function startAll(service: DownloadsService, urls: string[]): Promise<string> {
    const batch = await service.create({ urls });
    await service.start(batch.id, {});
    return batch.id;
  }
  const states = async (service: DownloadsService, id: string) =>
    (await service.get(id)).items.map((i) => i.state);
  const first = async (service: DownloadsService, id: string) =>
    (await service.get(id)).items[0] as DownloadItem;
  const until = <T>(check: () => Promise<T> | T) =>
    vi.waitFor(check, { timeout: 5_000, interval: 10 });
  const untilStates = (service: DownloadsService, id: string, expected: string[]) =>
    until(async () => expect(await states(service, id)).toEqual(expected));
  const settle = () => new Promise((resolve) => setTimeout(resolve, 80));
  const onDisk = async (id: string) =>
    JSON.parse(await readFile(path.join(root, "state", `${id}.json`), "utf8")) as DownloadBatch;

  describe("proposals", () => {
    it("never start by themselves: not on create, config change, restart or retry", async () => {
      const { service, config } = await boot();
      const { id, items } = await service.create({ urls: [fake.add("a"), fake.add("b")] });
      expect(items.map((i) => [i.state, i.acceptedAt])).toEqual([
        ["proposed", null],
        ["proposed", null],
      ]);
      await config.write({ ...config.current(), maxConcurrentDownloads: 9 });
      for (const op of ["retryItem", "resumeItem", "pauseItem"] as const)
        await expect(service[op](id, "1")).rejects.toThrow(/Not possible/);
      // A cancelled proposal cannot come back through retry either.
      await service.cancelItem(id, "2");
      await expect(service.retryItem(id, "2")).rejects.toThrow(/Not possible/);
      await service.onModuleDestroy();
      const again = await boot();
      await settle();
      expect(await states(again.service, id)).toEqual(["proposed", "cancelled"]);
      expect(fake.log).toEqual(["file_info", "file_info"]);
    });

    it("a state file claiming an unaccepted item is queued reads back as a proposal", async () => {
      const { service } = await boot();
      const { id } = await service.create({ urls: [fake.add("a")] });
      await service.onModuleDestroy();
      const batch = await onDisk(id);
      (batch.items[0] as DownloadItem).state = "queued";
      await writeFile(path.join(root, "state", `${id}.json`), JSON.stringify(batch));
      const again = await boot();
      await settle();
      expect(await states(again.service, id)).toEqual(["proposed"]);
      expect(fake.count("get a")).toBe(0);
    });

    it("starts only the selected items, into an overridden folder", async () => {
      const { service } = await boot();
      const { id } = await service.create({ urls: [fake.add("a"), fake.add("b")] });
      await service.start(id, { itemIds: ["2"], destination: "~/Movies" });
      await untilStates(service, id, ["proposed", "done"]);
      expect(await readdir(path.join(home, "Movies"))).toEqual(["b.bin"]);
      await expect(service.start(id, { itemIds: ["2"] })).rejects.toThrow(/Only proposed/);
      await expect(service.start(id, { destination: "~/Other" })).rejects.toThrow(
        /folder is fixed/,
      );
      await service.start(id, {});
      await untilStates(service, id, ["done", "done"]);
    });

    it("refuses unsupported links and folders outside home", async () => {
      const { service } = await boot();
      await expect(service.create({ urls: ["https://evil.example/x"] })).rejects.toThrow(
        /No download provider/,
      );
      await expect(service.create({ urls: [fake.add("a")], destination: "/etc" })).rejects.toThrow(
        /Folder not allowed/,
      );
      const { id } = await service.create({ urls: [fake.add("a")] });
      await symlink(root, path.join(home, "out"));
      await expect(service.start(id, { destination: "~/out/x" })).rejects.toThrow(
        /Folder not allowed/,
      );
      expect(await states(service, id)).toEqual(["proposed"]);
    });

    it("shows dead and password-protected links as failed", async () => {
      const { service } = await boot();
      const batch = await service.create({
        urls: [fake.add("p", { info: { password: "1" } }), "https://webshare.cz/file/gone/"],
      });
      expect(batch.items.map((i) => [i.state, i.error?.reason])).toEqual([
        ["failed", "password-protected"],
        ["failed", "not-found"],
      ]);
      await expect(service.start(batch.id, {})).rejects.toThrow(/Only proposed/);
    });
  });

  describe("limits", () => {
    it("keeps the provider cap beneath the global one and works the queue off", async () => {
      const { service } = await boot(5);
      const urls = ["a", "b", "c", "d"].map((n) => fake.add(n, { transfer: "hold" }));
      const id = await startAll(service, urls);
      await untilStates(service, id, ["downloading", "downloading", "queued", "queued"]);
      await settle();
      expect(fake.count("file_link")).toBe(2);
      for (const n of ["a", "b", "c", "d"]) {
        await until(() => expect(fake.count(`get ${n}`)).toBe(1));
        await settle();
        fake.release(n);
      }
      await untilStates(service, id, ["done", "done", "done", "done"]);
      expect(fake.peak).toBe(2);
    });

    it("the global cap spans providers, and a change takes effect live", async () => {
      const { service, config } = await boot(2);
      const id = await startAll(service, [
        fake.add("a", { transfer: "hold" }),
        other("b", "hold"),
        other("c", "hold"),
        other("d", "hold"),
      ]);
      await untilStates(service, id, ["downloading", "downloading", "queued", "queued"]);
      const limit = (n: number) => config.write({ ...config.current(), maxConcurrentDownloads: n });
      await limit(3);
      await untilStates(service, id, ["downloading", "downloading", "downloading", "queued"]);
      // Lowering it kills nothing, it only holds back the next start.
      await limit(1);
      await settle();
      expect(fake.running).toBe(3);
      fake.release("a");
      fake.release("b");
      await untilStates(service, id, ["done", "done", "downloading", "queued"]);
      await settle();
      expect(await states(service, id)).toEqual(["done", "done", "downloading", "queued"]);
      fake.release("c");
      await untilStates(service, id, ["done", "done", "done", "downloading"]);
    });

    it("waits out the hoster's slot release after one of our transfers ends", async () => {
      fake.releaseDelayMs = 40;
      const { service } = await boot(5);
      const id = await startAll(service, [fake.add("a"), fake.add("b"), fake.add("c")]);
      await untilStates(service, id, ["done", "done", "done"]);
      // Three links for three files: nobody ran into "no free slot".
      expect(fake.count("file_link")).toBe(3);
    });
  });

  describe("no free slot (FATAL_5)", () => {
    it("uses 30, 60, 120, 300 s by default", () => {
      expect(DEFAULT_DOWNLOADS_OPTIONS.slotBackoffMs).toEqual([30_000, 60_000, 120_000, 300_000]);
    });

    it("backs off step by step while another program holds the slots", async () => {
      fake.foreignSlots = 2;
      const { service } = await boot(3, { slotBackoffMs: [100, 200, 60_000] });
      const id = await startAll(service, [fake.add("a")]);
      const waits: number[] = [];
      for (let n = 1; n <= 3; n++) {
        await until(async () => {
          const item = await first(service, id);
          expect(fake.count("file_link")).toBe(n);
          expect(item.state).toBe("waiting");
        });
        const item = await first(service, id);
        expect(item.wait?.reason).toBe("slots");
        waits.push(Date.parse(item.wait?.until ?? "") - Date.parse(item.updatedAt));
      }
      for (const [i, step] of [100, 200, 60_000].entries())
        expect(Math.abs((waits[i] ?? 0) - step)).toBeLessThan(30);
      expect((await first(service, id)).retries).toBe(0);
    });

    it("recovers once the slots are free", async () => {
      fake.foreignSlots = 2;
      const { service } = await boot(3, { slotBackoffMs: [50] });
      const id = await startAll(service, [fake.add("a")]);
      await untilStates(service, id, ["waiting"]);
      fake.foreignSlots = 0;
      await untilStates(service, id, ["done"]);
    });

    it("retries shortly after our own transfer ends instead of sitting the wait out", async () => {
      fake.foreignSlots = 1;
      const { service } = await boot(3, { slotBackoffMs: [60_000], slotRecheckMs: 60_000 });
      const id = await startAll(service, [fake.add("a", { transfer: "hold" })]);
      await untilStates(service, id, ["downloading"]);
      await until(() => expect(fake.running).toBe(1));
      const second = await startAll(service, [fake.add("b")]);
      await untilStates(service, second, ["waiting"]);
      fake.release("a");
      await untilStates(service, second, ["done"]);
    });
  });

  describe("bad transfers", () => {
    it.each([
      ["redirect", "bad-response"],
      ["html", "bad-response"],
      ["wrong-size", "size-mismatch"],
      ["cut", "network"],
    ] as const)("%s fails as %s and leaves nothing behind", async (mode, reason) => {
      const { service } = await boot();
      const id = await startAll(service, [fake.add("a", { transfer: mode })]);
      await untilStates(service, id, ["failed"]);
      expect((await first(service, id)).error?.reason).toBe(reason);
      expect(await readdir(dir)).toEqual([]);
    });

    it("retries by itself with a fresh link from byte 0, then gives up", async () => {
      const { service } = await boot(3, { retryBackoffMs: [20, 20] });
      const id = await startAll(service, [fake.add("a", { transfer: "cut" })]);
      await untilStates(service, id, ["failed"]);
      expect(fake.count("file_link")).toBe(3);
      expect(fake.ranges).toEqual([undefined, undefined, undefined]);
    });

    it("refuses a transfer link to another host without connecting", async () => {
      const { service } = await boot();
      const urls = [
        "https://evil.example/a",
        "http://free.1.dl.wsfiles.cz/b",
        "https://10.0.0.1/c",
      ];
      const id = await startAll(
        service,
        urls.map((link, i) => fake.add(`x${i}`, { link })),
      );
      await untilStates(service, id, ["failed", "failed", "failed"]);
      for (const item of (await service.get(id)).items)
        expect(item.error?.reason).toBe("host-not-allowed");
      expect(fake.log.filter((l) => l.startsWith("get"))).toEqual([]);
    });

    it("stops when the file changed since the proposal or the disk is too full", async () => {
      const { service } = await boot();
      const batch = await service.create({ urls: [fake.add("a")] });
      fake.add("a", { body: Buffer.alloc(5) });
      await service.start(batch.id, {});
      await untilStates(service, batch.id, ["failed"]);
      expect((await first(service, batch.id)).error?.reason).toBe("file-changed");

      const full = await boot(3, { freeBytes: async () => 1_000 });
      const id = await startAll(full.service, [fake.add("b")]);
      await untilStates(full.service, id, ["failed"]);
      expect((await first(full.service, id)).error?.reason).toBe("no-space");
      expect(fake.count("get b")).toBe(0);
    });
  });

  describe("files", () => {
    it("never overwrites: same names get a suffix, also in parallel", async () => {
      await writeFile(path.join(dir, "film.mkv"), "mine");
      const { service } = await boot();
      const file = (id: string) => fake.add(id, { name: "film.mkv", body: Buffer.alloc(9, id) });
      const id = await startAll(service, [file("a"), file("b")]);
      await untilStates(service, id, ["done", "done"]);
      expect((await readdir(dir)).sort()).toEqual(["film (1).mkv", "film (2).mkv", "film.mkv"]);
      expect(await readFile(path.join(dir, "film.mkv"), "utf8")).toBe("mine");
      for (const [i, letter] of ["a", "b"].entries()) {
        const { path: saved } = (await service.get(id)).items[i] as DownloadItem;
        expect(await readFile(saved ?? "", "utf8")).toBe(letter.repeat(9));
      }
    });

    it("a hostile remote name stays inside the folder and visible", async () => {
      const { service } = await boot();
      const id = await startAll(service, [
        fake.add("a", { name: "../../../evil.sh" }),
        fake.add("b", { name: ".bashrc" }),
      ]);
      await untilStates(service, id, ["done", "done"]);
      expect((await readdir(dir)).sort()).toEqual(["_._._evil.sh", "bashrc"]);
      expect(await readdir(home)).toEqual(["Downloads"]);
    });

    it("does not follow a folder swapped for a link after the start", async () => {
      fake.foreignSlots = 2;
      const { service } = await boot(3, { slotBackoffMs: [150] });
      const id = await startAll(service, [fake.add("a")]);
      await untilStates(service, id, ["waiting"]);
      await rm(dir, { recursive: true });
      await symlink(root, dir);
      fake.foreignSlots = 0;
      await untilStates(service, id, ["failed"]);
      expect((await first(service, id)).error?.reason).toBe("destination-denied");
      expect(await readdir(root)).toEqual(["home", "state"]);
    });
  });

  describe("pause, cancel, retry", () => {
    it("pauses and resumes; a non-resumable file starts over", async () => {
      const { service } = await boot();
      const id = await startAll(service, [fake.add("a", { transfer: "hold" })]);
      await until(async () => expect((await first(service, id)).receivedBytes).toBeGreaterThan(0));
      const paused = await service.pauseItem(id, "1");
      expect(paused).toMatchObject({ state: "paused", receivedBytes: 0, partPath: null });
      expect(await readdir(dir)).toEqual([]);
      await settle();
      expect(await states(service, id)).toEqual(["paused"]);
      fake.add("a");
      await service.resumeItem(id, "1");
      await untilStates(service, id, ["done"]);
      expect(fake.ranges).toEqual([undefined, undefined]);
    });

    it("a resumable file continues where it stopped", async () => {
      const { service } = await boot();
      const id = await startAll(service, [other("a", "hold")]);
      await until(async () => expect((await first(service, id)).receivedBytes).toBe(32_000));
      await service.pauseItem(id, "1");
      expect(await readdir(dir)).toEqual(["a.bin.part"]);
      fake.add("a");
      await service.resumeItem(id, "1");
      await untilStates(service, id, ["done"]);
      expect(fake.ranges[1]).toMatch(/^bytes=[1-9]\d*-$/);
      expect(await readFile(path.join(dir, "a.bin"))).toEqual(fake.files.get("a")?.body);
    });

    it("cancels running, queued and waiting items and frees the slot", async () => {
      const { service } = await boot(1);
      const id = await startAll(service, [
        fake.add("a", { transfer: "hold" }),
        fake.add("b", { transfer: "hold" }),
      ]);
      await untilStates(service, id, ["downloading", "queued"]);
      await service.cancelItem(id, "1");
      await untilStates(service, id, ["cancelled", "downloading"]);
      await service.cancelBatch(id);
      expect(await states(service, id)).toEqual(["cancelled", "cancelled"]);
      expect(await readdir(dir)).toEqual([]);
      await expect(service.cancelBatch(id)).rejects.toThrow(/Nothing left/);
    });

    it("retries a failed and a cancelled item", async () => {
      const { service } = await boot();
      const id = await startAll(service, [fake.add("a", { transfer: "redirect" })]);
      await untilStates(service, id, ["failed"]);
      fake.add("a");
      await service.retryItem(id, "1");
      await untilStates(service, id, ["done"]);
      expect((await first(service, id)).error).toBeNull();
      await expect(service.retryItem(id, "1")).rejects.toThrow(/Not possible/);
    });

    it("parks an item that needs the operator", async () => {
      const { service } = await boot();
      const id = await startAll(service, [other("captcha")]);
      await untilStates(service, id, ["needs-operator"]);
      expect((await first(service, id)).error?.reason).toBe("captcha");
      await service.retryItem(id, "1");
    });
  });

  describe("restart", () => {
    it("a shutdown flushes interrupted items as queued; the next boot finishes them", async () => {
      const { service } = await boot();
      const id = await startAll(service, [fake.add("a", { transfer: "hold" }), other("b", "hold")]);
      await until(async () => {
        for (const item of (await service.get(id)).items)
          expect(item.receivedBytes).toBeGreaterThan(0);
      });
      await service.onModuleDestroy();
      expect((await onDisk(id)).items.map((i) => i.state)).toEqual(["queued", "queued"]);
      // Only the resumable one keeps its part.
      expect(await readdir(dir)).toEqual(["b.bin.part"]);
      fake.add("a");
      fake.add("b");
      const again = await boot();
      await untilStates(again.service, id, ["done", "done"]);
      expect((await readdir(dir)).sort()).toEqual(["a.bin", "b.bin"]);
      expect(fake.ranges.filter((r) => r !== undefined)).toHaveLength(1);
    });

    it("after a hard kill a downloading item is queued again from byte 0", async () => {
      const { service } = await boot();
      const { id } = await service.create({ urls: [fake.add("a")] });
      await service.onModuleDestroy();
      const part = path.join(dir, "a.bin.part");
      await writeFile(part, "left over");
      const batch = await onDisk(id);
      Object.assign(batch.items[0] as DownloadItem, {
        state: "downloading",
        acceptedAt: batch.createdAt,
        receivedBytes: 9,
        partPath: part,
      });
      await writeFile(path.join(root, "state", `${id}.json`), JSON.stringify(batch));
      const again = await boot();
      await untilStates(again.service, id, ["done"]);
      expect(await readdir(dir)).toEqual(["a.bin"]);
      expect(fake.ranges).toEqual([undefined]);
    });

    it("a secondary instance reads the files but runs and changes nothing", async () => {
      const { service } = await boot();
      const { id } = await service.create({ urls: [fake.add("a")] });
      vi.spyOn(instanceRole, "isPrimaryInstance").mockReturnValue(false);
      const secondary = await boot();
      expect(await states(secondary.service, id)).toEqual(["proposed"]);
      await expect(secondary.service.start(id, {})).rejects.toThrow(/primary/);
    });
  });

  it("announces progress about once a second, state changes at once", async () => {
    const { service, events } = await boot();
    const { id } = await service.create({ urls: [fake.add("a")] });
    const seen: string[] = [];
    events.onChange((batchId) => seen.push(batchId));
    await service.start(id, {});
    await untilStates(service, id, ["done"]);
    await settle();
    // queued, resolving, downloading, done: the chunks in between stay silent.
    expect(seen).toEqual([id, id, id, id]);
  });
});
