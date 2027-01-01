import path from "node:path";
import { fileURLToPath } from "node:url";
import createNextIntlPlugin from "next-intl/plugin";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Path is relative to cwd: next-intl resolves it against process.cwd() (and rejects
// absolute paths) under Next 16, for Turbopack and webpack alike, so `web:dev`, `web:build`
// and `web:start` all run from apps/web (see the scripts in the root package.json).
const withNextIntl = createNextIntlPlugin("./i18n/request.ts");

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Next 16's dev server otherwise writes an AGENTS.md with agent rules and upgrade notes
  // into apps/web; this repo keeps its own CLAUDE.md files.
  agentRules: false,
  experimental: { agentUpgrade: false },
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
  // frames the app's own pages. The CSP is set per request in middleware.ts (it needs the
  // desktop remote target, known only at server start).
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
        ],
      },
    ];
  },
};

export default withNextIntl(nextConfig);
