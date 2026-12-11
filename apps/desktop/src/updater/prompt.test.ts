import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UpdateState } from "./index";

// The in-app update prompt (index.ts `askInApp`): state out, ack + three intents in, native
// dialog when nothing acknowledges. Electron, the feed and the install steps are fakes.
const dir = mkdtempSync(path.join(tmpdir(), "updater-prompt-"));
let packaged = false;
const showMessageBox = vi.fn<(opts: { buttons?: string[] }) => Promise<{ response: number }>>();
const prepareUpdate =
  vi.fn<(u: unknown, dir: string, onProgress: (f: number) => void) => Promise<string>>();
const launchSwap = vi.fn(async () => undefined);
const quit = vi.fn();

vi.mock("electron", () => ({
  app: {
    get isPackaged() {
      return packaged;
    },
    getPath: () => dir,
    quit,
    getVersion: () => "1.0.0",
  },
  BrowserWindow: { getFocusedWindow: () => null, getAllWindows: () => [] },
  Notification: { isSupported: () => false },
  dialog: { showMessageBox: (opts: { buttons?: string[] }) => showMessageBox(opts) },
}));
vi.mock("../paths", () => ({ logDir: () => dir }));
vi.mock("./release", () => ({
  DEFAULT_RELEASES_URL: "http://feed",
  fetchReleases: vi.fn(async () => []),
  pickUpdate: () => ({
    version: "2.0.0",
    tag: "desktop-v2.0.0",
    notes: "Faster chat.",
    htmlUrl: "",
    zipUrl: "",
    zipSize: 0,
    sha256Url: "",
  }),
}));
vi.mock("./install", () => ({
  launchSwap,
  canReplace: vi.fn(async () => true),
  installedBundlePath: () => "/Applications/ZibbyOS.app",
  prepareUpdate,
}));
vi.mock("./activeRuns", () => ({ fetchBusyRunCount: vi.fn(async () => 0) }));

// Fresh module per test: a finished install leaves the updater's phase at "installing".
let updater: typeof import("./index");
const acknowledgeUpdate = () => updater.acknowledgeUpdate();
const handleUpdateIntent = (raw: unknown) => updater.handleUpdateIntent(raw);
const checkForUpdates = (o: { manual: boolean }) => updater.checkForUpdates(o);

let published: UpdateState[] = [];
let delivered = true;
const statuses = () => published.map((s) => s.status);
const skipped = () =>
  (
    JSON.parse(readFileSync(path.join(dir, "updates", "state.json"), "utf8")) as {
      skippedVersion: string;
    }
  ).skippedVersion;

/** Starts a check and lets it reach the in-app offer; `done` settles when the check ends. */
async function offer(manual = false): Promise<{ done: Promise<void> }> {
  const done = checkForUpdates({ manual });
  await vi.advanceTimersByTimeAsync(0);
  return { done };
}

