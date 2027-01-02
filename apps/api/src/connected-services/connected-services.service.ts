import { execFile } from "node:child_process";
import { existsSync, promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";
import { Inject, Injectable, Logger } from "@nestjs/common";
import type {
  ConnectedService,
  CreateConnectedService,
  UpdateConnectedService,
} from "@zibby/contracts";
import { z } from "zod";
import {
  SERVICE_BROWSER_PREFIX,
  agentChromeArgs,
  liveBrowserArgs,
  playwrightMcpCommand,
  profileInUse,
  serviceBrowserMcpServer,
} from "../browser-live/browser-live";
import { mcpStateFile, mutateMachineState } from "../shared/machine-state";

const execFileP = promisify(execFile);

export const CONNECTED_SERVICES_DIR = Symbol("CONNECTED_SERVICES_DIR");
export const BROWSER_PROFILES_DIR = Symbol("BROWSER_PROFILES_DIR");
export const MCP_SERVERS_DIR = Symbol("MCP_SERVERS_DIR");
export const CHROME_LAUNCHER = Symbol("CHROME_LAUNCHER");

/**
 * Opens a headed Google Chrome with the given args: the same app and flags playwright-mcp's
 * default `chrome` channel runs the agents on (see `agentChromeArgs`), not the default browser.
 */
export type ChromeLauncher = (args: string[]) => Promise<void>;

/**
 * `-n` starts a NEW Chrome instance; together with its own `--user-data-dir` the service gets a
 * separate window/Dock icon on its own profile instead of a tab in the operator's running Chrome.
 */
export const openChrome: ChromeLauncher = async (args) => {
  await execFileP("open", ["-na", "Google Chrome", "--args", ...args]);
};

const DefinitionSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  landingUrl: z.string().url(),
  loginUrl: z.string().url(),
  iconUrl: z.string().url().optional(),
  profile: z
    .string()
    .regex(/^[A-Za-z0-9._-]+$/)
    .refine((p) => p !== "." && p !== "..", "profile must be a plain directory name"),
  authCookies: z.array(z.object({ host: z.string().min(1), names: z.array(z.string().min(1)) })),
  /** Id of the MCP server file this service generated; only that one is removed on delete. */
  mcpServer: z
    .string()
    .regex(/^playwright-[a-z0-9-]+$/)
    .optional(),
});
export type ServiceDefinition = z.infer<typeof DefinitionSchema>;

export class ConnectedServiceNotFoundError extends Error {
  constructor(id: string) {
    super(`Connected service "${id}" not found`);
  }
}

export class ConnectedServiceExistsError extends Error {
  constructor(id: string) {
    super(`Connected service "${id}" already exists`);
  }
}

/** Chrome `expires_utc`: microseconds since 1601-01-01. */
const chromeToUnixMs = (v: number) => v / 1000 - 11644473600000;

/** Cookies that say nothing about being signed in: analytics, consent banners, anti-bot, locale. */
export const NON_AUTH_COOKIE_PATTERNS: RegExp[] = [
  /^_ga/,
  /^_gid$/,
  /^_gat/,
  /^_gcl/,
  /^_fbp$/,
  /^_fbc$/,
  /^_tt_/,
  /^_tw/,
  /^_pin/,
  /^_hj/,
  /^_cl(ck|sk)$/,
  /^__cf_bm$/,
  /^cf_clearance$/,
  /^__cfruid$/,
  /^_cfuvid$/,
  /consent/i,
  /gdpr/i,
  /^notice_/i,
  /^cookie(yes|law|_?notice)/i,
  /^Optanon/,
  /^euconsent/,
  /^ph_/,
  /posthog/i,
  /^ajs_/,
  /^mp_/,
  /^amp_/i,
  /^_dd_s$/,
  /^intercom-/,
  /^client-uid$/,
  /^(lang|locale|language|NEXT_LOCALE)$/i,
];

export function isNonAuthCookie(name: string): boolean {
  return NON_AUTH_COOKIE_PATTERNS.some((p) => p.test(name));
}

/**
 * The profile's cookie DB: `Default/Network/Cookies` (Chrome 96+, what the agents' Chrome writes),
 * else the legacy `Default/Cookies`. Throws ENOENT when neither exists.
 */
