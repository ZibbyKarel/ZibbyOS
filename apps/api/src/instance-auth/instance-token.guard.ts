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
    const req = context
      .switchToHttp()
      .getRequest<{ headers: Record<string, string | string[] | undefined> }>();
    const header = req.headers[INSTANCE_TOKEN_HEADER];
    const cookie = req.headers.cookie;
    const got =
      typeof header === "string"
        ? header
        : typeof cookie === "string"
          ? cookieValue(COOKIE_RE.exec(cookie)?.[1])
          : undefined;
    if (tokensMatch(this.tokens.token(), got)) return true;
    throw new UnauthorizedException({
      message: "This ZibbyOS instance requires its access token.",
      code: INSTANCE_TOKEN_ERROR_CODE,
    });
  }
}
