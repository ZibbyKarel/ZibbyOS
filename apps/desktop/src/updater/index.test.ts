import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const dir = mkdtempSync(path.join(tmpdir(), "updater-test-"));
const showMessageBox = vi.fn<(opts: { buttons?: string[] }) => Promise<{ response: number }>>();
const launchSwap = vi.fn(async () => undefined);
const fetchBusyRunCount = vi.fn<(base: string, token?: string) => Promise<number>>();

vi.mock("electron", () => ({
  app: { isPackaged: false, getPath: () => dir, quit: vi.fn(), getVersion: () => "1.0.0" },
  BrowserWindow: { getFocusedWindow: () => null, getAllWindows: () => [] },
  Notification: { isSupported: () => false },
  dialog: { showMessageBox: (opts: { buttons?: string[] }) => showMessageBox(opts) },
}));
vi.mock("../paths", () => ({ logDir: () => dir }));
vi.mock("./install", () => ({
  launchSwap,
  canReplace: vi.fn(),
  installedBundlePath: vi.fn(),
  prepareUpdate: vi.fn(),
}));
vi.mock("./activeRuns", () => ({ fetchBusyRunCount }));

const { installWhenSafe, startUpdateChecks } = await import("./index");

const update = {
  version: "2.0.0",
  tag: "desktop-v2.0.0",
  notes: "",
  htmlUrl: "",
  zipUrl: "",
  zipSize: 0,
  sha256Url: "",
};
const logLines = (needle: string) =>
  readFileSync(path.join(dir, "updater.log"), "utf8")
    .split("\n")
    .filter((l) => l.includes(needle)).length;

describe("installWhenSafe", () => {
  beforeEach(() => {
    rmSync(path.join(dir, "updater.log"), { force: true });
    startUpdateChecks({ apiBaseUrl: "http://api", instanceToken: "tok" });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("a refused run check offers Install Anyway and installs only when chosen", async () => {
    fetchBusyRunCount.mockRejectedValue(new Error("run check refused: HTTP 401"));
    showMessageBox.mockResolvedValueOnce({ response: 1 });
    await installWhenSafe(update, "/a.app", "/b.app");
    expect(showMessageBox.mock.calls[0]?.[0].buttons).toEqual(["Install Anyway", "Cancel"]);
    expect(launchSwap).not.toHaveBeenCalled();
    expect(fetchBusyRunCount).toHaveBeenCalledWith("http://api", "tok");

    showMessageBox.mockResolvedValueOnce({ response: 0 });
    await installWhenSafe(update, "/a.app", "/b.app");
    expect(launchSwap).toHaveBeenCalledTimes(1);
  });

  it("logs a refusal while waiting once per state change, then installs at zero", async () => {
    vi.useFakeTimers();
    fetchBusyRunCount.mockResolvedValueOnce(2); // busy → the operator waits
    showMessageBox.mockResolvedValueOnce({ response: 0 });
    await installWhenSafe(update, "/a.app", "/b.app");

    fetchBusyRunCount.mockRejectedValue(new Error("run check refused: HTTP 401"));
    for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(30_000);
    expect(logLines("run check refused while waiting")).toBe(1);

    fetchBusyRunCount.mockResolvedValueOnce(1);
    await vi.advanceTimersByTimeAsync(30_000);
    fetchBusyRunCount.mockRejectedValueOnce(new Error("run check refused: HTTP 401"));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(logLines("run check refused while waiting")).toBe(2);

    expect(launchSwap).not.toHaveBeenCalled();
    fetchBusyRunCount.mockResolvedValueOnce(0);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(launchSwap).toHaveBeenCalledTimes(1);
  });
});
