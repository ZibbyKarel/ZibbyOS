import { afterEach, describe, expect, it } from "vitest";
import { getDesktopTarget, isRemoteMode } from "./desktopTarget";

const remote = {
  mode: "remote",
  apiUrl: "https://home.ts.net:8443",
  instanceId: "inst-1",
  name: "Home Mac",
  localName: "Laptop",
};

function setBridge(target: unknown) {
  (window as unknown as { zibbyDesktop?: unknown }).zibbyDesktop = { target };
}

afterEach(() => {
  delete (window as unknown as { zibbyDesktop?: unknown }).zibbyDesktop;
});

describe("desktopTarget", () => {
  it("is null / false without the bridge", () => {
    expect(getDesktopTarget()).toBeNull();
    expect(isRemoteMode()).toBe(false);
  });

  it("reads a remote target", () => {
    setBridge(remote);
    expect(getDesktopTarget()).toEqual(remote);
    expect(isRemoteMode()).toBe(true);
  });

  it("reads a local target as not remote", () => {
    setBridge({ ...remote, mode: "local", instanceId: null, name: null });
    expect(isRemoteMode()).toBe(false);
  });

  it.each([
    ["null", null],
    ["a string", "remote"],
    ["a wrong mode", { ...remote, mode: "other" }],
    ["a missing apiUrl", { ...remote, apiUrl: undefined }],
    ["a numeric name", { ...remote, name: 3 }],
    ["an undefined instanceId", { ...remote, instanceId: undefined }],
  ])("rejects %s", (_label, value) => {
    setBridge(value);
    expect(getDesktopTarget()).toBeNull();
    expect(isRemoteMode()).toBe(false);
  });
});
