import { afterEach, describe, expect, it, vi } from "vitest";
import { getDesktopInstances, getDesktopTarget, isRemoteMode } from "./desktopTarget";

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
  vi.restoreAllMocks();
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

  it("falls back to the same-origin top window's bridge (the chat page panel's iframe)", () => {
    const instances = { list: vi.fn(), add: vi.fn(), switchTo: vi.fn() };
    vi.spyOn(window, "top", "get").mockReturnValue({
      zibbyDesktop: { target: remote, instances },
    } as unknown as Window);
    expect(getDesktopTarget()).toEqual(remote);
    expect(getDesktopInstances()).toBe(instances);
  });

  it("treats a cross-origin top (access throws) as no bridge", () => {
    vi.spyOn(window, "top", "get").mockImplementation(() => {
      throw new DOMException("Blocked a frame", "SecurityError");
    });
    expect(getDesktopTarget()).toBeNull();
    expect(getDesktopInstances()).toBeNull();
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
