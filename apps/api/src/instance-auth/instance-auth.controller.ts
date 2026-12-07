import { Controller, Req, Res, ServiceUnavailableException } from "@nestjs/common";
import { TsRestHandler, tsRestHandler } from "@ts-rest/nest";
import { INSTANCE_TOKEN_COOKIE, instanceAuthContract } from "@zibby/contracts";
import type { Response } from "express";
import { tokensMatch } from "../shared/token-file";
import { type RequestHeaders, instanceTokenRequired, presentedToken } from "./instance-token.guard";
import { InstanceTokenService } from "./instance-token.service";

const ONE_YEAR_MS = 365 * 24 * 60 * 60 * 1000;

type Req = { headers: RequestHeaders };
type Res = Pick<Response, "cookie" | "setHeader">;

/**
 * Implements `instanceAuthContract`. Every route is behind the instance guard, so a
 * handler only runs for a caller that already holds the token. Creating a session turns
 * the header into the HttpOnly cookie browsers need for SSE, img, iframe and links.
 *
 * The two routes that hand out the token re-check the credential themselves, so they
 * stay closed even when the global guard is not applied (defense in depth).
 *
 * One handler per route: a multi-route `@TsRestHandler` copies the param decorators to
 * its virtual methods but not `@Res`'s passthrough flag, so the response would hang.
 */
@Controller()
export class InstanceAuthController {
  constructor(private readonly tokens: InstanceTokenService) {}

  @TsRestHandler(instanceAuthContract.getInstanceSession)
  getSession() {
    return tsRestHandler(instanceAuthContract.getInstanceSession, async () => ({
      status: 200,
      body: { ok: true as const },
    }));
  }

  @TsRestHandler(instanceAuthContract.createInstanceSession)
  createSession(@Req() req: Req, @Res({ passthrough: true }) res: Res) {
    return tsRestHandler(instanceAuthContract.createInstanceSession, async () => {
      // Pairing goes through the header only; a cookie alone cannot mint a new one.
      const token = this.requireToken(req, { headerOnly: true });
      res.setHeader("Cache-Control", "no-store");
      // `Secure` only behind an https proxy (tailscale serve); plain-http localhost would drop it.
      res.cookie(INSTANCE_TOKEN_COOKIE, token, {
        httpOnly: true,
        sameSite: "strict",
        // Only the API needs it: the Next server on the same host (cookies ignore ports)
        // never receives the token, so no SSR/dev payload can echo it.
        path: "/api",
        maxAge: ONE_YEAR_MS,
        secure: req.headers["x-forwarded-proto"] === "https",
      });
      return { status: 200, body: { ok: true as const } };
    });
  }

  @TsRestHandler(instanceAuthContract.getInstanceToken)
  getToken(@Req() req: Req, @Res({ passthrough: true }) res: Res) {
    return tsRestHandler(instanceAuthContract.getInstanceToken, async () => {
      const token = this.requireToken(req);
      res.setHeader("Cache-Control", "no-store");
      return { status: 200, body: { token } };
    });
  }

  /** The resolved token, after checking the request presents it. Never returns an empty token. */
  private requireToken(req: Req, opts?: { headerOnly?: boolean }): string {
    const token = this.tokens.token();
    if (!token) throw new ServiceUnavailableException("The instance token could not be resolved.");
    if (!tokensMatch(token, presentedToken(req.headers, opts))) throw instanceTokenRequired();
    return token;
  }
}
