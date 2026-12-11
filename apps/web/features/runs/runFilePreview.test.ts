import { describe, expect, it } from "vitest";
import { pickRunOutput, previewFiles, previewKind, runAndChildIds } from "./runFilePreview";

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

describe("pickRunOutput", () => {
  const files = [{ path: "out/report.md" }, { path: "a/plan.md" }, { path: "b/plan.md" }];
  it("keeps the default view for no pick or the run's own output file", () => {
    expect(pickRunOutput(null, files, "report.md")).toEqual({ kind: "default" });
    expect(pickRunOutput("out/report.md", files, "report.md")).toEqual({ kind: "default" });
  });
  it("previews media through the file route", () => {
    expect(pickRunOutput("x/cover.PNG", files, undefined)).toEqual({
      kind: "preview",
      preview: "image",
      path: "x/cover.PNG",
    });
  });
  it("reads a unique text file by its bare name; an ambiguous one is unreadable", () => {
    expect(pickRunOutput("x/notes.md", [...files, { path: "x/notes.md" }], undefined)).toEqual({
      kind: "artifact",
      name: "notes.md",
    });
    expect(pickRunOutput("a/plan.md", files, undefined)).toEqual({
      kind: "unreadable",
      path: "a/plan.md",
    });
  });
});
