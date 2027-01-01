import { describe, expect, it } from "vitest";
import {
  LESSONS_HEADING,
  LESSONS_MAX,
  handoffBullets,
  lessonLines,
  spliceLessons,
  splitLessons,
} from "./project-lessons";

const entry = (text: string, run = "r1") => `- 2026-12-27 · ${run} · ${text}`;
/** The output minus the inserted lines must be the input. */
const without = (out: string, inserted: string[], eol = "\n") =>
  inserted.reduce((s, line) => s.replace(`${line}${eol}`, ""), out);

describe("handoffBullets", () => {
  it("reads text on the label's line and bullets below it, up to the next label or heading", () => {
    const md =
      "**Done:**\n- x\n\n**Decided:** use pnpm\n- keep it small\n* and boring\n\n**Open:**\n- no";
    expect(handoffBullets(md, "Decided")).toEqual(["use pnpm", "keep it small", "and boring"]);
    expect(handoffBullets("**Learned:**\n- a\n## Next\n- b", "Learned")).toEqual(["a"]);
  });

  it("gives nothing for a missing label or none", () => {
    expect(handoffBullets("plain prose", "Decided")).toEqual([]);
    expect(handoffBullets("**Decided:** none", "Decided")).toEqual([]);
    expect(handoffBullets("**Decided:**\n- None.\n", "Decided")).toEqual([]);
  });
});

