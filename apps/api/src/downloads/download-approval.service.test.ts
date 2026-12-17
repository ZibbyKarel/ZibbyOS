import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Approval, AutomationKey, DownloadBatch, DownloadSelection } from "@zibby/contracts";
import { AUTOMATION_KEYS, DOWNLOAD_APPROVAL_TTL_MS } from "@zibby/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeWebshare } from "../../test/fake-webshare";
import type { ActivityLogService } from "../activity/activity-log.service";
import {
  ApprovalAlreadyDecidedError,
  ApprovalChoiceInvalidError,
  ApprovalNotAnswerableError,
} from "../approvals/approvals.errors";
import { ApprovalsService } from "../approvals/approvals.service";
import { ApprovalsStorageService } from "../approvals/approvals.storage.service";
import { AutopilotService } from "../autopilot/autopilot.service";
import { fakeSystemConfigStore } from "../system/system-config.fixture";
import { DownloadApprovalService } from "./download-approval.service";
import { DownloadEventsService } from "./download-events.service";
import { DownloadHttp } from "./download-http";
import { DEFAULT_DOWNLOADS_OPTIONS, DownloadsService } from "./downloads.service";
import { DownloadsStore } from "./downloads.store";
import { WebshareProvider } from "./providers/webshare.provider";

/** The real approvals service and store with the real queue; only the hoster is fake. */
describe("download-batch approval", () => {
  let root: string;
  let home: string;
  let fake: FakeWebshare;
  const record = vi.fn(async () => undefined);
  const stops: (() => Promise<void>)[] = [];

  beforeEach(async () => {
    root = await realpath(await mkdtemp(path.join(os.tmpdir(), "dl-approval-")));
    home = path.join(root, "home");
    await mkdir(home);
    fake = await new FakeWebshare().listen();
    record.mockClear();
  });
  afterEach(async () => {
    vi.useRealTimers();
    await Promise.all(stops.splice(0).map((stop) => stop()));
    await fake.close();
    await rm(root, { recursive: true, force: true });
  });

  async function boot() {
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
      [new WebshareProvider(http)],
      { ...DEFAULT_DOWNLOADS_OPTIONS, home, freeBytes: async () => 1e12 },
      approvals,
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
        .filter(([e]) => typeof e.summaryKey === "string" && e.summaryKey !== "downloads.started");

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
    for (const choice of [
      { destination: "/etc" },
      { destination: "~/.ssh" },
      { destination: "~/Library/x" },
      { selectedItemIds: ["7"] },
    ])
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
    const autopilot = new AutopilotService(path.join(root, "autopilot"));
    await autopilot.onModuleInit();
    const auto = Object.fromEntries(AUTOMATION_KEYS.map((k) => [k, "auto"])) as Record<
      AutomationKey,
      "auto"
    >;
    await autopilot.set(
      {
        mode: "auto",
        automation: { companies: { c: auto }, teams: { t: auto }, projects: { p: auto } },
      },
      "operator",
    );
    const approval = await approvals.get(batch.approvalId ?? "");
    expect(autopilot.isOn()).toBe(true);
    for (const at of [{}, { companyId: "c" }, { teamId: "t" }, { projectId: "p" }])
      expect(autopilot.coversApproval(approval, undefined, true, at)).toBe(false);
    await expect(approvals.answer(approval.id, "yes")).rejects.toThrow(ApprovalNotAnswerableError);
    await expect(approvals.revise(approval.id, "yes")).rejects.toThrow();
    expect(await states(downloads, batch.id)).toEqual([["proposed", null]]);
  });
});
