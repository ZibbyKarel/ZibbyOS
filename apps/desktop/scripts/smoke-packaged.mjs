#!/usr/bin/env node
// Starts the packaged app and checks that it works, before a release is published:
//   node smoke-packaged.mjs [buildOutputDir]   (default: apps/desktop/release)
// macOS takes the .app and the ZIP electron-builder wrote (the ZIP's copy is the one run, as the
// updater installs it); elsewhere `linux-unpacked` (run under `xvfb-run -a`).
// The app gets a throwaway home and a minimal env, so no secret and no real data reach it.
import { execFile, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const TOTAL_MS = 200_000;
const API_URL = "http://localhost:4333/api/health";
const WEB_URL = "http://localhost:4000";
const PORTS = [4000, 4333, 4334];
const NATIVE_MODULES = ["webtorrent", "node-datachannel", "fs-native-extensions"];

/** The executable and the resources folder inside an unpacked app. */
export function appLayout(platform, appDir) {
  if (platform === "darwin") {
    return {
      bin: path.join(appDir, "Contents/MacOS/ZibbyOS"),
      resources: path.join(appDir, "Contents/Resources"),
    };
  }
  // electron-builder names the Linux binary after the package, so take the one that is not a helper.
  const name = readdirSync(appDir).find((entry) => {
    if (/^chrome[-_]|\.so(\.|$)/.test(entry)) return false;
    const info = statSync(path.join(appDir, entry));
    return info.isFile() && (info.mode & 0o111) !== 0;
  });
  if (!name) throw new Error(`No executable in ${appDir}`);
  return { bin: path.join(appDir, name), resources: path.join(appDir, "resources") };
}

let deadline = Infinity;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** A step's own limit, cut to what is left of the whole run. */
const limit = (ms) => Math.max(1, Math.min(ms, deadline - Date.now()));

async function get(url, ms = 3000) {
  try {
    return await fetch(url, { signal: AbortSignal.timeout(limit(ms)) });
  } catch {
    return undefined;
  }
}

async function waitFor(what, ms, check) {
  const end = Date.now() + limit(ms);
  while (Date.now() < end) {
    const value = await check();
    if (value) return value;
    await sleep(500);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

const portOpen = (port) =>
  new Promise((resolve) => {
    const socket = net.connect({ port, host: "localhost" });
    socket.setTimeout(1000, () => socket.destroy());
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
    socket.once("close", () => resolve(false));
  });

async function step(name, work) {
  const started = Date.now();
  const result = await work();
  console.log(`ok  ${name} (${Math.round((Date.now() - started) / 1000)}s)`);
  return result;
}

/** macOS: the updater's signature check on the built app and on the ZIP's copy, which is run. */
async function macApp(outDir, work) {
  const verify = (app) =>
    run("codesign", ["--verify", "--deep", "--strict", app], { timeout: limit(60_000) });
  const { version } = JSON.parse(readFileSync(path.join(desktopRoot, "package.json"), "utf8"));
  const zip = path.join(outDir, `ZibbyOS-${version}-arm64.zip`);
  const unpacked = path.join(work, "unpacked");
  await step("codesign verifies the built app", () =>
    verify(path.join(outDir, "mac-arm64/ZibbyOS.app")),
  );
  await step(`unzip ${path.basename(zip)}`, () =>
    run("ditto", ["-x", "-k", zip, unpacked], { timeout: limit(90_000) }),
  );
  const app = path.join(unpacked, "ZibbyOS.app");
  await step("codesign verifies the unzipped app", () => verify(app));
  return app;
}

async function smoke(outDir) {
  deadline = Date.now() + TOTAL_MS;
  const work = mkdtempSync(path.join(os.tmpdir(), "zibby-smoke-"));
  const home = path.join(work, "home");
  const output = [];
  let child;
  try {
    for (const port of PORTS) {
      if (await portOpen(port)) throw new Error(`Port ${port} is in use; stop what listens on it.`);
    }
    const appDir =
      process.platform === "darwin"
        ? await macApp(outDir, work)
        : path.join(outDir, "linux-unpacked");
    const { bin, resources } = appLayout(process.platform, appDir);
    const env = {
      PATH: process.env.PATH,
      TMPDIR: os.tmpdir(),
      LANG: "en_US.UTF-8",
      SHELL: "/bin/sh",
      HOME: home,
      // macOS frameworks ignore HOME; this moves Electron's userData and logs too.
      CFFIXED_USER_HOME: home,
      DISPLAY: process.env.DISPLAY,
      XAUTHORITY: process.env.XAUTHORITY,
      // A first run clones the private recipes repo; a missing local path fails at once.
      ZIBBY_RECIPES_REPO: path.join(work, "no-recipes"),
      ZIBBY_UPDATE_RELEASES_URL: "http://127.0.0.1:1/",
    };

    await step(`native modules load: ${NATIVE_MODULES.join(", ")}`, () =>
      run(
        bin,
        [
          "-e",
          `(async () => { for (const name of ${JSON.stringify(NATIVE_MODULES)}) await import(name); process.exit(0); })()
             .catch((error) => { console.error(error); process.exit(1); })`,
        ],
        {
          cwd: path.join(resources, "api"),
          env: { ...env, ELECTRON_RUN_AS_NODE: "1" },
          timeout: limit(45_000),
        },
      ),
    );

    const flags = ["--remote-debugging-port=0"];
    // No Keychain prompt may stop a fresh account; Linux CI has no sandbox helper.
    flags.push(process.platform === "darwin" ? "--use-mock-keychain" : "--no-sandbox");
    child = spawn(bin, flags, {
      env,
      cwd: work,
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    let exited;
    child.once("exit", (code, signal) => (exited = `code=${code} signal=${signal}`));
    child.once("error", (error) => (exited = error.message));
    let devtoolsPort;
    for (const stream of [child.stdout, child.stderr]) {
      stream.on("data", (chunk) => {
        const text = String(chunk);
        devtoolsPort ??= /DevTools listening on ws:\/\/[^:]+:(\d+)\//.exec(text)?.[1];
        output.push(text);
        if (output.length > 400) output.shift();
      });
    }
    const alive = () => {
      if (exited) throw new Error(`The app exited (${exited})`);
    };
    const up = (url, ms) => async () => {
      alive();
      return (await get(url, ms))?.ok;
    };

    await step("API healthy", () => waitFor(API_URL, 90_000, up(API_URL)));
    await step("web healthy", () => waitFor(WEB_URL, 40_000, up(`${WEB_URL}/`, 15_000)));
    await step("window shows the app", () =>
      waitFor("the app's window", 30_000, async () => {
        alive();
        const list = devtoolsPort && (await get(`http://127.0.0.1:${devtoolsPort}/json/list`));
        return list && (await list.json()).some((t) => t.url.startsWith(WEB_URL));
      }),
    );
    await step("dashboard page loads", async () => {
      const page = await get(`${WEB_URL}/dashboard`, 30_000);
      const html = page?.ok ? await page.text() : "";
      if (!html.includes("/_next/static/")) throw new Error(`/dashboard: ${page?.status}`);
      const asset = /\/_next\/static\/[^"]+\.js/.exec(html)?.[0];
      if (!(await get(`${WEB_URL}${asset}`, 15_000))?.ok) throw new Error(`${asset} not served`);
      // next/image: served whether or not the optimizer (sharp) is available.
      const image = await get(`${WEB_URL}/_next/image?url=%2Fz.i.b.b.y-icon.png&w=64&q=75`, 15_000);
      if (!image?.headers.get("content-type")?.startsWith("image/")) {
        throw new Error(`/_next/image: ${image?.status}`);
      }
    });

    await step("quit stops the app and both children", async () => {
      child.kill("SIGTERM");
      await waitFor("the app to quit", 20_000, async () => {
        const open = await Promise.all(PORTS.map(portOpen));
        return exited !== undefined && !open.some(Boolean);
      });
    });
  } catch (error) {
    console.error(`FAILED: ${error.message}`);
    if (error.stderr) console.error(String(error.stderr).slice(-4000));
    if (output.length > 0) console.error(`--- app output ---\n${output.join("").slice(-12_000)}`);
    throw error;
  } finally {
    if (child?.pid) {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // Already gone.
      }
    }
    rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const outDir = path.resolve(process.argv[2] ?? path.join(desktopRoot, "release"));
  // A last resort: nothing may keep the release job waiting.
  setTimeout(() => {
    console.error("FAILED: the smoke did not finish in time");
    process.exit(1);
  }, TOTAL_MS + 30_000).unref();
  smoke(outDir).then(
    () => process.exit(0),
    () => process.exit(1),
  );
}