async function cookieDb(profilePath: string): Promise<string> {
  const modern = path.join(profilePath, "Default", "Network", "Cookies");
  if (existsSync(modern)) return modern;
  const legacy = path.join(profilePath, "Default", "Cookies");
  await fs.access(legacy);
  return legacy;
}

/**
 * True when the profile's cookie DB holds a persistent, unexpired auth cookie. With `authCookies`,
 * a listed name on the listed host or its subdomains. Without, any persistent unexpired cookie on
 * one of `hosts` (or a related domain) that is not a known analytics/consent/anti-bot cookie.
 * Reads via the system sqlite3 (read-only, immutable: Chrome may hold the lock);
 * any failure (no DB, no sqlite3) reads as disconnected; `onError` hears all but a missing DB.
 */
export async function isConnected(
  profilePath: string,
  authCookies: ServiceDefinition["authCookies"],
  now = Date.now(),
  onError?: (error: unknown) => void,
  hosts: string[] = [],
): Promise<boolean> {
  try {
    const db = await cookieDb(profilePath);
    // `?` and `#` would end the URI path early; escape them.
    const uri = `file:${db.replace(/%/g, "%25").replace(/\?/g, "%3f").replace(/#/g, "%23")}?immutable=1`;
    const { stdout } = await execFileP("/usr/bin/sqlite3", [
      "-readonly",
      "-json",
      uri,
      "select host_key, name, expires_utc, has_expires from cookies",
    ]);
    if (!stdout.trim()) return false;
    const rows = JSON.parse(stdout) as {
      host_key: string;
      name: string;
      expires_utc: number;
      has_expires: number;
    }[];
    return rows.some(
      (r) =>
        r.has_expires === 1 &&
        chromeToUnixMs(r.expires_utc) > now &&
        (authCookies.length
          ? authCookies.some((a) => {
              const host = r.host_key.replace(/^\./, "");
              const want = a.host.replace(/^\./, "");
              // the listed host or its subdomains (`www.`), never a parent domain
              return (host === want || host.endsWith(`.${want}`)) && a.names.includes(r.name);
            })
          : // Without `authCookies`, any long-lived cookie counts except known analytics /
            // consent / anti-bot ones; fill in the definition's `authCookies` for an exact check.
            !isNonAuthCookie(r.name) &&
            hosts.some((h) => {
              const host = r.host_key.replace(/^\./, "");
              // a cookie on `.instagram.com` serves `www.instagram.com` too, so match parents as well
              return host === h || host.endsWith(`.${h}`) || h.endsWith(`.${host}`);
            })),
    );
  } catch (error) {
    // No cookie DB yet = never signed in. Anything else (sqlite3, schema change) is logged.
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") onError?.(error);
    return false;
  }
}

/** The file each loaded definition came from, so an edit rewrites it in place. */
const sourceFile = new WeakMap<ServiceDefinition, string>();

/** Valid definitions from `dir`; invalid files go to `onInvalid`, a missing dir is empty. */
export async function readServiceDefinitions(
  dir: string,
  onInvalid?: (file: string, error: unknown) => void,
): Promise<ServiceDefinition[]> {
  let files: string[];
  try {
    files = (await fs.readdir(dir)).filter((f) => f.endsWith(".json")).sort();
  } catch {
    return [];
  }
  const defs: ServiceDefinition[] = [];
  for (const file of files) {
    try {
      const raw = JSON.parse(await fs.readFile(path.join(dir, file), "utf8"));
      const def = DefinitionSchema.parse(raw);
      sourceFile.set(def, file);
      defs.push(def);
    } catch (error) {
      onInvalid?.(file, error);
    }
  }
  return defs;
}

/** Hostnames of a service (`www.` dropped), so a message that pastes its URL mounts its browser. */
function serviceHosts(def: ServiceDefinition): string[] {
  return [def.loginUrl, def.landingUrl].map((u) =>
    new URL(u).hostname.toLowerCase().replace(/^www\./, ""),
  );
}

const connectedCheck = (
  def: ServiceDefinition,
  profilesDir: string,
  now: number,
  onError?: (error: unknown) => void,
) =>
  isConnected(path.join(profilesDir, def.profile), def.authCookies, now, onError, [
    new URL(def.loginUrl).hostname,
    new URL(def.landingUrl).hostname,
  ]);

/**
 * Headless `zibby-browser-<id>` MCP servers for the signed-in services a chat message MENTIONS
 * (by id or name, case-insensitive), so a chat can work in those accounts. Mounting all of them
 * would add ~25 tools and one process per service to every turn. Without `mention` nothing is
 * mounted. Fail-soft: any error yields `{}`.
 */
