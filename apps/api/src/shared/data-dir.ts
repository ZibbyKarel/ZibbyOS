import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

/**
 * The per-user ZibbyOS home: `~/Library/Application Support/ZibbyOS`. It lives
 * OUTSIDE any repo checkout on purpose — the packaged ZibbyOS.app and the dev
 * server both default to it, so they share one data tree while the repo they
 * edit stays free of live state (an agent editing the checkout must never be
 * editing the data the running instance reads).
 */
export function zibbyHome(): string {
  return path.join(os.homedir(), "Library", "Application Support", "ZibbyOS");
}

/**
 * The single data-root switch. Every file-backed store lives under one base
 * directory; `ZIBBY_DATA_DIR` repoints them all at once — e.g. a test root vs.
 * the live root — it is the only path switch
 * stores have. A relative
 * `ZIBBY_DATA_DIR` is resolved against the cwd, so `ZIBBY_DATA_DIR=.zibby/data-test`
 * from the repo root lands in the repo's test fixture tree.
 *
 * Unset → the shared live root `<zibbyHome>/data`.
 *
 * Runtime state (runs, activity, approvals, locks, ledgers, credentials) always
 * lives here; operator-authored recipes may live elsewhere — see
 * {@link resolveRecipesRoot}.
 */
export function resolveDataRoot(): string {
  const root = process.env.ZIBBY_DATA_DIR;
  if (root) return path.resolve(root);

  // Tripwire (Phase 12.5): under the test runner the global `vitest.setup.ts`
  // always pins `ZIBBY_DATA_DIR` at a temp root. Reaching here without one means
  // a suite booted before the setup, or the setup was removed — refuse the live
  // data root loudly rather than silently reading/writing real data.
  if (process.env.VITEST) {
    throw new Error(
      "resolveDataRoot: refusing the live data root under VITEST — " +
        "set ZIBBY_DATA_DIR (vitest.setup.ts does this globally). This guards " +
        "against tests touching real data (Phase 12.5).",
    );
  }

  return path.join(zibbyHome(), "data");
}

/** Join sub-path segments onto the resolved data root. */
export function dataDir(...segments: string[]): string {
  return path.join(resolveDataRoot(), ...segments);
}

/**
 * The default recipes location: `~/Documents/AI/ZibbyOS/recipes`, normally a symlink to the
 * clone of the private `zibby-recipes` git repo (which is also a Claude Code plugin).
 */
export const DEFAULT_RECIPES_DIR = path.join(os.homedir(), "Documents", "AI", "ZibbyOS", "recipes");

/** The former recipes clone location, still read as a fallback when the default is missing. */
export const LEGACY_RECIPES_DIR = path.join(os.homedir(), "AI", "ZibbyOS", "recipes");

/** Recipe kinds that sit at the recipes root (shared with the Claude Code plugin layout). */
const PLUGIN_KINDS = new Set(["agents", "skills"]);

/**
 * Root of the recipes: operator-authored definitions (agents, workflows, skills,
 * automations, departments, teams, commands, hooks, mcp-servers, companies).
 * Runtime state (runs, activity, approvals, locks, ledgers, credentials) NEVER
 * goes here — it is a git checkout shared across machines.
 *
 * Order: the operator's `recipesPath` from the machine config (Settings); `ZIBBY_RECIPES_DIR`; an explicit `ZIBBY_DATA_DIR` / VITEST (isolated
 * roots keep recipes inside their root); `~/Documents/AI/ZibbyOS/recipes` if it
 * is a directory (a dangling symlink is not); else the legacy `~/AI/ZibbyOS/recipes` likewise;
 * else the data root. Layout under the root: see {@link recipesDir}.
 */
export function resolveRecipesRoot(configFile?: string): string {
  const configured = configuredRecipesPath(configFile);
  if (configured) return configured;
  const explicit = process.env.ZIBBY_RECIPES_DIR;
  if (explicit) return path.resolve(explicit);
  if (process.env.ZIBBY_DATA_DIR || process.env.VITEST) return resolveDataRoot();
  for (const dir of [DEFAULT_RECIPES_DIR, LEGACY_RECIPES_DIR]) {
    try {
      if (fs.statSync(dir).isDirectory()) return dir;
    } catch {
      // missing or dangling → next candidate
    }
  }
  return resolveDataRoot();
}

/** The recipes keys of the machine config, read fresh. Missing/garbage config → `{}`. */
export function readRecipesConfig(configFile?: string): {
  recipesPath?: string;
  recipesRemote?: string;
} {
  try {
    const raw = JSON.parse(fs.readFileSync(configFile ?? machineConfigFile(), "utf8")) as Record<
      string,
      unknown
    >;
    const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
    const recipesPath = str(raw.recipesPath);
    const recipesRemote = str(raw.recipesRemote);
    return {
      ...(recipesPath ? { recipesPath } : {}),
      ...(recipesRemote ? { recipesRemote } : {}),
    };
  } catch {
    return {};
  }
}

const recipesPathByConfig = new Map<string, string | undefined>();

/**
 * The configured recipes checkout, fixed at its first read per config file: stores bind
 * their directories at boot, so a later edit applies only after a restart.
 */
export function configuredRecipesPath(configFile?: string): string | undefined {
  let file: string;
  try {
    file = configFile ?? machineConfigFile();
  } catch {
    return undefined; // no data root (test tripwire) → no config
  }
  if (!recipesPathByConfig.has(file)) {
    const p = expandHome(readRecipesConfig(file).recipesPath ?? "");
    recipesPathByConfig.set(file, path.isAbsolute(p) ? path.resolve(p) : undefined);
  }
  return recipesPathByConfig.get(file);
}

