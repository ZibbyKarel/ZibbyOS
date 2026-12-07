import { Controller, Req, Res } from "@nestjs/common";
import { TsRestHandler, tsRestHandler } from "@ts-rest/nest";
import { INSTANCE_TOKEN_COOKIE, instanceAuthContract } from "@zibby/contracts";
import type { Request, Response } from "express";
import { InstanceTokenService } from "./instance-token.service";

const ONE_YEAR_MS = 365 * 24 * 60 * 60 * 1000;

/**
 * Implements `instanceAuthContract`. Every route is behind the instance guard, so a
 * handler only runs for a caller that already holds the token. Creating a session turns
 * the header into the HttpOnly cookie browsers need for SSE, img, iframe and links.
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
  createSession(
    @Req() req: Pick<Request, "headers">,
    @Res({ passthrough: true }) res: Pick<Response, "cookie">,
  ) {
    return tsRestHandler(instanceAuthContract.createInstanceSession, async () => {
      // `Secure` only behind an https proxy (tailscale serve); plain-http localhost would drop it.
      res.cookie(INSTANCE_TOKEN_COOKIE, this.tokens.token() ?? "", {
        httpOnly: true,
        sameSite: "strict",
        path: "/",
        maxAge: ONE_YEAR_MS,
        secure: req.headers["x-forwarded-proto"] === "https",
      });
      return { status: 200, body: { ok: true as const } };
    });
  }

  @TsRestHandler(instanceAuthContract.getInstanceToken)
  getToken() {
    return tsRestHandler(instanceAuthContract.getInstanceToken, async () => ({
      status: 200,
      body: { token: this.tokens.token() ?? "" },
    }));
  }
}
