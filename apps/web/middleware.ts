import { NextResponse } from "next/server";
import { contentSecurityPolicy, cspHeaderName } from "./utils/csp";

/**
 * Sets only the Content-Security-Policy, per request: `headers()` in next.config is baked in
 * at build time and can't see the desktop remote target, which Electron passes to the web
 * server's env at start (docs/ops/security-posture.md §4).
 */
export function middleware(): NextResponse {
  // Each NEXT_PUBLIC_* spelled out: the build inlines them, the packaged server has no such env.
  const env = {
    NODE_ENV: process.env.NODE_ENV,
    NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL,
    NEXT_PUBLIC_REMOTE_API_URL: process.env.NEXT_PUBLIC_REMOTE_API_URL,
    NEXT_PUBLIC_CANVAS_URL: process.env.NEXT_PUBLIC_CANVAS_URL,
    NEXT_PUBLIC_REMOTE_CANVAS_URL: process.env.NEXT_PUBLIC_REMOTE_CANVAS_URL,
    ZIBBY_DESKTOP_REMOTE_API_URL: process.env.ZIBBY_DESKTOP_REMOTE_API_URL,
    ZIBBY_CSP_REPORT_ONLY: process.env.ZIBBY_CSP_REPORT_ONLY,
  };
  const res = NextResponse.next();
  res.headers.set(cspHeaderName(env), contentSecurityPolicy(env));
  return res;
}

// Documents and route handlers; static chunks and images need no policy.
export const config = {
  matcher: ["/((?!_next/static|_next/image).*)"],
};
