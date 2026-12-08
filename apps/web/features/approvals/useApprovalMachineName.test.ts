import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { hooks } = vi.hoisted(() => ({
  hooks: {
    identity: undefined as { name: string | null; hostname: string } | undefined,
    target: null as { name: string | null } | null,
  },
}));
vi.mock("../machine/queries", () => ({
  useMachineIdentityQuery: () => ({ data: hooks.identity }),
}));
vi.mock("../remote/useDesktopBridge", () => ({
  useDesktopBridge: () => ({ target: hooks.target, instances: null }),
}));

import { useApprovalMachineName } from "./useApprovalMachineName";

const name = () => renderHook(() => useApprovalMachineName()).result.current;

describe("useApprovalMachineName", () => {
  beforeEach(() => {
    hooks.identity = undefined;
    hooks.target = null;
  });

  it("prefers the instance's own name, then its hostname", () => {
    hooks.target = { name: "Target" };
    hooks.identity = { name: "Home Mac", hostname: "home" };
    expect(name()).toBe("Home Mac");
    hooks.identity = { name: null, hostname: "home" };
    expect(name()).toBe("home");
  });

  it("falls back to the desktop target's name while the identity is unknown, else null", () => {
    hooks.target = { name: "Target" };
    expect(name()).toBe("Target");
    hooks.target = { name: null };
    expect(name()).toBeNull();
    hooks.target = null;
    expect(name()).toBeNull();
  });
});
