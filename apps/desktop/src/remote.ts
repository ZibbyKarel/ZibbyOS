import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { INSTANCE_COOKIE, INSTANCE_HEADER } from "./instanceToken";

/**
 * Remote mode (todo-40): the instances this app can point its web at, and which one is
 * active. Lives at `userData/remote-instances.json` (0600). `token` is always ciphertext
 * from the codec (safeStorage in main), never the plaintext instance token.
 */
export interface RemoteStore {
  active: string | null;
  local: { instanceId: string; name: string } | null;
  instances: Array<{ instanceId: string; name: string; apiUrl: string; token: string }>;
}

export interface TokenCodec {
  encrypt(s: string): string;
  decrypt(s: string): string;
}

export function emptyRemoteStore(): RemoteStore {
  return { active: null, local: null, instances: [] };
}

const isStr = (v: unknown): v is string => typeof v === "string";

/** A missing, corrupt or misshapen file is an empty store; this never throws. */
export function loadRemoteStore(file: string): RemoteStore {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return emptyRemoteStore();
  }
  const s = raw as Partial<Record<keyof RemoteStore, unknown>> | null;
  if (!s || typeof s !== "object" || Array.isArray(s) || !Array.isArray(s.instances)) {
    return emptyRemoteStore();
  }
  const local = s.local as { instanceId?: unknown; name?: unknown } | null | undefined;
  return {
    active: isStr(s.active) ? s.active : null,
    local:
      local && isStr(local.instanceId) && isStr(local.name)
        ? { instanceId: local.instanceId, name: local.name }
        : null,
    instances: (s.instances as Array<Record<string, unknown> | null>).flatMap((r) => {
      if (!r || !isStr(r.instanceId) || !isStr(r.name) || !isStr(r.apiUrl) || !isStr(r.token)) {
        return [];
      }
      // A hand-edited apiUrl that doesn't parse would crash every remote boot; drop the entry.
      const apiUrl = normalizeApiUrl(r.apiUrl);
      return apiUrl ? [{ instanceId: r.instanceId, name: r.name, apiUrl, token: r.token }] : [];
    }),
  };
}

/** Atomic write, 0600 on the file whether it is new or already existed. */
export function saveRemoteStore(file: string, store: RemoteStore): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(store, null, 2), { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, file);
}

/** An http(s) URL without userinfo, reduced to its origin; anything else is null. */
export function normalizeApiUrl(input: string): string | null {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  return url.origin;
}

/**
 * Asks `apiUrl` who it is, with the token. `redirect: "error"` so the token never follows
 * a redirect to another host. Only a 401 means a wrong token; everything else that is not
 * a valid identity body is "unreachable".
 */
export async function verifyInstance(
  apiUrl: string,
  token: string,
  fetchImpl: typeof fetch = fetch,
): Promise<
  { ok: true; instanceId: string; name: string } | { ok: false; error: "token" | "unreachable" }