describe("lessonLines", () => {
  const lines = (md: string) => lessonLines(md, "run_1", "2026-12-27");

  it("lists Decided then Learned, at most five", () => {
    const md = "**Learned:**\n- l1\n- l2\n- l3\n**Decided:**\n- d1\n- d2\n- d3";
    expect(lines(md)).toEqual(["d1", "d2", "d3", "l1", "l2"].map((t) => entry(t, "run_1")));
  });

  it("cuts a long bullet to 300 characters", () => {
    const [line] = lines(`**Decided:**\n- ${"x".repeat(400)}`);
    expect(line).toBe(entry("x".repeat(300), "run_1"));
  });

  it("cannot fake an entry, a heading, a link or an embed", () => {
    const md =
      "**Decided:**\n- a\u2028## Forged\u0007b [[distilled-2026-12-27]] ![[x]] [[[[y]]]] ![i](http://e/i.png) [![x| [!![y <!-- %%";
    const out = lines(md);
    expect(out).toHaveLength(1);
    expect(out[0]).not.toMatch(/[\n\r\u2028\u0007]|\[\[|\]\]|!\[|<!--|%%/);
    expect(out[0]).toContain("distilled-2026-12-27");
  });
});

describe("spliceLessons", () => {
  const fm = "---\n# keep me\ntitle: \"Acme\"\nzeta: 1\nalpha: 'two'\n---\n";

  it("creates the heading at the end", () => {
    const raw = `${fm}# Acme\n\nprose`;
    const { raw: out, added, full } = spliceLessons(raw, [entry("one")]);
    expect({ added, full }).toEqual({ added: 1, full: false });
    expect(out).toBe(`${raw}\n\n${LESSONS_HEADING}\n\n${entry("one")}\n`);
  });

  it("inserts after the last entry, before links, prose and other sections", () => {
    const raw = `${fm}# Acme\n\n${LESSONS_HEADING}\n\n${entry("one")}\n  operator detail\n\nmy prose\n- [[distilled-2026-12-27]]\n\n## Audity\n\n${entry("not ours")}\n`;
    const out = spliceLessons(raw, [entry("two", "r2")]).raw;
    expect(out).toContain(`operator detail\n${entry("two", "r2")}\n\nmy prose`);
    expect(without(out, [entry("two", "r2")])).toBe(raw);
  });

  it("goes under an existing empty heading, set off from operator prose", () => {
    const raw = `${LESSONS_HEADING}\nmy prose\n`;
    const out = spliceLessons(raw, [entry("one")]).raw;
    expect(out).toBe(`${LESSONS_HEADING}\n\n${entry("one")}\n\nmy prose\n`);
  });

  it("skips a text already there under another run", () => {
    const raw = `${LESSONS_HEADING}\n\n${entry("one")}\n`;
    expect(spliceLessons(raw, [entry("one", "r9")])).toEqual({ raw, added: 0, full: false });
  });

  it("stops at the limit and says so, counting entry lines only", () => {
    const filler = entry("y".repeat(LESSONS_MAX - 40));
    const raw = `${"prose ".repeat(9000)}\n${LESSONS_HEADING}\n\n${filler}\n`;
    expect(spliceLessons(raw, [entry("z".repeat(100), "r2")])).toEqual({
      raw,
      added: 0,
      full: true,
    });
    expect(spliceLessons(`${"prose ".repeat(9000)}\n`, [entry("fits")]).added).toBe(1);
  });

  it("keeps CRLF and unusual YAML byte for byte", () => {
    const raw = `${fm}# Acme\n\n${LESSONS_HEADING}\n\n${entry("one")}\n\n## Audity\n`.replace(
      /\n/g,
      "\r\n",
    );
    const out = spliceLessons(raw, [entry("two", "r2")]).raw;
    expect(out).not.toMatch(/(?<!\r)\n/);
    expect(without(out, [entry("two", "r2")], "\r\n")).toBe(raw);
  });

  it("does not take a frontmatter comment for the heading", () => {
    const raw = `---\n${LESSONS_HEADING}\ntitle: A\n---\nbody\n`;
    expect(spliceLessons(raw, [entry("one")]).raw.startsWith(raw)).toBe(true);
  });
});

describe("splitLessons", () => {
  it("lifts the heading and entries, leaving operator prose and links", () => {
    const body = `# Acme\n\n${LESSONS_HEADING}\n\n${entry("one")}\n${entry("two", "r2")}\n\nmy prose\n- [[distilled-2026-12-27]]\n\n## Audity\n\nx\n`;
    const { rest, entries } = splitLessons(body);
    expect(entries).toEqual([entry("one"), entry("two", "r2")]);
    expect(rest).not.toContain(LESSONS_HEADING);
    expect(rest).not.toContain("· one");
    expect(rest).toContain("my prose\n- [[distilled-2026-12-27]]");
    expect(rest).toContain("## Audity");
  });

  it("lifts entries whatever the operator did to the section around them", () => {
    const forms = [
      entry("plain"),
      `  ${entry("indented")}`,
      `> ${entry("quoted")}`,
      entry("star").replace("-", "*"),
      entry("task").replace("- ", "- [x] "),
      entry("numbered").replace("- ", "1. "),
      entry("no bullet").replace("- ", ""),
    ];
    const body = `## Co jsme se naučili\n\n${forms[0]}\n## Vsuvka\n${forms.slice(1).join("\n")}\n\n${LESSONS_HEADING}\n\n${LESSONS_HEADING}\n${entry("late")}\nmy prose\n`;
    const { rest, entries } = splitLessons(body);
    expect(entries).toHaveLength(forms.length + 1);
    expect(rest).toBe("## Co jsme se naučili\n\n## Vsuvka\n\n\nmy prose\n");
  });

  it("lifts an entry the operator merged into a prose line", () => {
    const line = "As we found, 2026-12-01 · run-1 · use pnpm.";
    const { rest, entries } = splitLessons(`Intro.\n${line}\nOutro.\n`);
    expect(rest).toBe("Intro.\nOutro.\n");
    expect(entries).toEqual([line]);
  });

  it("lifts a table row holding an entry", () => {
    const row = "| 2026-12-01 · run-1 · x | y |";
    const { rest, entries } = splitLessons(`| when | what |\n| --- | --- |\n${row}\n`);
    expect(rest).toBe("| when | what |\n| --- | --- |\n");
    expect(entries).toEqual([row]);
  });

  it("returns a body without the section unchanged", () => {
    expect(splitLessons("just text\n")).toEqual({ rest: "just text\n", entries: [] });
  });
});
