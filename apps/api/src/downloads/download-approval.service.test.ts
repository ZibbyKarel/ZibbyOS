import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Approval, AutomationKey, DownloadBatch, DownloadSelection } from "@zibby/contracts";
import { AUTOMATION_KEYS, DOWNLOAD_APPROVAL_TTL_MS } from "@zibby/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SHA256SUMS_URL, directSite } from "../../test/fake-direct";
import { type FakeTorrent, FakeTorrentEngine, fakeTorrentFile } from "../../test/fake-torrent";
import { FakeWebshare } from "../../test/fake-webshare";
import type { ActivityLogService } from "../activity/activity-log.service";
import {
  ApprovalAlreadyDecidedError,
  ApprovalChoiceInvalidError,
  ApprovalNotAnswerableError,
} from "../approvals/approvals.errors";
import { ApprovalsService } from "../approvals/approvals.service";
import { ApprovalsStorageService } from "../approvals/approvals.storage.service";
import { AutonomyService } from "../autonomy/autonomy.service";
import { fakeSystemConfigStore } from "../system/system-config.fixture";
import { DownloadApprovalService } from "./download-approval.service";
import { DownloadEventsService } from "./download-events.service";
import { DownloadHttp } from "./download-http";
import { DownloadConflictError, DownloadInvalidError } from "./downloads.errors";
import {
  DEFAULT_DOWNLOADS_OPTIONS,
  type DownloadsOptions,
  DownloadsService,
} from "./downloads.service";
import { DownloadsStore } from "./downloads.store";
import { DirectProvider } from "./providers/direct.provider";
import type { DownloadProvider } from "./providers/provider";
import { TorrentProvider } from "./providers/torrent.provider";
import { WebshareProvider } from "./providers/webshare.provider";

/** The real approvals service and store with the real queue; only the hoster is fake. */
/** Runs after the real `createStaging`, to die there. */
const staging = vi.hoisted(() => ({ after: vi.fn(async () => {}) }));
vi.mock("./torrent/torrent-transfer", async (importOriginal) => {
  const real = await importOriginal<typeof import("./torrent/torrent-transfer")>();
  return {
    ...real,
    createStaging: async (...args: Parameters<typeof real.createStaging>) => {
      await real.createStaging(...args);
      await staging.after();
    },
  };
});

