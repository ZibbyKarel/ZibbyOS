import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { BrowserWindow, Notification, app, dialog } from "electron";
import { logDir } from "../paths";
import { fetchBusyRunCount } from "./activeRuns";
import { canReplace, installedBundlePath, launchSwap, prepareUpdate } from "./install";
import { type AvailableUpdate, DEFAULT_RELEASES_URL, fetchReleases, pickUpdate } from "./release";

/** Lets the window finish loading before a dialog can pop over it. */
const FIRST_CHECK_DELAY_MS = 5_000;
const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
const RUN_POLL_INTERVAL_MS = 30_000;
/** How long the web UI gets to acknowledge an offer before the native dialog takes over. */
const ACK_TIMEOUT_MS = 3_000;

type Phase = "idle" | "checking" | "downloading" | "waiting-for-runs" | "installing";

export interface UpdaterOptions {
  /** Base URL of the app's own API, used to see whether a restart would kill runs. */
  apiBaseUrl: string;
  /** This machine's instance token: without it `/api/tasks/runs` 401s (todo-39). */
  instanceToken?: string;
  /**
   * Sends the in-app prompt's state to the app's own web UI (main.ts: the main window, only
   * while it shows the app's origin). Absent → the native dialog asks, as before. Returns
   * whether it was delivered.
   */
  publish?: (state: UpdateState) => boolean;
}

/** What the web UI's update dialog shows. Mirrors apps/web/features/desktop-update/desktopUpdate.ts. */
export interface UpdateState {
  status: "idle" | "available" | "downloading" | "ready" | "error";
  version?: string;
  notes?: string;
  /** Download progress, 0–1. */
  progress?: number;
  error?: string;
}

/** The only things the web UI can say back. It never names a version, URL or path. */
export type UpdateIntent = "install" | "later" | "skip";
const INTENT_CHOICE: Record<UpdateIntent, number> = { install: 0, later: 1, skip: 2 };

let phase: Phase = "idle";
let options: UpdaterOptions | undefined;
/** The in-app offer waiting for an ack / an intent. At most one; `settle` resolves its choice. */
let offer: { acked: boolean; onAck: () => void; settle: (choice: number) => void } | undefined;

function log(message: string): void {
  try {
    mkdirSync(logDir(), { recursive: true });
    appendFileSync(path.join(logDir(), "updater.log"), `${new Date().toISOString()} ${message}\n`);
  } catch {
    // Logging must never break the app.
  }
}

function updatesDir(): string {
  return path.join(app.getPath("userData"), "updates");
}

function stateFile(): string {
  return path.join(updatesDir(), "state.json");
}

function readSkippedVersion(): string | undefined {
  try {
    const parsed = JSON.parse(readFileSync(stateFile(), "utf8")) as { skippedVersion?: unknown };
    return typeof parsed.skippedVersion === "string" ? parsed.skippedVersion : undefined;
  } catch {
    return undefined;
  }
}

function writeSkippedVersion(version: string): void {
  mkdirSync(updatesDir(), { recursive: true });
  writeFileSync(stateFile(), JSON.stringify({ skippedVersion: version }, null, 2));
}

function releasesUrl(): string {
  // Test seam: point the updater at a local feed instead of GitHub.
  return process.env.ZIBBY_UPDATE_RELEASES_URL ?? DEFAULT_RELEASES_URL;
}

function focusedWindow(): BrowserWindow | undefined {
  return BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
}

async function showBox(opts: Electron.MessageBoxOptions): Promise<number> {
  const win = focusedWindow();
  const result = win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts);
  return result.response;
}

function setProgress(fraction: number): void {
  for (const win of BrowserWindow.getAllWindows()) win.setProgressBar(fraction);
}

function trimNotes(notes: string): string {
  const text = notes.trim();
  return text.length > 900 ? `${text.slice(0, 900)}…` : text;
}

function publish(state: UpdateState): boolean {
  return options?.publish?.(state) ?? false;
}

/** The web UI received the offer (main.ts, IPC `zibby:update-ack`, own origin only). */
export function acknowledgeUpdate(): void {
  if (offer && !offer.acked) offer.onAck();
}

/**
 * The operator's answer from the web UI (IPC `zibby:update-intent`, own origin only). Ignored
 * unless an offer was acknowledged and is still open, and unless it is one of the three intents.
 */
export function handleUpdateIntent(raw: unknown): void {
  if (!offer?.acked || typeof raw !== "string" || !Object.hasOwn(INTENT_CHOICE, raw)) return;
  offer.settle(INTENT_CHOICE[raw as UpdateIntent]);
}

