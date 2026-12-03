import { describe, expect, it } from "vitest";
import { previewFiles, previewKind, runAndChildIds } from "./runFilePreview";

describe("previewKind", () => {
  it("detects the kind by extension, case-insensitively", () => {
    expect(previewKind("previews/hero.PNG")).toBe("image");
    expect(previewKind("a/b.webp")).toBe("image");
    expect(previewKind("book/interior.pdf")).toBe("pdf");
    expect(previewKind("model/part.STL")).toBe("model");
    expect(previewKind("model/part.3mf")).toBe("model");
  });

  it("is null for anything else", () => {
    expect(previewKind("run.json")).toBeNull();
    expect(previewKind("notes.html")).toBeNull();
    expect(previewKind("logo.svg")).toBeNull();
    expect(previewKind("noext")).toBeNull();
  });
});

describe("previewFiles", () => {
  it("groups files, skips dirs and caps images", () => {
    const entries = [
      { path: "book", kind: "dir" as const },
      { path: "book/interior.pdf", kind: "file" as const },
      { path: "model/a.stl", kind: "file" as const },
      { path: "readme.md", kind: "file" as const },
      ...Array.from({ length: 9 }, (_, i) => ({ path: `p${i}.png`, kind: "file" as const })),
    ];
    const out = previewFiles([{ runId: "r", entries }]);
    expect(out.pdf).toEqual([{ runId: "r", path: "book/interior.pdf" }]);
    expect(out.model).toEqual([{ runId: "r", path: "model/a.stl" }]);
    expect(out.image).toHaveLength(6);
  });
});

describe("runAndChildIds", () => {
  it("lists the run first, then unique child runs of phases, pending child and branches", () => {
    expect(
      runAndChildIds({
        runId: "p",
        stageRuns: [{ childRunId: "a" }, {}, { childRunId: "a" }],
        pendingChild: { childRunId: "b" },
        pendingBranches: { branches: [{ childRunId: "c" }, {}] },
      }),
    ).toEqual(["p", "a", "b", "c"]);
  });
});