describe("in-app update prompt", () => {
  beforeEach(async () => {
    vi.resetModules();
    updater = await import("./index");
    vi.useFakeTimers();
    rmSync(path.join(dir, "updates"), { recursive: true, force: true });
    published = [];
    delivered = true;
    packaged = false; // no background schedule in tests
    updater.startUpdateChecks({
      apiBaseUrl: "http://api",
      publish: (s) => {
        published.push(s);
        return delivered;
      },
    });
    packaged = true;
    prepareUpdate.mockImplementation(async (_u, _d, onProgress) => {
      onProgress(0.5);
      onProgress(0.501); // same whole percent: not published again
      return "/tmp/next.app";
    });
  });
  afterEach(async () => {
    handleUpdateIntent("later"); // settle anything a failing test left open
    await vi.advanceTimersByTimeAsync(0);
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("publishes the offer and installs through the verified path on Update now", async () => {
    const { done } = await offer();
    expect(published[0]).toEqual({ status: "available", version: "2.0.0", notes: "Faster chat." });
    acknowledgeUpdate();
    handleUpdateIntent("install");
    await done;
    expect(prepareUpdate).toHaveBeenCalledTimes(1);
    // What installs comes from the feed, never from the web.
    expect(prepareUpdate.mock.calls[0]?.[0]).toMatchObject({
      version: "2.0.0",
      tag: "desktop-v2.0.0",
    });
    expect(launchSwap).toHaveBeenCalledTimes(1);
    expect(quit).toHaveBeenCalled();
    expect(showMessageBox).not.toHaveBeenCalled();
    expect(statuses()).toEqual(["available", "idle", "downloading", "downloading", "ready"]);
    expect(published[3]).toEqual({ status: "downloading", version: "2.0.0", progress: 0.5 });
  });

  it("Later does nothing and clears the prompt", async () => {
    const { done } = await offer();
    acknowledgeUpdate();
    handleUpdateIntent("later");
    await done;
    expect(prepareUpdate).not.toHaveBeenCalled();
    expect(statuses()).toEqual(["available", "idle"]);
  });

  it("Skip persists the version; the scheduled check stops offering it, the manual one does not", async () => {
    let { done } = await offer();
    acknowledgeUpdate();
    handleUpdateIntent("skip");
    await done;
    expect(skipped()).toBe("2.0.0");
    expect(prepareUpdate).not.toHaveBeenCalled();

    published = [];
    await checkForUpdates({ manual: false });
    expect(published).toEqual([]);

    ({ done } = await offer(true));
    expect(statuses()).toEqual(["available"]);
    acknowledgeUpdate();
    handleUpdateIntent("later");
    await done;
  });

  it("falls back to the native dialog when nothing acknowledges, and ignores a late answer", async () => {
    showMessageBox.mockResolvedValueOnce({ response: 1 });
    const { done } = await offer();
    expect(showMessageBox).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3_000);
    await done;
    expect(showMessageBox.mock.calls[0]?.[0].buttons).toEqual([
      "Update",
      "Later",
      "Skip This Version",
    ]);
    expect(statuses()).toEqual(["available", "idle"]);

    acknowledgeUpdate();
    handleUpdateIntent("install");
    await vi.advanceTimersByTimeAsync(0);
    expect(prepareUpdate).not.toHaveBeenCalled();
  });

  it("the native Update choice still installs, without in-app states", async () => {
    showMessageBox.mockResolvedValueOnce({ response: 0 });
    const { done } = await offer();
    await vi.advanceTimersByTimeAsync(3_000);
    await done;
    expect(launchSwap).toHaveBeenCalledTimes(1);
    expect(statuses()).toEqual(["available", "idle"]);
  });

  it("ignores unknown intents and an intent before the ack", async () => {
    const { done } = await offer();
    handleUpdateIntent("install"); // not acknowledged yet
    acknowledgeUpdate();
    for (const bad of ["delete", "constructor", "toString", "", 0, null, { intent: "install" }]) {
      handleUpdateIntent(bad);
    }
    await vi.advanceTimersByTimeAsync(10_000);
    expect(prepareUpdate).not.toHaveBeenCalled();
    expect(showMessageBox).not.toHaveBeenCalled(); // acknowledged: no fallback either
    expect(statuses()).toEqual(["available"]);
    handleUpdateIntent("later");
    await done;
  });

  it("ignores an intent while no update is offered", async () => {
    acknowledgeUpdate();
    handleUpdateIntent("install");
    handleUpdateIntent("skip");
    await vi.advanceTimersByTimeAsync(0);
    expect(prepareUpdate).not.toHaveBeenCalled();
    expect(published).toEqual([]);
  });

  it("a failed download shows the error in the app instead of the native box", async () => {
    prepareUpdate.mockRejectedValueOnce(new Error("sha256 mismatch"));
    const { done } = await offer();
    acknowledgeUpdate();
    handleUpdateIntent("install");
    await done;
    expect(published.at(-1)).toEqual({
      status: "error",
      version: "2.0.0",
      error: "sha256 mismatch",
    });
    expect(launchSwap).not.toHaveBeenCalled();
    expect(showMessageBox).not.toHaveBeenCalled();
  });

  it("a failed download nobody can see in the app gets the native box", async () => {
    prepareUpdate.mockRejectedValueOnce(new Error("sha256 mismatch"));
    showMessageBox.mockResolvedValue({ response: 0 });
    const { done } = await offer();
    acknowledgeUpdate();
    delivered = false; // the window closed after Update now
    handleUpdateIntent("install");
    await done;
    expect(showMessageBox).toHaveBeenCalledTimes(1);
    expect(launchSwap).not.toHaveBeenCalled();
  });

  it("a newer check settles the open offer as Later, so there is never a second download", async () => {
    const { done: first } = await offer();
    acknowledgeUpdate();
    const { done: second } = await offer(true);
    await first;
    expect(statuses()).toEqual(["available", "idle", "available"]);
    acknowledgeUpdate();
    handleUpdateIntent("later");
    await second;
    expect(prepareUpdate).not.toHaveBeenCalled();
  });
});