/** Settles a still-open in-app offer as "Later" — a newer check replaces it. */
function dropOffer(): void {
  offer?.settle(1);
}

/**
 * Asks in the web UI: publishes `available` and waits for the ack. Resolves to the operator's
 * choice (0 update, 1 later, 2 skip), or `undefined` when nothing acknowledged in time (no window,
 * web not loaded, an old web bundle) — the caller then falls back to the native dialog.
 */
function askInApp(update: AvailableUpdate, notes: string): Promise<number | undefined> {
  if (!options?.publish) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (offer !== current || current.acked) return;
      offer = undefined;
      publish({ status: "idle" });
      resolve(undefined);
    }, ACK_TIMEOUT_MS);
    const current: NonNullable<typeof offer> = {
      acked: false,
      onAck: () => {
        current.acked = true;
        clearTimeout(timer);
      },
      settle: (choice) => {
        if (offer !== current) return;
        offer = undefined;
        clearTimeout(timer);
        publish({ status: "idle" });
        resolve(choice);
      },
    };
    offer = current;
    publish({ status: "available", version: update.version, notes: notes || undefined });
  });
}

/** Starts the background schedule: one check at startup, then every 24 hours. */
export function startUpdateChecks(opts: UpdaterOptions): void {
  options = opts;
  if (!app.isPackaged) return;
  setTimeout(() => void checkForUpdates({ manual: false }), FIRST_CHECK_DELAY_MS);
  setInterval(() => void checkForUpdates({ manual: false }), CHECK_INTERVAL_MS);
}

/**
 * One check. `manual` (the menu item) reports "up to date" and errors in a dialog and
 * ignores a skipped version; the scheduled check stays silent unless there is news.
 * `install` (Settings → Updates' "Download and install") skips the Update/Later/Skip
 * question — the operator already chose.
 */
export async function checkForUpdates({
  manual,
  install = false,
}: {
  manual: boolean;
  install?: boolean;
}): Promise<void> {
  dropOffer();
  if (phase !== "idle") {
    if (manual) await showBox({ type: "info", message: "An update is already in progress." });
    return;
  }
  if (!app.isPackaged) {
    if (manual) await showBox({ type: "info", message: "Updates only work in the installed app." });
    return;
  }

  phase = "checking";
  let update: AvailableUpdate | undefined;
  try {
    update = pickUpdate(await fetchReleases(releasesUrl()), app.getVersion(), process.arch);
  } catch (err) {
    phase = "idle";
    log(`check failed: ${String(err)}`);
    if (manual) {
      await showBox({
        type: "error",
        message: "Couldn't check for updates",
        detail: err instanceof Error ? err.message : String(err),
      });
    }
    return;
  }
  phase = "idle";

  if (!update) {
    log(`check: up to date (${app.getVersion()})`);
    if (manual) {
      await showBox({ type: "info", message: `ZibbyOS ${app.getVersion()} is up to date.` });
    }
    return;
  }
  if (!manual && readSkippedVersion() === update.version) {
    log(`check: ${update.version} available but skipped by the operator`);
    return;
  }
  log(`check: ${update.version} available`);
  await offerUpdate(update, install);
}

async function offerUpdate(update: AvailableUpdate, confirmed: boolean): Promise<void> {
  const notes = trimNotes(update.notes);
  const inApp = confirmed ? undefined : await askInApp(update, notes);
  const choice = confirmed
    ? 0
    : (inApp ??
      (await showBox({
        type: "info",
        buttons: ["Update", "Later", "Skip This Version"],
        defaultId: 0,
        cancelId: 1,
        message: `ZibbyOS ${update.version} is available`,
        detail: `You have ${app.getVersion()}.${notes ? `\n\n${notes}` : ""}`,
      })));
  if (choice === 2) {
    writeSkippedVersion(update.version);
    return;
  }
  if (choice !== 0) return;
  // Only an offer answered in the web UI follows the download there; otherwise main stays native.
  const followInApp = inApp !== undefined;

  const bundle = installedBundlePath(process.execPath);
  if (!bundle || !(await canReplace(bundle))) {
    await showBox({
      type: "warning",
      message: "ZibbyOS can't update itself from here",
      detail:
        "Move ZibbyOS.app into /Applications (not run from the DMG) and make sure you can write to it, then try again.",
    });
    return;
  }

  phase = "downloading";
  let lastPercent = -1;
  const onProgress = (fraction: number) => {
    setProgress(fraction);
    const percent = Math.floor(fraction * 100);
    if (!followInApp || percent === lastPercent) return;
    lastPercent = percent;
    publish({ status: "downloading", version: update.version, progress: percent / 100 });
  };
  if (followInApp) publish({ status: "downloading", version: update.version, progress: 0 });
  let nextBundle: string;
  try {
    nextBundle = await prepareUpdate(
      update,
      path.join(updatesDir(), `staging-${update.version}`),
      onProgress,
      bundle,
    );
  } catch (err) {
    phase = "idle";
    log(`download failed: ${String(err)}`);
    const detail = err instanceof Error ? err.message : String(err);
    // The window may be gone by now: an undelivered error still gets the native box.
    if (!(followInApp && publish({ status: "error", version: update.version, error: detail }))) {
      await showBox({
        type: "error",
        message: `Couldn't download ZibbyOS ${update.version}`,
        detail,
      });
    }
    return;
  } finally {
    setProgress(-1);
  }
  log(`downloaded ${update.version} to ${nextBundle}`);
  if (followInApp) publish({ status: "ready", version: update.version });
  await installWhenSafe(update, bundle, nextBundle);
  // Cancelled at the runs question: nothing is happening any more.
  if (followInApp && (phase as Phase) === "idle") publish({ status: "idle" });
}