export async function connectedServiceBrowsers(
  defsDir: string,
  profilesDir: string,
  configDir: string,
  now = Date.now(),
  onError?: (error: unknown) => void,
  mention = "",
): Promise<Record<string, Record<string, unknown>>> {
  try {
    const text = mention.toLowerCase();
    const defs = (await readServiceDefinitions(defsDir)).filter(
      (d) =>
        /^[A-Za-z0-9_-]+$/.test(d.id) &&
        (text.includes(d.id.toLowerCase()) ||
          text.includes(d.name.toLowerCase()) ||
          serviceHosts(d).some((h) => text.includes(h))),
    );
    const flags = await Promise.all(defs.map((d) => connectedCheck(d, profilesDir, now, onError)));
    return Object.fromEntries(
      defs
        .filter((_, i) => flags[i])
        .map((d) => [
          `${SERVICE_BROWSER_PREFIX}${d.id}`,
          serviceBrowserMcpServer(profilesDir, d.profile, configDir),
        ]),
    );
  } catch (error) {
    onError?.(error);
    return {};
  }
}

@Injectable()
export class ConnectedServicesService {
  private readonly logger = new Logger(ConnectedServicesService.name);

  constructor(
    @Inject(CONNECTED_SERVICES_DIR) private readonly dir: string,
    @Inject(BROWSER_PROFILES_DIR) private readonly profilesDir: string,
    @Inject(MCP_SERVERS_DIR) private readonly mcpDir: string,
    @Inject(CHROME_LAUNCHER) private readonly launch: ChromeLauncher,
  ) {}

  private readonly mcpStateFile = mcpStateFile();

  /** Valid definitions from `dir`; invalid files are logged and skipped, a missing dir is empty. */
  async loadDefinitions(): Promise<ServiceDefinition[]> {
    return readServiceDefinitions(this.dir, (file, error) =>
      this.logger.warn(`Skipping invalid connected-service definition ${file}: ${String(error)}`),
    );
  }

  private async toService(def: ServiceDefinition): Promise<ConnectedService> {
    const { authCookies, mcpServer, ...rest } = def;
    void mcpServer; // internal bookkeeping, not part of the API shape
    const connected = await connectedCheck(def, this.profilesDir, Date.now(), (error) =>
      this.logger.warn(`Cookie check failed for ${def.id}: ${String(error)}`),
    );
    return {
      ...rest,
      authCookies,
      status: connected ? "connected" : "disconnected",
      // only present when true (keeps the payload lean)
      ...(profileInUse(path.resolve(this.profilesDir, def.profile)) ? { profileInUse: true } : {}),
    };
  }

  async list(): Promise<ConnectedService[]> {
    return Promise.all((await this.loadDefinitions()).map((d) => this.toService(d)));
  }

  /** Validates, then writes atomically (tmp + rename) to `dir/<file>`. */
  private async write(def: ServiceDefinition, name: string): Promise<ConnectedService> {
    const valid = DefinitionSchema.parse(def);
    await fs.mkdir(this.dir, { recursive: true });
    const file = path.join(this.dir, name);
    await fs.writeFile(`${file}.tmp`, `${JSON.stringify(valid, null, 2)}\n`);
    await fs.rename(`${file}.tmp`, file);
    return this.toService(valid);
  }

  /** Adds a service: id/profile = slug of the name, landingUrl defaults to the login URL's origin. */
  async create(input: CreateConnectedService): Promise<ConnectedService> {
    const id = input.name
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
    const name = `${id}.json`;
    const taken = existsSync(path.join(this.dir, name));
    if (taken || (await this.loadDefinitions()).some((d) => d.id === id)) {
      throw new ConnectedServiceExistsError(id);
    }
    const mcpServer = `playwright-${id}`;
    const mcpFile = path.join(this.mcpDir, `${mcpServer}.json`);
    // An existing MCP file (hand-written or another service's) is never overwritten: the
    // definition is still created, just without ownership of that file.
    const ownsMcp = await this.writeMcpServer(mcpFile, mcpServer, input.name, id);
    try {
      return await this.write(
        {
          id,
          name: input.name,
          landingUrl: input.landingUrl ?? new URL(input.loginUrl).origin,
          loginUrl: input.loginUrl,
          ...(input.iconUrl ? { iconUrl: input.iconUrl } : {}),
          profile: id,
          authCookies: input.authCookies ?? [],
          ...(ownsMcp ? { mcpServer } : {}),
        },
        name,
      );
    } catch (err) {
      // No definition owns the MCP file we just generated, so remove() could never clean it up.
      if (ownsMcp) await fs.rm(mcpFile, { force: true });
      throw err;
    }
  }

