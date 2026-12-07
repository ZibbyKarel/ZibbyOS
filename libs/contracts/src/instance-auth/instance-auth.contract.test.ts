import { describe, expect, it } from "vitest";
import {
  INSTANCE_TOKEN_COOKIE,
  INSTANCE_TOKEN_ERROR_CODE,
  INSTANCE_TOKEN_HEADER,
  InstanceAuthErrorSchema,
  instanceAuthContract,
} from "../index";

describe("instanceAuthContract", () => {
  it("pins the header, cookie and error code values", () => {
    expect(INSTANCE_TOKEN_HEADER).toBe("x-zibby-instance-token");
    expect(INSTANCE_TOKEN_COOKIE).toBe("zibby_instance");
    expect(INSTANCE_TOKEN_ERROR_CODE).toBe("instance-token-required");
  });

  it("keeps `code` on the 401 body", () => {
    const body = { message: "x", code: "instance-token-required" };
    expect(InstanceAuthErrorSchema.parse(body)).toEqual(body);
    expect(InstanceAuthErrorSchema.safeParse({ message: "x", code: "other" }).success).toBe(false);
  });

  it("exposes the three session routes under /api/instance-auth", () => {
    expect(instanceAuthContract.getInstanceSession).toMatchObject({
      method: "GET",
      path: "/api/instance-auth/session",
    });
    expect(instanceAuthContract.createInstanceSession).toMatchObject({
      method: "POST",
      path: "/api/instance-auth/session",
    });
    expect(instanceAuthContract.getInstanceToken).toMatchObject({
      method: "GET",
      path: "/api/instance-auth/token",
    });
  });

  it("createInstanceSession declares the instance token header", () => {
    const headers = instanceAuthContract.createInstanceSession.headers;
    expect(Object.keys(headers.shape)).toEqual([INSTANCE_TOKEN_HEADER]);
  });
});
