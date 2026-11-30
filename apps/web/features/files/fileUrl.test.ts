import { describe, expect, it } from "vitest";
import { chatFileUrl, fileKind, fileName } from "./fileUrl";

describe("fileKind", () => {
  it.each([
    ["a.PNG", "image"],
    ["b.md", "markdown"],
    ["c.htm", "html"],
    ["d.tsx", "text"],
    ["e.pdf", "other"],
    ["noext", "other"],
  ])("%s -> %s", (p, k) => expect(fileKind(p)).toBe(k));
});

describe("fileName / chatFileUrl", () => {
  it("returns the basename", () => {
    expect(fileName("/a/b/c.txt")).toBe("c.txt");
    expect(fileName("c.txt")).toBe("c.txt");
  });
  it("points at the API file route", () => {
    expect(chatFileUrl("0123456789abcdef").endsWith("/api/files/0123456789abcdef")).toBe(true);
  });
});
