import { type ChildProcess, execFile, spawn } from "node:child_process";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

let cachedLoginShellPath: string | undefined;

/** Where `claude` / `opencode` / `git` usually live — the floor when the login shell can't be asked. */
function wellKnownBinDirs(): string[] {
  const home = os.homedir();
  return [
    path.join(home, ".local", "bin"),
    path.join(home, ".opencode", "bin"),
    path.join(home, ".claude", "local"),
    "/opt/homebrew/bin",
    "/opt/homebrew/sbin",
    "/usr/local/bin",
  ];
}

/**
 * GUI-launched macOS apps inherit a minimal PATH (no Homebrew, no nvm), but
 * the API shells out to `claude`/`git`/`gh`. Resolve the real PATH once by
 * asking the user's own login shell for it — the dynamic equivalent of the
 * PATH the launchd plist otherwise needs edited in by hand.
 */
export async function resolveLoginShellPath(): Promise<string> {
  if (cachedLoginShellPath) return cachedLoginShellPath;
  const shell = process.env.SHELL ?? "/bin/zsh";
  let shellPath = "";
  try {
    const { stdout } = await execFileAsync(shell, ["-ilc", 'echo -n "$PATH"'], {
      timeout: 15000,
    });
    shellPath = stdout.trim();
  } catch (error) {
    // A slow or noisy rc file must not leave the app with the bare launchd PATH.
    console.warn("Could not read the login-shell PATH; using well-known dirs.", error);
  }
  const merged = new Set(
    [...shellPath.split(":"), ...(process.env.PATH ?? "").split(":"), ...wellKnownBinDirs()].filter(
      Boolean,
    ),
  );
  cachedLoginShellPath = [...merged].join(":");
  return cachedLoginShellPath;
}

export async function isHealthy(url: string, timeoutMs = 1500): Promise<boolean> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    return res.ok;
  } catch {
    return false;
  }
}

/** True when something already accepts TCP connections on the port. */
export function isPortTaken(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: "127.0.0.1" });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}

export async function waitForHealthy(
  url: string,
  { timeoutMs, intervalMs }: { timeoutMs: number; intervalMs: number },
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await isHealthy(url)) return true;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  return false;
}

/** Spawns a compiled Node entrypoint via Electron's own binary, so the
 * packaged app doesn't require a system-wide Node install. */
export function spawnNodeChild(scriptPath: string, env: NodeJS.ProcessEnv): ChildProcess {
  return spawn(process.execPath, [scriptPath], {
    env: { ...env, ELECTRON_RUN_AS_NODE: "1" },
    stdio: "pipe",
  });
}

export async function killChild(child: ChildProcess, timeoutMs = 5000): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill("SIGTERM");
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      resolve();
    }, timeoutMs);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}