> {
  try {
    const res = await fetchImpl(`${apiUrl}/api/machine/identity`, {
      headers: { [INSTANCE_HEADER]: token },
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    if (res.status === 401) return { ok: false, error: "token" };
    if (!res.ok) return { ok: false, error: "unreachable" };
    const body = (await res.json()) as { id?: unknown; name?: unknown; hostname?: unknown } | null;
    if (
      !body ||
      !isStr(body.id) ||
      !body.id ||
      !(body.name === null || isStr(body.name)) ||
      !isStr(body.hostname)
    ) {
      return { ok: false, error: "unreachable" };
    }
    return { ok: true, instanceId: body.id, name: body.name || body.hostname };
  } catch {
    return { ok: false, error: "unreachable" };
  }
}

/** Replaces the record with the same instanceId (or appends), encrypting the token. */
export function upsertInstance(
  store: RemoteStore,
  rec: { instanceId: string; name: string; apiUrl: string; token: string },
  codec: TokenCodec,
): RemoteStore {
  const entry = {
    instanceId: rec.instanceId,
    name: rec.name,
    apiUrl: rec.apiUrl,
    token: codec.encrypt(rec.token),
  };
  const others = store.instances.filter((i) => i.instanceId !== rec.instanceId);
  return { ...store, instances: [...others, entry] };
}

/** The active remote with its decrypted token; an unknown id or a failed decrypt is local (null). */
export function activeInstance(
  store: RemoteStore,
  codec: TokenCodec,
): { instanceId: string; name: string; apiUrl: string; token: string } | null {
  const rec = store.instances.find((i) => i.instanceId === store.active);
  if (!rec) return null;
  try {
    const token = codec.decrypt(rec.token);
    return token ? { instanceId: rec.instanceId, name: rec.name, apiUrl: rec.apiUrl, token } : null;
  } catch {
    return null;
  }
}

/**
 * Whether a request on the default session gets the remote token header. Only requests to
 * exactly the remote origin, and then only:
 * - top-level GET navigations (they only happen in the guarded API window), or
 * - a `subFrame` GET whose embedder (`parentOrigin`) is the web or the remote origin. For a
 *   subFrame Electron reports the navigating child as `details.frame` (smoke, Electron 34 and 45.8.3):
 *   its origin is `"null"` for a `sandbox=""` preview and whatever a foreign frame left in it
 *   for a named target, so only the parent counts. Never `top`: a foreign frame's nested
 *   iframe has the web as its top.
 * - any other request (fetch, EventSource, img) whose frame is on the web or remote origin.
 */
export function shouldInjectToken(
  d: {
    url: string;
    method: string;
    resourceType: string;
    frameOrigin?: string;
    parentOrigin?: string;
  },
  remoteOrigin: string,
  webOrigin: string,
): boolean {
  let origin: string;
  try {
    origin = new URL(d.url).origin;
  } catch {
    return false;
  }
  if (origin !== remoteOrigin) return false;
  const trusted = (o: string | undefined) => o === webOrigin || o === remoteOrigin;
  if (d.resourceType === "mainFrame") return d.method === "GET";
  if (d.resourceType === "subFrame") return d.method === "GET" && trusted(d.parentOrigin);
  return trusted(d.frameOrigin);
}

/**
 * Injects the remote instance token as the `x-zibby-instance-token` header on `ses`
 * (the default session only; the side-panel browser's `zibby-web` partition never gets it).
 * The listener sees every request, redirect hops included, and strips the header from any
 * request that may not carry it, so a redirect off the remote origin never forwards it.
 * Re-running replaces the listener, so a new token takes effect at once.
 */
export function installRemoteAuth(
  ses: Pick<Electron.Session, "webRequest">,
  apiUrl: string,
  token: string,
  webOrigin: string,
): void {
  const remoteOrigin = new URL(apiUrl).origin;
  ses.webRequest.onBeforeSendHeaders({ urls: ["<all_urls>"] }, (details, callback) => {
    let frameOrigin: string | undefined;
    let parentOrigin: string | undefined;
    try {
      frameOrigin = details.frame?.origin;
      parentOrigin = details.frame?.parent?.origin;
    } catch {
      // a disposed frame throws; treat it as unknown
    }
    const inject = shouldInjectToken(
      {
        url: details.url,
        method: details.method,
        resourceType: details.resourceType,
        frameOrigin,
        parentOrigin,
      },
      remoteOrigin,
      webOrigin,
    );
    const requestHeaders = Object.fromEntries(
      Object.entries(details.requestHeaders).filter(([k]) => k.toLowerCase() !== INSTANCE_HEADER),
    );
    if (inject) requestHeaders[INSTANCE_HEADER] = token;
    callback({ requestHeaders });
  });
}

/**
 * The instance token for the web, in both modes: never as a cookie (a `localhost` cookie
 * ignores ports, so every localhost listener the window requests would receive it), but as
 * the header {@link installRemoteAuth} injects for exactly `apiUrl`. Removes the cookie older
 * versions stored. `token` null (none resolved) only removes it: the web shows Unlock.
 */
export async function installInstanceAuth(
  ses: Pick<Electron.Session, "webRequest" | "cookies">,
  apiUrl: string,
  token: string | null,
  webOrigin: string,
): Promise<void> {
  await ses.cookies
    // The cookie had Path=/api: removal matches by URL, so name a URL on that path.
    .remove(`${new URL(apiUrl).origin}/api`, INSTANCE_COOKIE)
    .catch((err: unknown) =>
      console.warn(`[desktop] old instance cookie not removed: ${String(err)}`),
    );
  if (token) installRemoteAuth(ses, apiUrl, token, webOrigin);
}
