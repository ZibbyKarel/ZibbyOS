import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ensurePartialArtifact, lastAssistantText, markIncomplete } from "./partial-artifact";

describe("lastAssistantText", () => {
  it("takes the text after the last tool result, not commands or output", () => {
    const log = [
      "▶ sonnet",
      "Starting.",
      "● Bash$ cat <<X",
      "heredoc body",
      "  ⎿ output",
      "     more output",
      "Found two issues.",
      "Still checking.",
      "● Read a.ts",
      "─── ended (error_max_turns)",
    ].join("\n");
    expect(lastAssistantText(log)).toBe("Found two issues.\nStill checking.");
    expect(lastAssistantText("● Read a.ts\n  ⎿ x")).toBe("");
  });
});

describe("markIncomplete", () => {
  it("keeps the first line, drops a passing verdict and marks once", () => {
    const marked = markIncomplete("# Title\nbody\n<verdict> PASS </verdict>", "review", "x");
    expect(marked.split("\n")[0]).toBe("# Title");
    expect(marked).toContain("Neúplný výstup");
    expect(marked).not.toMatch(/verdict/i);
    expect(markIncomplete(marked, "review", "x")).toBe(marked);
  });

  it("goes after the frontmatter and keeps a gap verdict", () => {
    const marked = markIncomplete("---\na: 1\n---\nx <verdict>gap</verdict>", "p", "x");
    expect(marked.startsWith("---\na: 1\n---\n")).toBe(true);
    expect(marked).toContain("<verdict>gap</verdict>");
  });
});

describe("ensurePartialArtifact", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "zibby-partial-"));
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });
  const evidence = (extra: { earlier?: string[]; handoff?: string | null } = {}) => ({
    phaseId: "p",
    title: "wf: p",
    earlier: [],
    lastTexts: async () => [],
    handoff: null,
    ...extra,
  });

  it("falls back to the handoff, then to a stub", async () => {
    const handoff = path.join(dir, "in.md");
    await fs.writeFile(handoff, "# Input\n");
    await ensurePartialArtifact(path.join(dir, "a.md"), evidence({ handoff }));
    expect(await fs.readFile(path.join(dir, "a.md"), "utf8")).toMatch(/^# Input\n/);
    await ensurePartialArtifact(path.join(dir, "b.md"), evidence());
    expect(await fs.readFile(path.join(dir, "b.md"), "utf8")).toMatch(/^# wf: p\n/);
  });

  it("does not write through a handoff symlink into the earlier phase", async () => {
    const dest = path.join(dir, "out.md");
    await fs.symlink("missing/out.md", dest);
    await ensurePartialArtifact(dest, evidence());
    expect((await fs.lstat(dest)).isSymbolicLink()).toBe(false);
  });

  it("copies an earlier structured file verbatim", async () => {
    const earlier = path.join(dir, "old.json");
    await fs.writeFile(earlier, '{"a":1}');
    const dest = path.join(dir, "new.json");
    await ensurePartialArtifact(dest, evidence({ earlier: [earlier] }));
    expect(await fs.readFile(dest, "utf8")).toBe('{"a":1}');
  });
});
