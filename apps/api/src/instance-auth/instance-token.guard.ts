import {
  type CanActivate,
  type ExecutionContext,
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
    if (skip) return true;
    const req = context.switchToHttp().getRequest<{ headers: RequestHeaders }>();
    if (tokensMatch(this.tokens.token(), presentedToken(req.headers))) return true;
    throw instanceTokenRequired();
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
