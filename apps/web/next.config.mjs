import path from "node:path";
import { fileURLToPath } from "node:url";
import createNextIntlPlugin from "next-intl/plugin";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Path is relative to cwd. next-intl's Turbopack integration resolves it against
// process.cwd() (and rejects absolute paths), so `web:dev` runs from apps/web — see
// the script in the root package.json. Webpack (build/start) resolves it against the
// project dir, so those keep running from the repo root unchanged.
const withNextIntl = createNextIntlPlugin("./i18n/request.ts");

/** `url`'s origin, or null for an unset / blank / unparsable value (desktop staging blanks the remote ones). */
function originOf(url) {
  try {
    return url ? new URL(url).origin : null;
  } catch {
    return null;
  }
}

/**
 * The origins the browser talks to, from the same build-time env the client uses
 * (state/api.ts, features/canvas/canvasUrl.ts): the API (fetch, SSE, file/PDF previews,
 * images), the remote (tailnet) API, and the canvas listener (API port + 1 unless
 * NEXT_PUBLIC_CANVAS_URL is set) with its per-canvas `<id>.canvas.localhost` hosts.
 */
function backendOrigins() {
  const api = [process.env.NEXT_PUBLIC_API_URL, process.env.NEXT_PUBLIC_REMOTE_API_URL]
    .map(originOf)
    .filter(Boolean);
  const local = originOf(process.env.NEXT_PUBLIC_API_URL);
  let canvasLocal = originOf(process.env.NEXT_PUBLIC_CANVAS_URL);
  if (!canvasLocal && local) {
    const u = new URL(local);
    u.port = String(Number(u.port || (u.protocol === "https:" ? 443 : 80)) + 1);
    canvasLocal = u.origin;
  }
  const canvas = [canvasLocal, originOf(process.env.NEXT_PUBLIC_REMOTE_CANVAS_URL)].filter(Boolean);
  if (canvasLocal) {
    const u = new URL(canvasLocal);
    canvas.push(`${u.protocol}//*.canvas.localhost${u.port ? `:${u.port}` : ""}`);
  }
  return { api, canvas };
}

/**
 * The Content Security Policy, shipped as Report-Only (violations show in the browser
 * console, nothing is blocked). See docs/ops/security-posture.md §4, which also has the
 * one-line change to enforce it.
 */
export function contentSecurityPolicy(dev = process.env.NODE_ENV === "development") {
  const { api, canvas } = backendOrigins();
  const self = ["'self'", ...api];
  return [
    "default-src 'self'",
    // App Router bootstraps with inline scripts (no nonce); dev (React refresh) also evals.
    `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ""}`,
    // DS components set inline style attributes.
    "style-src 'self' 'unsafe-inline'",
    // next/font self-hosts Geist.
    "font-src 'self'",
    `img-src ${[...self, "data:", "blob:"].join(" ")}`,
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

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // The desktop staging build (apps/desktop/scripts/stage-resources.mjs) sets
  // NEXT_DIST_DIR=.next-desktop so packaging ZibbyOS.app never overwrites the
  // `.next` a running `pnpm web:dev` is serving from.
  distDir: process.env.NEXT_DIST_DIR ?? ".next",
  transpilePackages: ["@zibby/design-system"],
  // Statically typed links: `<Link href>` / `router.push()` and our route
  // constants (state/config.ts) are checked against the real app routes, so a
  // typo like "/overviw" fails `tsc`. Generated into `.next/types` (already on
  // the tsconfig `include`); run `next typegen` or any dev/build to refresh.
  typedRoutes: true,
  // Emits a minimal, self-contained `.next/standalone` server (traced deps
  // only) alongside the normal build — used to bundle the web app into the
  // Electron desktop package. Doesn't change `next dev`/`next start` for
  // anyone not consuming that output. outputFileTracingRoot points at the
  // pnpm workspace root so tracing correctly follows workspace packages
  // (@zibby/design-system etc.) instead of stopping at apps/web.
  output: "standalone",
  outputFileTracingRoot: path.join(__dirname, "../.."),
  // Evaluated at build time (baked into routes-manifest.json), so the packaged app gets the
  // desktop staging env. X-Frame-Options is SAMEORIGIN, not DENY: the chat page panel
  // frames the app's own pages.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "Content-Security-Policy-Report-Only", value: contentSecurityPolicy() },
        ],
      },
    ];
  },
};

export default withNextIntl(nextConfig);
