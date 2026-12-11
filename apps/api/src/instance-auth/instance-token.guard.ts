import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  SetMetadata,
  UnauthorizedException,
} from "@nestjs/common";
import type { Reflector } from "@nestjs/core";
import {
  INSTANCE_TOKEN_COOKIE,
  INSTANCE_TOKEN_ERROR_CODE,
  INSTANCE_TOKEN_HEADER,
} from "@zibby/contracts";
import { tokensMatch } from "../shared/token-file";
import type { InstanceTokenService } from "./instance-token.service";

export const SKIP_INSTANCE_AUTH = "zibby:skip-instance-auth";

/**
 * Exempts a controller (or handler) from the instance guard. Only for routes with their
 * own credential (the MCP callbacks' per-boot bearer) or none by design (`/api/health`).
 * The route-coverage e2e pins the exempt set.
 */
export const SkipInstanceAuth = (): ClassDecorator & MethodDecorator =>
  SetMetadata(SKIP_INSTANCE_AUTH, true);

/** Set by the guard on an exempt route's request: whether it presented the instance token. */
export const INSTANCE_AUTHED = "zibbyInstanceAuthed";
export interface InstanceAuthMark {
  [INSTANCE_AUTHED]?: boolean;
}

/**
 * An exempt route's caller lacks the instance token. `false` only when the guard ran and the
 * token did not match; without the guard (a test app that skips `applyInstanceAuth`) it is
 * unknown, and callers treat it as authorized like every other route there.
 */
export function lacksInstanceToken(req: InstanceAuthMark): boolean {
  return req[INSTANCE_AUTHED] === false;
}

const COOKIE_RE = new RegExp(`(?:^|;\\s*)${INSTANCE_TOKEN_COOKIE}=([^;]*)`);

/** `res.cookie` URL-encodes the value; a raw (desktop-set) value decodes to itself. */
function cookieValue(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export type RequestHeaders = Record<string, string | string[] | undefined>;

/**
 * The token a request presents: the `x-zibby-instance-token` header, else (unless
 * `headerOnly`) the `zibby_instance` cookie. A present header always wins, even a wrong one.
 */
export function presentedToken(
  headers: RequestHeaders,
  { headerOnly = false }: { headerOnly?: boolean } = {},
): string | undefined {
  const header = headers[INSTANCE_TOKEN_HEADER];
  if (typeof header === "string") return header;
  const cookie = headers.cookie;
  if (headerOnly || typeof cookie !== "string") return undefined;
  return cookieValue(COOKIE_RE.exec(cookie)?.[1]);
}

/** The browser origins the API serves: CORS_ORIGIN (comma-separated), default the Next dev server. */
export function allowedOrigins(env: NodeJS.ProcessEnv = process.env): string[] {
  return (env.CORS_ORIGIN ?? "http://localhost:3000").split(",");
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Whether a cookie-authenticated request may change state. The cookie is SameSite=Strict, but
 * every port of one host is same-site, so a page on another localhost port (or tailnet port)
 * could submit a form with it. Browsers always send `Origin` on such a write: it must be an
 * allowed origin, or the browser must say the request is same-origin (`Sec-Fetch-Site`, which
 * page script cannot set). No `Origin` and no cross-origin `Sec-Fetch-Site` is a non-browser
 * client (curl), which holds the token anyway.
 */
export function cookieWriteAllowed(method: string | undefined, headers: RequestHeaders): boolean {
  if (SAFE_METHODS.has((method ?? "GET").toUpperCase())) return true;
  const site = headers["sec-fetch-site"];
  if (site === "same-origin") return true;
  const origin = headers.origin;
  if (typeof origin === "string") return allowedOrigins().includes(origin);
  return site !== "cross-site" && site !== "same-site";
}

/** The instance 401 (the web tells it from an operator-token 401 by `code`). */
export function instanceTokenRequired(): UnauthorizedException {
  return new UnauthorizedException({
    message: "This ZibbyOS instance requires its access token.",
    code: INSTANCE_TOKEN_ERROR_CODE,
  });
}

/**
 * The outer layer (todo-39): every route needs this machine's instance token, as the
 * `x-zibby-instance-token` header or the `zibby_instance` cookie. No loopback bypass
 * (tailscale serve makes the phone look like loopback), no query token. Applied
 * globally by `applyInstanceAuth`, not as an APP_GUARD.
 */
export class InstanceTokenGuard implements CanActivate {
  constructor(
    private readonly tokens: InstanceTokenService,
    private readonly reflector: Reflector,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const skip = this.reflector.getAllAndOverride<boolean | undefined>(SKIP_INSTANCE_AUTH, [
      context.getHandler(),
      context.getClass(),
    ]);
    const req = context
      .switchToHttp()
      .getRequest<{ headers: RequestHeaders; method?: string } & InstanceAuthMark>();
    const authed = tokensMatch(this.tokens.token(), presentedToken(req.headers));
    if (skip) {
      // An exempt route still learns whether the caller holds the token (health detail).
      req[INSTANCE_AUTHED] = authed;
      return true;
    }
    if (!authed) throw instanceTokenRequired();
    // The header token cannot ride a cross-origin form; only the ambient cookie needs the check.
    const viaCookie = typeof req.headers[INSTANCE_TOKEN_HEADER] !== "string";
    if (viaCookie && !cookieWriteAllowed(req.method, req.headers)) {
      throw new ForbiddenException("Cookie-authenticated writes must come from an allowed origin.");
    }
    return true;
  }
}

/**
 * The same instance check as Express middleware, for routes outside Nest's guards (the
 * Swagger `/docs`). The cookie is scoped to `/api`, so a browser reaches `/docs` only with the
 * `x-zibby-instance-token` header.
 */
export function requireInstanceToken(tokens: Pick<InstanceTokenService, "token">) {
  return (
    req: { headers: RequestHeaders },
    res: { status: (code: number) => { json: (body: unknown) => unknown } },
    next: () => void,
  ): void => {
    if (tokensMatch(tokens.token(), presentedToken(req.headers))) return next();
    const err = instanceTokenRequired();
    res.status(err.getStatus()).json(err.getResponse());
  };
}
