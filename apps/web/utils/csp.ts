/**
 * The web app's Content Security Policy (docs/ops/security-posture.md §4). Pure, no Node
 * APIs: `middleware.ts` (edge runtime) builds it per request from the env below.
 */
export interface CspEnv {
  NODE_ENV?: string;
  /** Build-time (inlined) URLs, the same the client uses (state/api.ts, features/canvas/canvasUrl.ts). */
  NEXT_PUBLIC_API_URL?: string;
  NEXT_PUBLIC_REMOTE_API_URL?: string;
  NEXT_PUBLIC_CANVAS_URL?: string;
  NEXT_PUBLIC_REMOTE_CANVAS_URL?: string;
  /** Run-time: the API the desktop shell points this web at in remote mode (todo-40). */
  ZIBBY_DESKTOP_REMOTE_API_URL?: string;
  /** Run-time: `1` sends the policy as Report-Only again (the way back without a code change). */
  ZIBBY_CSP_REPORT_ONLY?: string;
}

/**
 * Remote hosts whose images the app renders on purpose: GitHub avatars and PR-body images
 * (PrSheet's `isGithubImage`), gitlab.com avatars (uploads or Gravatar).
 */
const IMAGE_HOSTS = [
  "https://github.com",
  "https://*.githubusercontent.com",
  "https://gitlab.com",
  "https://secure.gravatar.com",
];

/** `url`'s origin; null for blank, unparsable or non-http(s) values (`file:`/`data:` origins are "null"). */
function originOf(url: string | undefined): string | null {
  try {
    const u = new URL(url ?? "");
    return u.protocol === "http:" || u.protocol === "https:" ? u.origin : null;
  } catch {
    return null;
  }
}

/** The API origins (fetch, SSE, images, audio, file/PDF previews) and the canvas frame origins. */
function backendOrigins(env: CspEnv): { api: string[]; canvas: string[] } {
  const local = originOf(env.NEXT_PUBLIC_API_URL);
  const api = [
    local,
    originOf(env.NEXT_PUBLIC_REMOTE_API_URL),
    originOf(env.ZIBBY_DESKTOP_REMOTE_API_URL),
  ].filter((o): o is string => o !== null);
  // The canvas listener: NEXT_PUBLIC_CANVAS_URL, else the API port + 1, plus its per-canvas hosts.
  let canvasLocal = originOf(env.NEXT_PUBLIC_CANVAS_URL);
  if (!canvasLocal && local) {
    const u = new URL(local);
    u.port = String(Number(u.port || (u.protocol === "https:" ? 443 : 80)) + 1);
    canvasLocal = u.origin;
  }
  const canvas = [canvasLocal, originOf(env.NEXT_PUBLIC_REMOTE_CANVAS_URL)].filter(
    (o): o is string => o !== null,
  );
  if (canvasLocal) {
    const u = new URL(canvasLocal);
    canvas.push(`${u.protocol}//*.canvas.localhost${u.port ? `:${u.port}` : ""}`);
  }
  return { api: [...new Set(api)], canvas };
}

export function contentSecurityPolicy(env: CspEnv): string {
  const dev = env.NODE_ENV === "development";
  const { api, canvas } = backendOrigins(env);
  const self = ["'self'", ...api];
  return [
    "default-src 'self'",
    // App Router bootstraps with inline scripts (no nonce); dev (React refresh) also evals.
    `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ""}`,
    // DS components set inline style attributes.
    "style-src 'self' 'unsafe-inline'",
    // next/font self-hosts Geist.
    "font-src 'self'",
    // data: = browser screencast frames and uploaded avatars, blob: = generated previews.
    `img-src ${[...self, "data:", "blob:", ...IMAGE_HOSTS].join(" ")}`,
    `media-src ${[...self, "blob:"].join(" ")}`,
    // fetch + EventSource to the API; 'self' covers the dev HMR websocket.
    `connect-src ${self.join(" ")}`,
    // Page panel (own pages), file/PDF previews (API), canvases (own origin per canvas).
    `frame-src ${[...self, ...canvas].join(" ")}`,
    // The web-push service worker (/sw.js).
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    // The page panel frames the app's own pages, so 'self' rather than 'none'.
    "frame-ancestors 'self'",
  ].join("; ");
}

/** Enforced unless `ZIBBY_CSP_REPORT_ONLY=1`. */
export function cspHeaderName(env: CspEnv): string {
  return env.ZIBBY_CSP_REPORT_ONLY === "1"
    ? "Content-Security-Policy-Report-Only"
    : "Content-Security-Policy";
}
