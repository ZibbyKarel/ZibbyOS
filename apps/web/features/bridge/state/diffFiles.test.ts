import { describe, expect, it } from "vitest";
import { diffFiles } from "./diffFiles";

const DIFF = [
  "diff --git a/a.ts b/a.ts",
  "index 1..2 100644",
  "--- a/a.ts",
  "+++ b/a.ts",
  "@@ -1,2 +1,3 @@",
  " keep",
  "-old",
  "+new",
  "+more",
  "diff --git a/b/c.ts b/b/c.ts",
  "--- a/b/c.ts",
  "+++ b/b/c.ts",
  "@@ -1 +1 @@",
  "-x",
  "+y",
].join("\n");

describe("diffFiles", () => {
  it("counts additions and removals per file, ignoring the ---/+++ headers", () => {
    expect(diffFiles(DIFF)).toEqual([
      { path: "a.ts", added: 2, removed: 1, status: "M" },
      { path: "b/c.ts", added: 1, removed: 1, status: "M" },
    ]);
  });
  it("marks added and deleted files from their mode lines", () => {
    const diff = [
      "diff --git a/new.ts b/new.ts",
      "new file mode 100644",
      "--- /dev/null",
      "+++ b/new.ts",
      "@@ -0,0 +1 @@",
      "+x",
      "diff --git a/old.ts b/old.ts",
      "deleted file mode 100644",
      "--- a/old.ts",
      "+++ /dev/null",
      "@@ -1 +0,0 @@",
      "-x",
    ].join("\n");
    expect(diffFiles(diff).map((f) => f.status)).toEqual(["A", "D"]);
  });
  it("is empty for an empty diff", () => expect(diffFiles("")).toEqual([]));
});