/** Exported for tests. */
export async function installWhenSafe(
  update: AvailableUpdate,
  bundle: string,
  nextBundle: string,
): Promise<void> {
  const apiBaseUrl = options?.apiBaseUrl ?? "";
  const token = options?.instanceToken;
  let busy: number;
  try {
    busy = await fetchBusyRunCount(apiBaseUrl, token);
  } catch (err) {
    // Running runs are unknown, so never install blind; the operator may still choose to.
    log(`run check failed before installing ${update.version}: ${String(err)}`);
    const choice = await showBox({
      type: "warning",
      buttons: ["Install Anyway", "Cancel"],
      defaultId: 1,
      cancelId: 1,
      message: `Couldn't check for running runs`,
      detail: `Installing ZibbyOS ${update.version} now may interrupt runs in progress.\n\n${err instanceof Error ? err.message : String(err)}`,
    });
    if (choice === 0) {
      await install(update, bundle, nextBundle);
      return;
    }
    phase = "idle";
    return;
  }
  if (busy === 0) {
    await install(update, bundle, nextBundle);
    return;
  }

  const choice = await showBox({
    type: "question",
    buttons: ["Install When Runs Finish", "Restart Now", "Cancel"],
    defaultId: 0,
    cancelId: 2,
    message: `${busy} run${busy === 1 ? " is" : "s are"} still in progress`,
    detail: `Restarting now interrupts ${busy === 1 ? "it" : "them"}. ZibbyOS ${update.version} is downloaded and can install as soon as nothing is running.`,
  });
  if (choice === 1) {
    await install(update, bundle, nextBundle);
    return;
  }
  if (choice !== 0) {
    phase = "idle";
    return;
  }

  phase = "waiting-for-runs";
  log(`waiting for ${busy} run(s) before installing ${update.version}`);
  // Log a failing check once per state change, not every poll.
  let lastFailure: string | undefined;
  const timer = setInterval(() => {
    void fetchBusyRunCount(apiBaseUrl, token).then(
      async (count) => {
        lastFailure = undefined;
        if (count > 0 || phase !== "waiting-for-runs") return;
        clearInterval(timer);
        await install(update, bundle, nextBundle);
      },
      // Unknown is not zero: keep waiting for the next poll.
      (err: unknown) => {
        if (String(err) !== lastFailure) log(`run check refused while waiting: ${String(err)}`);
        lastFailure = String(err);
      },
    );
  }, RUN_POLL_INTERVAL_MS);
}

async function install(update: AvailableUpdate, bundle: string, nextBundle: string): Promise<void> {
  phase = "installing";
  log(`installing ${update.version} over ${bundle}`);
  try {
    await launchSwap(
      {
        pid: process.pid,
        current: bundle,
        next: nextBundle,
        backup: path.join(updatesDir(), "previous", path.basename(bundle)),
        logFile: path.join(logDir(), "updater.log"),
      },
      path.join(updatesDir(), "swap.sh"),
    );
  } catch (err) {
    phase = "idle";
    log(`install failed: ${String(err)}`);
    await showBox({
      type: "error",
      message: `Couldn't install ZibbyOS ${update.version}`,
      detail: err instanceof Error ? err.message : String(err),
    });
    return;
  }
  if (Notification.isSupported()) {
    new Notification({
      title: "ZibbyOS",
      body: `Installing ${update.version} — ZibbyOS restarts in a moment.`,
    }).show();
  }
  app.quit();
}
