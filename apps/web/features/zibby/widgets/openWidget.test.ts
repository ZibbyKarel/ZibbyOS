import type { ChatWidget } from "@zibby/contracts";
import { describe, expect, it, vi } from "vitest";
import { openWidget } from "./openWidget";

function chat() {
  return {
    openFile: vi.fn(),
    openFolder: vi.fn(),
    openWeb: vi.fn(),
    openPage: vi.fn(),
    openCanvas: vi.fn(),
  };
}

describe("openWidget", () => {
  it("file → openFile", () => {
    const c = chat();
    expect(openWidget(c, { kind: "file", fileId: "f1", path: "/a/b.md", title: "B" })).toBe(true);
    expect(c.openFile).toHaveBeenCalledWith({ fileId: "f1", path: "/a/b.md", title: "B" });
  });
  it("folder → openFolder", () => {
    const c = chat();
    expect(openWidget(c, { kind: "folder", path: "/a", title: "A" })).toBe(true);
    expect(c.openFolder).toHaveBeenCalledWith({ path: "/a", title: "A" });
  });
  it("web → openWeb", () => {
    const c = chat();
    expect(openWidget(c, { kind: "web", url: "https://x.io", title: "X" })).toBe(true);
    expect(c.openWeb).toHaveBeenCalledWith({ url: "https://x.io", title: "X" });
  });
  it("page → openPage", () => {
    const c = chat();
    expect(openWidget(c, { kind: "page", path: "/runs", title: "Runs" })).toBe(true);
    expect(c.openPage).toHaveBeenCalledWith({ path: "/runs", title: "Runs" });
  });
  it("canvas → openCanvas", () => {
    const c = chat();
    expect(openWidget(c, { kind: "canvas", id: "c1", version: 2, title: "T" })).toBe(true);
    expect(c.openCanvas).toHaveBeenCalledWith({ id: "c1", version: 2, title: "T" });
  });
  it("other kinds open nothing", () => {
    const c = chat();
    const widget = { kind: "approvals" } as unknown as ChatWidget;
    expect(openWidget(c, widget)).toBe(false);
    for (const fn of Object.values(c)) expect(fn).not.toHaveBeenCalled();
  });
});
