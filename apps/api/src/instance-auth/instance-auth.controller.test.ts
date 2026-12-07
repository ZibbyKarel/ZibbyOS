import { ServiceUnavailableException, UnauthorizedException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { InstanceAuthController } from "./instance-auth.controller";
import type { InstanceTokenService } from "./instance-token.service";

const TOKEN = "a".repeat(64);
/** The handlers ignore ts-rest's parsed request; they read `@Req()` only. */
const NO_ARGS = {} as never;

/**
 * The secret-bearing handlers check the credential themselves, independent of the
 * global guard: these call them directly, with no guard in front.
 */
function setup(token: string | null = TOKEN) {
  const ctrl = new InstanceAuthController({ token: () => token } as InstanceTokenService);
  const res = { cookie: vi.fn(), setHeader: vi.fn() };
  return { ctrl, res };
}

describe("InstanceAuthController without the global guard", () => {
  it("createSession: no header, or a wrong one, is a 401 and sets no cookie", async () => {
    const { ctrl, res } = setup();
    for (const headers of [{}, { "x-zibby-instance-token": "nope" }]) {
      await expect(ctrl.createSession({ headers }, res)(NO_ARGS)).rejects.toThrow(
        UnauthorizedException,
      );
    }
    // A valid cookie is not enough to mint a session: pairing goes through the header.
    await expect(
      ctrl.createSession({ headers: { cookie: `zibby_instance=${TOKEN}` } }, res)(NO_ARGS),
    ).rejects.toThrow(UnauthorizedException);
    expect(res.cookie).not.toHaveBeenCalled();
  });

  it("createSession: a valid header sets the cookie and no-store", async () => {
    const { ctrl, res } = setup();
    const out = await ctrl.createSession(
      { headers: { "x-zibby-instance-token": TOKEN } },
      res,
    )(NO_ARGS);
    expect(out).toEqual({ status: 200, body: { ok: true } });
    expect(res.cookie).toHaveBeenCalledWith("zibby_instance", TOKEN, expect.any(Object));
    expect(res.setHeader).toHaveBeenCalledWith("Cache-Control", "no-store");
  });

  it("getToken: no credential, or a wrong one, is a 401", async () => {
    const { ctrl, res } = setup();
    for (const headers of [
      {},
      { "x-zibby-instance-token": "nope" },
      { cookie: "zibby_instance=nope" },
    ]) {
      await expect(ctrl.getToken({ headers }, res)(NO_ARGS)).rejects.toThrow(UnauthorizedException);
    }
  });

  it("getToken: header or cookie returns the token with no-store", async () => {
    const { ctrl, res } = setup();
    for (const headers of [
      { "x-zibby-instance-token": TOKEN },
      { cookie: `zibby_instance=${TOKEN}` },
    ]) {
      expect(await ctrl.getToken({ headers }, res)(NO_ARGS)).toEqual({
        status: 200,
        body: { token: TOKEN },
      });
    }
    expect(res.setHeader).toHaveBeenCalledWith("Cache-Control", "no-store");
  });

  it("a missing token is a 503, never an empty token or cookie", async () => {
    const { ctrl, res } = setup(null);
    const headers = { "x-zibby-instance-token": "" };
    await expect(ctrl.getToken({ headers }, res)(NO_ARGS)).rejects.toThrow(
      ServiceUnavailableException,
    );
    await expect(ctrl.createSession({ headers }, res)(NO_ARGS)).rejects.toThrow(
      ServiceUnavailableException,
    );
    expect(res.cookie).not.toHaveBeenCalled();
  });
});