/** Why `input` can't be the recipes checkout, or `undefined` when it can. */
export function recipesPathError(input: string): string | undefined {
  const expanded = expandHome(input);
  if (!path.isAbsolute(expanded)) return "The recipes path must be absolute or start with ~/.";
  const real = (p: string): string => {
    try {
      return fs.realpathSync(p);
    } catch {
      const parent = path.dirname(p);
      return parent === p ? p : path.join(real(parent), path.basename(p));
    }
  };
  const target = real(path.resolve(expanded));
  for (const [name, root] of [
    ["data", resolveDataRoot()],
    ["ZibbyOS install", installRoot()],
  ] as const) {
    // A derived install root of `/` (odd `ZIBBY_DATA_DIR`) would reject every path.
    if (path.dirname(root) === root) continue;
    const rel = path.relative(real(root), target);
    if (rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel)))
      return `The recipes path must not be inside the ${name} folder.`;
  }
  return undefined;
}

/**
 * Join sub-path segments onto the resolved recipes root. `agents` and `skills`
 * live at `<root>/<kind>/…` (the Claude Code plugin layout); every other kind is
 * ZibbyOS-only and lives at `<root>/zibbyos/<kind>/…`.
 */
export function recipesDir(...segments: string[]): string {
  const [kind, ...rest] = segments;
  const root = resolveRecipesRoot();
  if (kind === undefined) return root;
  return PLUGIN_KINDS.has(kind)
    ? path.join(root, kind, ...rest)
    : path.join(root, "zibbyos", kind, ...rest);
}

/**
 * The Obsidian vault (second brain). Order: `TEST_VAULT_DIR` (tests only — the operator never sets it; the vault is chosen in Settings → Runtime → Mozek); an isolated root
 * (`ZIBBY_DATA_DIR` / VITEST — keeps the vault inside that root, so an isolated
 * run can never write the real vault or read the operator's config); the
 * operator's `vaultPath` from the machine config (`~/` expanded); else
 * `~/Documents/AI/Vault` (iCloud-synced). A missing/garbage config is ignored.
 * Read synchronously — the vault dir is injected once at boot, so a change
 * applies after a restart.
 */
export function resolveVaultDir(configFile: string = machineConfigFile()): string {
  const explicit = process.env.TEST_VAULT_DIR;
  if (explicit) return path.resolve(explicit);
  if (process.env.ZIBBY_DATA_DIR || process.env.VITEST) return dataDir("vault");
  try {
    const { vaultPath } = JSON.parse(fs.readFileSync(configFile, "utf8")) as {
      vaultPath?: unknown;
    };
    if (typeof vaultPath === "string" && vaultPath.trim())
      return path.resolve(expandHome(vaultPath.trim()));
  } catch {
    // no/garbage config → default
  }
  return path.join(os.homedir(), "Documents", "AI", "Vault");
}

/** The per-machine config file (same path `MachineConfigModule` provides). */
export function machineConfigFile(): string {
  return dataDir("machine", "config.json");
}

/**
 * Default root for run deliverables (books, models, reports as files). An explicit
 * `ZIBBY_DATA_DIR` / VITEST keeps it inside that root so an isolated
 * run can never write the operator's real `~/Documents/AI/Generated`. The operator's
 * per-machine override (`MachineConfig.generatedRoot`) is layered on top by
 * `MachineConfigStore`; this is only the fallback it seeds from.
 */
export function resolveGeneratedDir(): string {
  if (process.env.ZIBBY_DATA_DIR || process.env.VITEST) return dataDir("generated");
  return path.join(os.homedir(), "Documents", "AI", "Generated");
}

/** Expand a leading `~` / `~/` to the home dir; everything else is returned as is. */
export function expandHome(p: string): string {
  if (p === "~") return os.homedir();
  return p.startsWith("~/") ? path.join(os.homedir(), p.slice(2)) : p;
}

/**
 * Resolve a sink target against the generated root: `~/…` and absolute paths are
 * explicit overrides, a relative one lands under `root`. Returns `null` when a
 * relative target would escape `root` (a `..` segment).
 */
export function resolveUnderGeneratedRoot(root: string, target: string): string | null {
  const expanded = expandHome(target);
  if (path.isAbsolute(expanded)) return expanded;
  const base = path.resolve(expandHome(root));
  const resolved = path.resolve(base, expanded);
  return resolved === base || resolved.startsWith(base + path.sep) ? resolved : null;
}

/**
 * Phase 76 — the ZibbyOS install root: the source checkout ZibbyOS runs from (and
 * develops itself in). `ZIBBY_SOURCE_ROOT` wins — the packaged app sets it to the
 * checkout it was built from, since its own code lives inside the .app bundle.
 * Otherwise an explicit `ZIBBY_DATA_DIR` keeps the legacy `<root>/.zibby/data`
 * arithmetic (two levels up), and a plain dev run resolves the repo from this
 * file's location (`apps/api/src/shared` → four levels up).
 */
export function installRoot(): string {
  const source = process.env.ZIBBY_SOURCE_ROOT;
  if (source) return path.resolve(source);
  if (process.env.ZIBBY_DATA_DIR) return path.resolve(resolveDataRoot(), "..", "..");
  return path.resolve(__dirname, "..", "..", "..", "..");
}

/**
 * Phase 76 — the default per-machine clone root when no `MachineConfig`
 * override exists: the parent folder of the ZibbyOS install root, so a fresh
 * clone of project `<id>` lands as a sibling of the ZibbyOS repo itself
 * (`<installRoot>/../<id>`), not inside it.
 */
export function defaultCloneRoot(): string {
  return path.resolve(installRoot(), "..");
}
