import { describe, expect, it, vi } from "vitest";
import {
  ZIBBY_PATH_MIME,
  aboutPaths,
  parseDraggedPaths,
  pathAbout,
  writeDraggedPaths,
} from "./folderDrag";

const plural = (n: number) => `${n} items`;

describe("folderDrag", () => {
  it("writes the custom type (not Files) plus a plain-text fallback", () => {
    const setData = vi.fn();
    const dt = { setData } as unknown as DataTransfer;
    writeDraggedPaths(dt, [
      { path: "/h/a.md", kind: "file" },
      { path: "/h/src", kind: "dir" },
    ]);
    expect(setData).toHaveBeenCalledWith(
      ZIBBY_PATH_MIME,
      JSON.stringify([
        { path: "/h/a.md", kind: "file" },
        { path: "/h/src", kind: "dir" },
      ]),
    );
    expect(setData).toHaveBeenCalledWith("text/plain", "/h/a.md\n/h/src");
    expect(setData).not.toHaveBeenCalledWith("Files", expect.anything());
  });

  it("parses a payload and drops malformed items", () => {
    expect(
      parseDraggedPaths(
        JSON.stringify([
          { path: "/h/a.md", kind: "file" },
          { path: "/h/x\ny", kind: "file" },
          { path: "", kind: "dir" },
          { path: "/h/z", kind: "link" },
          null,
          "str",
        ]),
      ),
    ).toEqual([{ path: "/h/a.md", kind: "file" }]);
    expect(parseDraggedPaths("not json")).toEqual([]);
    expect(parseDraggedPaths('{"path":"/x"}')).toEqual([]);
  });

  describe("pathAbout", () => {
    it("one entry: chip label is its name, id its path, details name the kind", () => {
      const about = pathAbout(null, [{ path: "/h/proj/src", kind: "dir" }], plural);
      expect(about).toEqual({
        kind: "path",
        id: "/h/proj/src",
        label: "src",
        details: "folder: /h/proj/src",
      });
    });

    it("dropping again adds to the attached entries and collapses duplicates", () => {
      const first = pathAbout(null, [{ path: "/h/a.md", kind: "file" }], plural);
      const second = pathAbout(
        first,
        [
          { path: "/h/src", kind: "dir" },
          { path: "/h/a.md", kind: "file" },
        ],
        plural,
      );
      expect(second.label).toBe("2 items");
      expect(second.details).toBe("file: /h/a.md\nfolder: /h/src");
      expect(aboutPaths(second)).toEqual([
        { path: "/h/a.md", kind: "file" },
        { path: "/h/src", kind: "dir" },
      ]);
    });

    it("replaces an unrelated about instead of merging into it", () => {
      const pr = { kind: "pr", id: "1", label: "PR #1", details: "file: /should/not/leak" };
      expect(aboutPaths(pr)).toEqual([]);
      expect(pathAbout(pr, [{ path: "/h/a", kind: "file" }], plural).details).toBe("file: /h/a");
    });
  });
});

describe("pathAbout details cap", () => {
  it("keeps whole lines within the contract's 24 000-char details limit", () => {
    const dropped = Array.from({ length: 400 }, (_, i) => ({
      path: `/Users/me/${"x".repeat(100)}/${i}.md`,
      kind: "file" as const,
    }));
    const about = pathAbout(null, dropped, (n) => `${n} items`);
    expect(about.details!.length).toBeLessThanOrEqual(24_000);
    expect(about.details!.split("\n").every((l) => l.startsWith("file: /Users/me/"))).toBe(true);
  });
});