describe("download-batch approval", () => {
  let root: string;
  let home: string;
  let fake: FakeWebshare;
  let engine: FakeTorrentEngine;
  const record = vi.fn(async () => undefined);
  const stops: (() => Promise<void>)[] = [];

  beforeEach(async () => {
    root = await realpath(await mkdtemp(path.join(os.tmpdir(), "dl-approval-")));
    home = path.join(root, "home");
    await mkdir(home);
    fake = await new FakeWebshare().listen();
    engine = new FakeTorrentEngine();
    record.mockClear();
  });
  afterEach(async () => {
    vi.useRealTimers();
    await Promise.all(stops.splice(0).map((stop) => stop()));
    await fake.close();
    await rm(root, { recursive: true, force: true });
  });

  async function boot(extra: DownloadProvider[] = [], options: Partial<DownloadsOptions> = {}) {
    const http = new DownloadHttp(fake.transport);
    const events = new DownloadEventsService();
    const approvals = new ApprovalsService(
      new ApprovalsStorageService(path.join(root, "approvals")),
    );
    const downloads = new DownloadsService(
      new DownloadsStore(path.join(root, "state")),
      fakeSystemConfigStore({ maxConcurrentDownloads: 3 }),
      events,
      http,
      [new WebshareProvider(http), new TorrentProvider(engine), ...extra],
      {
        ...DEFAULT_DOWNLOADS_OPTIONS,
        home,
        freeBytes: async () => 1e12,
        sandboxed: () => true,
        ...options,
      },
      approvals,
      undefined,
      undefined,
      undefined,
      { record } as unknown as ActivityLogService,
      engine,
    );
    const activity = { record } as unknown as ActivityLogService;
    const runner = new DownloadApprovalService(downloads, approvals, activity, events);
    runner.onModuleInit();
    await downloads.onModuleInit();
    downloads.onApplicationBootstrap();
    await runner.onApplicationBootstrap();
    const stop = async () => {
      await runner.onModuleDestroy();
      await downloads.onModuleDestroy();
    };
    stops.push(stop);
    const approve = (batch: DownloadBatch, download?: DownloadSelection) =>
      approvals.approve(batch.approvalId ?? "", { download });
    return { downloads, approvals, runner, approve, stop };
  }

  const states = async (downloads: DownloadsService, id: string) =>
    (await downloads.get(id)).items.map((i) => [i.state, i.error?.reason ?? null]);
  const untilStates = (downloads: DownloadsService, id: string, expected: string[]) =>
    vi.waitFor(
      async () => expect((await states(downloads, id)).map(([s]) => s)).toEqual(expected),
      { timeout: 10_000, interval: 10 },
    );
  const gets = () => fake.log.filter((l) => l.startsWith("get")).length;

  describe("operator add (no approval wait)", () => {
    const missing = "https://webshare.cz/file/missing/";

    it("starts at once, behind what was added before, and leaves no pending approval", async () => {
      const { downloads, approvals, runner } = await boot();
      const first = await runner.add({ urls: [fake.add("a", { transfer: "hold" })] });
      const second = await runner.add({ urls: [fake.add("b", { transfer: "hold" })] });
      for (const batch of [first, second]) {
        expect(batch.startedAt).not.toBeNull();
        expect(batch.items.every((i) => i.acceptedAt !== null && i.state !== "proposed")).toBe(
          true,
        );
        expect(await approvals.get(batch.approvalId ?? "")).toMatchObject({
          status: "approved",
          runId: batch.id,
          kind: "download-batch",
        });
      }
      expect(
        (first.items[0]?.acceptedAt ?? "").localeCompare(second.items[0]?.acceptedAt ?? ""),
      ).toBeLessThanOrEqual(0);
      expect(await approvals.list("pending")).toEqual([]);
      expect(record).toHaveBeenCalledWith(
        expect.objectContaining({ summaryKey: "downloads.started", summaryParams: { count: 1 } }),
      );
      fake.release("a");
      fake.release("b");
      await untilStates(downloads, first.id, ["done"]);
    });

    it("names a magnet as unverified in the record, with its short hash", async () => {
      const { approvals, runner } = await boot();
      const magnet = `magnet:?xt=urn:btih:${"a".repeat(40)}&dn=Big+Film`;
      const batch = await runner.add({ urls: [magnet] });
      const { detail } = await approvals.get(batch.approvalId ?? "");
      expect(detail).toContain(
        "\nBig Film · unknown size · Torrent · name unverified, hash aaaaaaaa",
      );
    });

    it("names the tracker hosts of a magnet on a line of their own", async () => {
      const { downloads, approvals } = await boot();
      const magnet = `magnet:?xt=urn:btih:${"a".repeat(40)}&dn=Big+Film`;
      const batch = await downloads.propose(
        { urls: [`${magnet}&tr=udp://t.example:80&tr=https://b.example/a?data=x`] },
        "wf_1",
        "wf_1",
      );
      const { detail } = await approvals.get(batch.approvalId ?? "");
      expect(detail).toContain("\nTrackers: t.example:80, b.example:443\nBig Film · unknown size");
    });

    it("says how many tracker hosts the record does not list", async () => {
      const { downloads, approvals } = await boot();
      const blocked = Array.from({ length: 20 }, (_, i) => `&tr=udp://x${i}.local:80`).join("");
      const magnet = `magnet:?xt=urn:btih:${"a".repeat(40)}&dn=Big+Film${blocked}`;
      const batch = await downloads.propose(
        { urls: [`${magnet}&tr=udp://real.example:80`] },
        "wf_1",
        "wf_1",
      );
      const { detail } = await approvals.get(batch.approvalId ?? "");
      expect(detail).toContain("x19.local:80 … (1 more ignored, never contacted)\nBig Film");
    });

    it("names the host of a direct link in the record", async () => {
      const { approvals, runner } = await boot([
        new DirectProvider(new DownloadHttp(directSite().transport)),
      ]);
      const batch = await runner.add({ urls: [SHA256SUMS_URL] });
      const { detail } = await approvals.get(batch.approvalId ?? "");
      expect(detail).toContain("From cdimage.debian.org:\nSHA256SUMS · 302 B · HTTPS");
    });

    it("an operator-added batch survives a restart", async () => {
      const first = await boot();
      const batch = await first.runner.add({ urls: [fake.add("a", { transfer: "hold" })] });
      await first.stop();
      const second = await boot();
      const [item] = (await second.downloads.get(batch.id)).items;
      expect(item?.acceptedAt).not.toBeNull();
      expect(item?.error?.reason).not.toBe("start-failed");
      expect(item?.state).not.toBe("failed");
    });

    it("a crash after the batch was written, before its start, is started at the next boot", async () => {
      const first = await boot();
      const batch = await first.downloads.createBatch({ urls: [fake.add("a")] }, undefined, {
        approve: async (b) =>
          (
            await first.approvals.recordOperatorApproval({
              runId: b.id,
              kind: "download-batch",
              skill: "downloads",
              action: "downloads.start",
              risk: "medium",
              detail: "x",
            })
          ).id,
      });
      expect(batch).toMatchObject({ startedAt: null, expiresAt: null });
      expect(batch.approvalId).toBeTruthy();
      await first.stop();
      const second = await boot();
      await untilStates(second.downloads, batch.id, ["done"]);
    });

    it("a refused folder throws and leaves no approval record", async () => {
      const { downloads, approvals, runner } = await boot();
      await expect(
        runner.add({ urls: [fake.add("a")], destination: "relative/x" }),
      ).rejects.toBeInstanceOf(DownloadInvalidError);
      await expect(runner.add({ urls: ["https://example.com/x"] })).rejects.toBeInstanceOf(
        DownloadInvalidError,
      );
      expect(await approvals.list()).toEqual([]);
      expect(await downloads.list()).toEqual([]);
    });

    it("throws when none of the links can be downloaded, and leaves no approval record", async () => {
      const { downloads, approvals, runner } = await boot();
      await expect(runner.add({ urls: [missing] })).rejects.toBeInstanceOf(DownloadInvalidError);
      const [batch] = await downloads.list();
      expect(batch?.startedAt).toBeNull();
      expect(batch?.items.map((i) => [i.state, i.error?.reason])).toEqual([
        ["failed", "not-found"],
      ]);
      expect(batch?.approvalId).toBeNull();
      expect(await approvals.list()).toEqual([]);
      expect(gets()).toBe(0);
    });

    it("records one entry for a link that failed its lookup, so its row can link to it", async () => {
      const { runner } = await boot();
      const batch = await runner.add({ urls: [missing, fake.add("ok")] });
      const entries = record.mock.calls
        .map((c) => (c as unknown as [Record<string, unknown>])[0])
        .filter((e) => e.summaryKey === "downloads.itemFailed");
      expect(entries).toEqual([
        expect.objectContaining({
          refs: expect.objectContaining({ runRef: batch.id, itemId: "1", status: "failed" }),
          summaryParams: expect.objectContaining({ reason: "not-found" }),
        }),
      ]);
      // Also when nothing could be started: the failed rows still get their entries.
      record.mockClear();
      await expect(runner.add({ urls: [missing] })).rejects.toBeInstanceOf(DownloadInvalidError);
      expect(
        record.mock.calls.filter(
          (c) =>
            (c as unknown as [Record<string, unknown>])[0].summaryKey === "downloads.itemFailed",
        ),
      ).toHaveLength(1);
    });

    it("a failed start throws and cancels the batch", async () => {
      const { downloads, runner } = await boot();
      vi.spyOn(downloads, "start").mockRejectedValueOnce(new Error("boom"));
      await expect(runner.add({ urls: [fake.add("a")] })).rejects.toThrow("boom");
      const [batch] = await downloads.list();
      expect(batch?.items.map((i) => [i.state, i.error?.reason])).toEqual([
        ["cancelled", "start-failed"],
      ]);
      expect(record).toHaveBeenCalledWith(
        expect.objectContaining({ summaryKey: "downloads.startFailed" }),
      );
    });
  });

  describe("uploaded .torrent file", () => {
    const HASH = "b".repeat(40);
    const PACK: FakeTorrent = {
      name: "Pack",
      files: [
        { path: ["a.bin"], body: Buffer.from("0123456789") },
        { path: ["b.bin"], body: Buffer.from("abc") },
      ],
    };
    const inFolder = () => readdir(path.join(home, "in")).catch(() => []);
    const upload = (runner: DownloadApprovalService, torrent: Uint8Array) =>
      runner.addTorrent({ torrent, destination: "~/in" });

    it("downloads without asking the swarm for the metadata", async () => {
      const { downloads, approvals, runner } = await boot();
      engine.add(HASH, PACK);
      const file = fakeTorrentFile(HASH, PACK, { announce: "udp://127.0.0.1:80" });
      const batch = await upload(runner, file);
      expect(batch.items[0]?.url).toBe(
        `magnet:?xt=urn:btih:${HASH}&dn=Pack&tr=udp%3A%2F%2F127.0.0.1%3A80`,
      );
      expect((await approvals.get(batch.approvalId ?? "")).status).toBe("approved");
      await untilStates(downloads, batch.id, ["done"]);
      expect(engine.calls).toEqual([`download ${HASH}`]);
      expect(await inFolder()).toEqual(["Pack"]);
      expect(await readFile(path.join(home, "in/Pack/a.bin"), "utf8")).toBe("0123456789");
    });

    it("refuses a torrent an unfinished item already has, and takes a finished one again", async () => {
      const { downloads, runner } = await boot();
      engine.add(HASH, { ...PACK, download: "hold" });
      const file = fakeTorrentFile(HASH, PACK);
      const first = await upload(runner, file);
      await expect(upload(runner, file)).rejects.toBeInstanceOf(DownloadConflictError);
      expect(await downloads.list()).toHaveLength(1);
      engine.release(HASH);
      await untilStates(downloads, first.id, ["done"]);
      const again = await upload(runner, file);
      await untilStates(downloads, again.id, ["done"]);
      expect((await inFolder()).sort()).toEqual(["Pack", "Pack (1)"]);
    });

    it("takes a double click once", async () => {
      const { downloads, runner } = await boot();
      engine.add(HASH, PACK);
      const file = fakeTorrentFile(HASH, PACK);
      const both = await Promise.allSettled([upload(runner, file), upload(runner, file)]);
      expect(both.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
      expect(await downloads.list()).toHaveLength(1);
    });

    it.each([
      ["a private torrent", fakeTorrentFile(HASH, PACK, { isPrivate: true })],
      ["a layout over a limit", fakeTorrentFile(HASH, { name: "Empty", files: [] })],
      ["rubbish", Buffer.from("rubbish")],
      ["a negative length", Buffer.from("l-3:")],
    ])("refuses %s and leaves nothing", async (_name, file) => {
      const { downloads, approvals, runner } = await boot();
      await expect(upload(runner, file)).rejects.toBeInstanceOf(DownloadInvalidError);
      expect(await downloads.list()).toEqual([]);
      expect(await approvals.list()).toEqual([]);
      expect(await inFolder()).toEqual([]);
    });

    it("a failed start leaves no staging folder", async () => {
      const { downloads, runner } = await boot();
      vi.spyOn(downloads, "start").mockImplementationOnce(async () => {
        expect(await inFolder()).toEqual(["Pack.torrent.part"]);
        throw new Error("boom");
      });
      await expect(upload(runner, fakeTorrentFile(HASH, PACK))).rejects.toThrow("boom");
      expect(await inFolder()).toEqual([]);
    });

    it("a cancel while the file goes into staging leaves no staging folder", async () => {
      const { downloads, runner } = await boot();
      const seed = downloads.seedTorrent.bind(downloads);
      vi.spyOn(downloads, "seedTorrent").mockImplementationOnce(async (...args) => {
        const seeding = seed(...args);
        seeding.catch(() => {}); // it may reject before the cancel returns; the caller gets it below
        await downloads.cancelBatch(args[0]);
        return seeding;
      });
      const batch = await upload(runner, fakeTorrentFile(HASH, PACK));
      expect(batch.items.map((i) => [i.state, i.partPath])).toEqual([["cancelled", null]]);
      expect(await inFolder()).toEqual([]);
    });

    const uploadSome = (runner: DownloadApprovalService, selectedFiles: number[]) =>
      runner.addTorrent({
        torrent: fakeTorrentFile(HASH, PACK),
        destination: "~/in",
        selectedFiles,
      });

    it("downloads only the selected files", async () => {
      const { downloads, runner } = await boot();
      engine.add(HASH, PACK);
      const batch = await uploadSome(runner, [1]);
      await untilStates(downloads, batch.id, ["done"]);
      expect((await downloads.get(batch.id)).items[0]).toMatchObject({
        size: 3,
        fileCount: 1,
        selectedFiles: [1],
      });
      expect(await readdir(path.join(home, "in/Pack"))).toEqual(["b.bin"]);
    });

    it("resumes with the stored selection", async () => {
      const first = await boot();
      engine.add(HASH, PACK);
      const reached = new Promise<void>((resolve) =>
        vi.spyOn(first.downloads, "start").mockImplementationOnce(() => {
          resolve();
          return new Promise(() => {});
        }),
      );
      void uploadSome(first.runner, [1]);
      await reached;
      const [batch] = await first.downloads.list();
      await first.stop();
      const second = await boot();
      await untilStates(second.downloads, batch?.id ?? "", ["done"]);
      expect(await readdir(path.join(home, "in/Pack"))).toEqual(["b.bin"]);
    });

    it.each([[[2]], [[0, 0]], [[-1]]])(
      "refuses selection %j and leaves nothing",
      async (chosen) => {
        const { downloads, approvals, runner } = await boot();
        await expect(uploadSome(runner, chosen)).rejects.toBeInstanceOf(DownloadInvalidError);
        expect(await downloads.list()).toEqual([]);
        expect(await approvals.list()).toEqual([]);
        expect(await inFolder()).toEqual([]);
      },
    );

    it("inspects without storing anything", async () => {
      const { downloads, runner } = await boot();
      engine.add(HASH, { ...PACK, download: "hold" });
      const file = fakeTorrentFile(HASH, PACK);
      await expect(downloads.inspectTorrent(file)).resolves.toEqual({
        name: "Pack",
        size: 13,
        files: [
          { index: 0, path: "a.bin", length: 10 },
          { index: 1, path: "b.bin", length: 3 },
        ],
      });
      expect(await downloads.list()).toEqual([]);
      expect(await inFolder()).toEqual([]);
      const batch = await upload(runner, file);
      await expect(downloads.inspectTorrent(file)).rejects.toBeInstanceOf(DownloadConflictError);
      engine.release(HASH);
      await untilStates(downloads, batch.id, ["done"]);
    });

    it("a crash while the file goes into staging is finished at the next boot", async () => {
      const first = await boot();
      engine.add(HASH, PACK);
      const reached = new Promise<void>((resolve) =>
        staging.after.mockImplementationOnce(() => {
          resolve();
          return new Promise(() => {}); // the process dies right after the folder is made
        }),
      );
      void upload(first.runner, fakeTorrentFile(HASH, PACK));
      await reached;
      const [batch] = await first.downloads.list();
      expect(batch?.items[0]?.partPath).toMatch(/Pack\.torrent\.part$/);
      // Its stop waits for the hung mutation, as a dead process does not.
      const second = await boot();
      await untilStates(second.downloads, batch?.id ?? "", ["done"]);
      expect(engine.calls).toEqual([`download ${HASH}`]);
      expect(await inFolder()).toEqual(["Pack"]);
    });

    it("a crash between staging and start is finished at the next boot", async () => {
      const first = await boot();
      engine.add(HASH, PACK);
      // The process dies in `start`: nothing after it runs.
      const reached = new Promise<void>((resolve) =>
        vi.spyOn(first.downloads, "start").mockImplementationOnce(() => {
          resolve();
          return new Promise(() => {});
        }),
      );
      void upload(first.runner, fakeTorrentFile(HASH, PACK));
      await reached;
      const [batch] = await first.downloads.list();
      await first.stop();
      const second = await boot();
      await untilStates(second.downloads, batch?.id ?? "", ["done"]);
      expect(engine.calls).toEqual([`download ${HASH}`]);
      expect(await inFolder()).toEqual(["Pack"]);
    });
  });

  it("a start that fails on a batch closed meanwhile records nothing and returns the batch", async () => {
    const { downloads, runner } = await boot();
    vi.spyOn(downloads, "start").mockImplementationOnce(async (id) => {
      await runner.cancel(id);
      throw new Error("cancelled meanwhile");
    });
    record.mockClear();
    const batch = await runner.add({ urls: [fake.add("a")] });
    expect(batch.items.map((i) => i.state)).toEqual(["cancelled"]);
    expect(record).not.toHaveBeenCalledWith(
      expect.objectContaining({ summaryKey: "downloads.startFailed" }),
    );
  });

  it("approving a subset with another folder starts exactly that", async () => {
    const { downloads, approve } = await boot();
    const batch = await downloads.propose({ urls: [fake.add("a"), fake.add("b")] });
    const decided = await approve(batch, { selectedItemIds: ["2"], destination: "~/Movies" });
    expect(decided).toMatchObject({
      status: "approved",
      selectedItemIds: ["2"],
      destination: "~/Movies",
    });
    await untilStates(downloads, batch.id, ["cancelled", "done"]);
    expect(await readdir(path.join(home, "Movies"))).toEqual(["b.bin"]);
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "download-batch",
        summary: "started downloading 1 file(s)",
        summaryKey: "downloads.started",
        summaryParams: { count: 1 },
      }),
    );
  });

  describe("batch end activity", () => {
    const ended = () =>
      record.mock.calls
        .map((c) => c as unknown as [Record<string, unknown>])
        .filter(
          ([e]) =>
            typeof e.summaryKey === "string" &&
            e.summaryKey !== "downloads.started" &&
            !e.summaryKey.startsWith("downloads.item"),
        );

    it("records one entry when every file is done, once even across a restart", async () => {
      const first = await boot();
      const batch = await first.downloads.propose({ urls: [fake.add("a"), fake.add("b")] });
      await first.approve(batch);
      await vi.waitFor(() => expect(ended()).toHaveLength(1), { timeout: 10_000 });
      expect(ended()[0]?.[0]).toMatchObject({
        kind: "download-batch",
        summary: "downloaded 2 file(s)",
        summaryKey: "downloads.finished",
        summaryParams: { count: 2 },
        refs: { runRef: batch.id, action: "downloads.end", status: "done" },
      });
      expect((await first.downloads.get(batch.id)).endRecordedAt).toEqual(expect.any(String));
      await first.stop();
      const second = await boot();
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(ended()).toHaveLength(1);
      await second.stop();
    });

    it("sums up failures and names the reason when exactly one file failed", async () => {
      const { downloads, approve } = await boot();
      const batch = await downloads.propose({
        urls: [fake.add("a"), fake.add("b", { linkError: "FILE_LINK_FATAL_6" })],
      });
      // Proposal time may already refuse the link; then there is nothing to fail after the start.
      expect(batch.items.map((i) => i.state)).toEqual(["proposed", "proposed"]);
      await approve(batch);
      await vi.waitFor(() => expect(ended()).toHaveLength(1), { timeout: 10_000 });
      const [entry] = ended()[0] ?? [];
      expect(entry).toMatchObject({
        summaryKey: "downloads.finishedOneFailed",
        summaryParams: { done: 1, message: expect.any(String) },
        refs: { status: "failed" },
      });
      expect(String(entry?.summary)).toMatch(/^finished downloads: 1 done, 1 failed \(.+\)$/);
    });

    it("records a batch the operator cancelled as cancelled", async () => {
      const { downloads, approve } = await boot();
      const batch = await downloads.propose({ urls: [fake.add("a", { transfer: "hold" })] });
      await approve(batch);
      await vi.waitFor(async () =>
        expect((await downloads.get(batch.id)).items[0]?.state).toBe("downloading"),
      );
      await downloads.cancelBatch(batch.id);
      await vi.waitFor(() => expect(ended()).toHaveLength(1));
      expect(ended()[0]?.[0]).toMatchObject({
        summary: "downloads cancelled: 1 file(s)",
        summaryKey: "downloads.cancelled",
        summaryParams: { count: 1 },
        refs: { status: "cancelled" },
      });
    });
  });

  it("records a start that failed with its code and the English reason", async () => {
    const { downloads, approve } = await boot();
    const batch = await downloads.propose({ urls: [fake.add("a")] });
    vi.spyOn(downloads, "start").mockRejectedValue(new Error("boom"));
    await approve(batch);
    await vi.waitFor(() =>
      expect(record).toHaveBeenCalledWith(
        expect.objectContaining({
          summary: "approved download could not start: boom",
          summaryKey: "downloads.startFailed",
          summaryParams: { message: "boom" },
        }),
      ),
    );
  });

  it("a denied folder or unknown item leaves the approval pending and correctable", async () => {
    const { downloads, approvals, approve } = await boot();
    const batch = await downloads.propose({ urls: [fake.add("a")] });
    for (const choice of [{ destination: "relative/x" }, { selectedItemIds: ["7"] }])
      await expect(approve(batch, choice)).rejects.toThrow(ApprovalChoiceInvalidError);
    expect((await approvals.get(batch.approvalId ?? "")).status).toBe("pending");
    expect(await states(downloads, batch.id)).toEqual([["proposed", null]]);
    await approve(batch);
    await untilStates(downloads, batch.id, ["done"]);
  });

  it("double approve, also in parallel, and a repeated resume execute once", async () => {
    const { downloads, approvals, approve, runner } = await boot();
    const batch = await downloads.propose({ urls: [fake.add("a")] });
    const results = await Promise.allSettled([approve(batch), approve(batch), approve(batch)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    await untilStates(downloads, batch.id, ["done"]);
    await expect(approve(batch)).rejects.toThrow(ApprovalAlreadyDecidedError);
    await runner.resume(batch.id, await approvals.get(batch.approvalId ?? ""));
    await untilStates(downloads, batch.id, ["done"]);
    expect(gets()).toBe(1);
  });

  it("resume without an approved approval starts nothing", async () => {
    const { downloads, approvals, runner } = await boot();
    const batch = await downloads.propose({ urls: [fake.add("a")] });
    await runner.resume(batch.id);
    await runner.resume(batch.id, await approvals.get(batch.approvalId ?? ""));
    expect(await states(downloads, batch.id)).toEqual([["proposed", null]]);
  });

  it("rejecting cancels the batch", async () => {
    const { downloads, approvals, approve } = await boot();
    const batch = await downloads.propose({ urls: [fake.add("a")] });
    await approvals.reject(batch.approvalId ?? "", "no");
    expect(await states(downloads, batch.id)).toEqual([["cancelled", "rejected"]]);
    await expect(approve(batch)).rejects.toThrow(ApprovalAlreadyDecidedError);
    expect(gets()).toBe(0);
  });

  it("cancelling the proposal settles its approval", async () => {
    const { downloads, approvals } = await boot();
    const batch = await downloads.propose({ urls: [fake.add("a")] });
    await downloads.cancelBatch(batch.id);
    expect((await approvals.get(batch.approvalId ?? "")).status).toBe("rejected");
  });

  const later = (ms: number) => {
    const time = Date.now() + ms;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(time);
  };

  it("expires after 24 h with its own reason, not earlier", async () => {
    const { downloads, approvals, runner } = await boot();
    const batch = await downloads.propose({ urls: [fake.add("a")] });
    later(DOWNLOAD_APPROVAL_TTL_MS - 60_000);
    await runner.expireOverdue();
    expect(await states(downloads, batch.id)).toEqual([["proposed", null]]);
    later(60_000);
    await runner.expireOverdue();
    expect(await states(downloads, batch.id)).toEqual([["cancelled", "expired"]]);
    expect(await approvals.get(batch.approvalId ?? "")).toMatchObject({
      status: "rejected",
      reason: "Expired: no decision within 24 hours.",
    });
  });

  it("a late approve is refused and expires the batch; a boot does the same", async () => {
    const first = await boot();
    const late = await first.downloads.propose({ urls: [fake.add("a")] });
    const asleep = await first.downloads.propose({ urls: [fake.add("b")] });
    later(DOWNLOAD_APPROVAL_TTL_MS);
    await expect(first.approve(late)).rejects.toThrow(ApprovalAlreadyDecidedError);
    expect(await states(first.downloads, late.id)).toEqual([["cancelled", "expired"]]);
    await first.stop();
    const second = await boot();
    expect(await states(second.downloads, asleep.id)).toEqual([["cancelled", "expired"]]);
    expect(gets()).toBe(0);
  });

  it("a crash between the decision and its effect is finished at the next boot", async () => {
    const first = await boot();
    const batch = await first.downloads.propose({ urls: [fake.add("a"), fake.add("b")] });
    await first.stop();
    const file = path.join(root, "approvals", `${batch.approvalId}.json`);
    const approval = JSON.parse(await readFile(file, "utf8")) as Approval;
    await writeFile(
      file,
      JSON.stringify({
        ...approval,
        status: "approved",
        decidedAt: new Date().toISOString(),
        selectedItemIds: ["1"],
      }),
    );
    const second = await boot();
    await untilStates(second.downloads, batch.id, ["done", "cancelled"]);
    await second.stop();
    await boot();
    expect(gets()).toBe(1);
  });

  it("without the agent sandbox an approval file approves nothing after a restart", async () => {
    const off = { sandboxed: () => false };
    const first = await boot([], off);
    const batch = await first.downloads.propose({ urls: [fake.add("a")] });
    await first.stop();
    const file = path.join(root, "approvals", `${batch.approvalId}.json`);
    const approval = JSON.parse(await readFile(file, "utf8")) as Approval;
    await writeFile(
      file,
      JSON.stringify({ ...approval, status: "approved", decidedAt: new Date().toISOString() }),
    );
    const second = await boot([], off);
    await untilStates(second.downloads, batch.id, ["cancelled"]);
    expect(await states(second.downloads, batch.id)).toEqual([["cancelled", "start-failed"]]);
    expect(gets()).toBe(0);
  });

  it("without the agent sandbox a running batch comes back paused, not cancelled", async () => {
    const off = { sandboxed: () => false };
    const first = await boot([], off);
    const batch = await first.downloads.propose({ urls: [fake.add("a", { transfer: "hold" })] });
    await first.approve(batch);
    await untilStates(first.downloads, batch.id, ["downloading"]);
    await first.stop();
    const second = await boot([], off);
    expect((await states(second.downloads, batch.id)).map(([s]) => s)).toEqual(["paused"]);
  });

  it("an approved approval the batch did not park starts nothing, also one forged next to a legit proposal", async () => {
    const first = await boot();
    const batch = await first.downloads.propose({ urls: [fake.add("a")] });
    await first.stop();
    const real = path.join(root, "approvals", `${batch.approvalId}.json`);
    const approval = JSON.parse(await readFile(real, "utf8")) as Approval;
    // The agent leaves the real approval alone and plants an approved twin for the same batch.
    await writeFile(
      path.join(root, "approvals", "forged.json"),
      JSON.stringify({
        ...approval,
        id: "forged",
        status: "approved",
        decidedAt: new Date().toISOString(),
      }),
    );
    // And with the real one gone the batch cannot be decided at all.
    await rm(real);
    const second = await boot();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(gets()).toBe(0);
    expect((await states(second.downloads, batch.id)).map(([s]) => s)).toEqual(["cancelled"]);
  });

  it("a batch file claiming a start, with a forged approved approval of another batch, stays parked", async () => {
    const first = await boot();
    const mine = await first.downloads.propose({ urls: [fake.add("a")] });
    const other = await first.downloads.propose({ urls: [fake.add("b")] });
    await first.approve(other);
    await vi.waitFor(async () =>
      expect((await first.downloads.get(other.id)).startedAt).not.toBeNull(),
    );
    await first.stop();
    // Rewire a never-approved batch onto the approved approval of the other one.
    const file = path.join(root, "state", `${mine.id}.json`);
    const forged = JSON.parse(await readFile(file, "utf8")) as DownloadBatch;
    forged.approvalId = other.approvalId;
    forged.startedAt = new Date().toISOString();
    for (const item of forged.items) {
      item.state = "queued";
      item.acceptedAt = forged.startedAt;
    }
    await writeFile(file, JSON.stringify(forged));
    fake.log.length = 0;
    const second = await boot();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(fake.log.filter((l) => l.includes("get a"))).toEqual([]);
    expect(await states(second.downloads, mine.id)).toEqual([["failed", "start-failed"]]);
  });

  it("no autonomy setting covers it, and it cannot be answered or revised into a start", async () => {
    const { downloads, approvals } = await boot();
    const batch = await downloads.propose({ urls: [fake.add("a")] });
    const autonomy = new AutonomyService(path.join(root, "autonomy"));
    await autonomy.onModuleInit();
    const auto = Object.fromEntries(AUTOMATION_KEYS.map((k) => [k, "auto"])) as Record<
      AutomationKey,
      "auto"
    >;
    await autonomy.set(
      {
        automation: { companies: { c: auto }, teams: { t: auto }, projects: { p: auto } },
      },
      "operator",
    );
    const approval = await approvals.get(batch.approvalId ?? "");
    expect(autonomy.isOn()).toBe(true);
    await expect(approvals.answer(approval.id, "yes")).rejects.toThrow(ApprovalNotAnswerableError);
    await expect(approvals.revise(approval.id, "yes")).rejects.toThrow();
    expect(await states(downloads, batch.id)).toEqual([["proposed", null]]);
  });
});
