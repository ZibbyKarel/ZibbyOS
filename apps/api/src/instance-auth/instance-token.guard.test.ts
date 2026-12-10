import { type ExecutionContext, UnauthorizedException } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { describe, expect, it } from "vitest";
import { InstanceTokenGuard, requireInstanceToken } from "./instance-token.guard";
import type { InstanceTokenService } from "./instance-token.service";

const TOKEN = "a".repeat(64);

function guardWith(token: string | null): InstanceTokenGuard {
  return new InstanceTokenGuard({ token: () => token } as InstanceTokenService, new Reflector());
}

function ctx(headers: Record<string, string>): ExecutionContext {
  class Plain {}
  return {
    getHandler: () => () => undefined,
    getClass: () => Plain,
    switchToHttp: () => ({ getRequest: () => ({ headers }) }),
  } as unknown as ExecutionContext;
}

describe("InstanceTokenGuard", () => {
  it("passes a matching header or cookie", () => {
    expect(guardWith(TOKEN).canActivate(ctx({ "x-zibby-instance-token": TOKEN }))).toBe(true);
    expect(guardWith(TOKEN).canActivate(ctx({ cookie: `zibby_instance=${TOKEN}` }))).toBe(true);
  });

  it("rejects every request when no token could be resolved", () => {
    const guard = guardWith(null);
    const cases: Record<string, string>[] = [
      {},
      { "x-zibby-instance-token": "" },
      { "x-zibby-instance-token": TOKEN },
      { cookie: "zibby_instance=" },
    ];
    for (const headers of cases) {
      expect(() => guard.canActivate(ctx(headers))).toThrow(UnauthorizedException);
    }
  });

  it("a wrong header is not rescued by a valid cookie", () => {
    const headers = { "x-zibby-instance-token": "b".repeat(64), cookie: `zibby_instance=${TOKEN}` };
    expect(() => guardWith(TOKEN).canActivate(ctx(headers))).toThrow(UnauthorizedException);
  });
});

describe("requireInstanceToken (the /docs middleware, outside Nest's guards)", () => {
  function run(token: string | null, headers: Record<string, string>) {
    let status: number | undefined;
    let next = false;
    const res = { status: (code: number) => ((status = code), { json: () => undefined }) };
    requireInstanceToken({ token: () => token } as InstanceTokenService)({ headers }, res, () => {
      next = true;
    });
    return { status, next };
  }

  it("lets the instance token through and answers anything else with the instance 401", () => {
    expect(run(TOKEN, { "x-zibby-instance-token": TOKEN })).toEqual({
      status: undefined,
      next: true,
    });
    expect(run(TOKEN, {})).toEqual({ status: 401, next: false });
    expect(run(TOKEN, { "x-zibby-instance-token": "b".repeat(64) }).next).toBe(false);
    expect(run(null, { "x-zibby-instance-token": TOKEN }).next).toBe(false);
  });
});