  /** Writes the grantOnly Playwright MCP server for a service's profile; false when the file already exists. */
  private async writeMcpServer(
    file: string,
    mcpServer: string,
    name: string,
    profile: string,
  ): Promise<boolean> {
    if (existsSync(file)) {
      this.logger.warn(`MCP server file ${mcpServer}.json exists, left untouched`);
      return false;
    }
    // Recipes are shared between machines: home-relative paths as `$HOME`.
    const portable = (value: string) =>
      value.startsWith(`${os.homedir()}/`) ? `$HOME${value.slice(os.homedir().length)}` : value;
    const server = {
      id: mcpServer,
      name: `Playwright (${name} profile)`,
      desc: `Headless browser with a persistent profile that stays signed in to ${name} (watch it live in the chat side panel). The operator signs in once in this profile (Connect opens a real window); agents never enter credentials.`,
      type: "stdio",
      command: portable(playwrightMcpCommand()),
      args: [
        ...liveBrowserArgs(this.profilesDir, profile).map(portable),
        "--allow-unrestricted-file-access",
      ],
      grantOnly: true,
    };
    await fs.mkdir(this.mcpDir, { recursive: true });
    // `wx` = never clobber a file that appeared since the check above.
    await fs.writeFile(file, `${JSON.stringify(server, null, 2)}\n`, { flag: "wx" });
    // The operator asked for it here, so it is on for this machine.
    await mutateMachineState(this.mcpStateFile, (state) => {
      state[mcpServer] = { enabled: true };
      return true;
    });
    return true;
  }

  /** Removes the definition and the MCP server file it generated; the browser profile stays. */
  async remove(id: string): Promise<void> {
    const def = (await this.loadDefinitions()).find((d) => d.id === id);
    if (!def) throw new ConnectedServiceNotFoundError(id);
    const owned = def.mcpServer;
    if (owned) {
      await fs.rm(path.join(this.mcpDir, `${owned}.json`), { force: true });
      await mutateMachineState(this.mcpStateFile, (state) =>
        owned in state ? delete state[owned] : false,
      );
    }
    await fs.rm(path.join(this.dir, sourceFile.get(def) ?? `${def.id}.json`));
  }

  /** Edits name/URLs/icon/authCookies; id and profile never change. `iconUrl: null` clears it. */
  async update(id: string, patch: UpdateConnectedService): Promise<ConnectedService> {
    const def = (await this.loadDefinitions()).find((d) => d.id === id);
    if (!def) throw new ConnectedServiceNotFoundError(id);
    const { iconUrl, ...rest } = patch;
    const next: ServiceDefinition = { ...def, ...rest };
    if (iconUrl === null) delete next.iconUrl;
    else if (iconUrl) next.iconUrl = iconUrl;
    return this.write(
      { ...next, id: def.id, profile: def.profile },
      sourceFile.get(def) ?? `${def.id}.json`,
    );
  }

  async connect(id: string): Promise<ConnectedService> {
    const def = (await this.loadDefinitions()).find((d) => d.id === id);
    if (!def) throw new ConnectedServiceNotFoundError(id);
    const profilePath = path.resolve(this.profilesDir, def.profile);
    await fs.mkdir(profilePath, { recursive: true });
    // Already signed in: open the service itself (landing page), not its sign-in page.
    const connected = await connectedCheck(def, this.profilesDir, Date.now(), (error) =>
      this.logger.warn(`Connected check for ${def.id} failed: ${String(error)}`),
    );
    // Same app, flags (mock keychain = same cookie-encryption key) and profile dir as the agents'
    // `zibby-browser-<id>` / `playwright-<id>` (see `agentChromeArgs`). If an agent (or an earlier
    // sign-in window) holds the profile, Chrome hands the URL to that window; `profileInUse` in the
    // result tells the UI so.
    await this.launch(agentChromeArgs(profilePath, connected ? def.landingUrl : def.loginUrl));
    return this.toService(def);
  }
}
