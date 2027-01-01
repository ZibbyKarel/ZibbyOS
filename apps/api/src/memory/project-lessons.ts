/**
 * The "decisions and lessons" section of a project note: what runs learned, one data line
 * each, append-only. Pure text functions; the vault does the file work.
 */
export const LESSONS_HEADING = "## Decisions and lessons (ZIBBY)";
/** Characters of entry lines the section holds; a full section takes no more. */
export const LESSONS_MAX = 40_000;
/** Characters of one entry's text. */
const TEXT_MAX = 300;
/** Entries one run may add. */
const RUN_MAX = 5;

/** `- <day> · <runId> · <text>`; group 1 is the text. */
const ENTRY = /^- \d{4}-\d{2}-\d{2} · \S+ · (.*?)\r?\n?$/;
const NEXT_SECTION = /^#{1,2} /;

/** Bullets below `**<label>:**`, up to the next bold label or heading; "none" gives []. */
export function handoffBullets(summary: string, label: string): string[] {
  const mark = `**${label}:**`;
  const lines = summary.split(/\r?\n/);
  // The last one: the handoff closes the summary.
  const at = lines.map((l) => l.trim().startsWith(mark)).lastIndexOf(true);
  if (at < 0) return [];
  const out = [(lines[at] ?? "").trim().slice(mark.length)];
  for (const line of lines.slice(at + 1)) {
    if (/^\s*(\*\*[^*]+:\*\*|#)/.test(line)) break;
    const bullet = /^\s*[-*] ([\s\S]*)/.exec(line);
    if (bullet) out.push(bullet[1] ?? "");
  }
  return out.map((t) => t.trim()).filter((t) => t && !/^none\.?$/i.test(t));
}

/**
 * One line of model output as plain data: no line break (so no forged entry or heading),
 * no wikilink or embed (grounding follows the note's links), no comment or HTML opener.
 */
function clean(text: string): string {
  return (
    text
      .replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ")
      // The `!` goes first: dropping it can put two brackets next to each other.
      .replace(/!+\[/g, "[")
      .replace(/\[{2,}/g, "[")
      .replace(/\]{2,}/g, "]")
      .replace(/<(?=[!/a-z])/gi, "‹")
      .replace(/%{2,}/g, "%")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, TEXT_MAX)
      .trim()
  );
}

/** Entry lines for one run: Decided then Learned, cleaned, at most 5. */
export function lessonLines(summary: string, runId: string, day: string): string[] {
  return [...handoffBullets(summary, "Decided"), ...handoffBullets(summary, "Learned")]
    .map(clean)
    .filter(Boolean)
    .slice(0, RUN_MAX)
    .map((text) => `- ${day} · ${runId.replace(/\s+/g, "-")} · ${text}`);
}

/** The heading's line index at or after `from`, and where its section ends; lines keep their EOL. */
function findSection(lines: string[], from: number): { head: number; end: number } | null {
  const head = lines.findIndex((l, i) => i >= from && l.trimEnd() === LESSONS_HEADING);
  if (head < 0) return null;
  const next = lines.findIndex((l, i) => i > head && NEXT_SECTION.test(l));
  return { head, end: next < 0 ? lines.length : next };
}

/** Index of the first line after the frontmatter block, 0 without one. */
function bodyStart(lines: string[]): number {
  if (!/^\uFEFF?---\s*$/.test(lines[0] ?? "")) return 0;
  const close = lines.findIndex((l, i) => i > 0 && /^(---|\.\.\.)\s*$/.test(l));
  return close < 0 ? 0 : close + 1;
}

export type Splice = { raw: string; added: number; full: boolean };

/** `raw` with the new entries inserted; every existing byte stays, in order. */
export function spliceLessons(raw: string, entries: string[]): Splice {
  const eol = raw.includes("\r\n") ? "\r\n" : "\n";
  const lines = raw.split(/(?<=\n)/);
  const section = findSection(lines, bodyStart(lines));
  const inSection = section ? lines.slice(section.head + 1, section.end) : [];
  const old = inSection.filter((l) => ENTRY.test(l));
  const texts = new Set(old.map((l) => ENTRY.exec(l)?.[1]));
  let size = old.reduce((sum, l) => sum + l.trimEnd().length, 0);
  const added: string[] = [];
  let full = false;
  for (const entry of entries) {
    const text = ENTRY.exec(entry)?.[1];
    if (texts.has(text)) continue;
    if (size + entry.length > LESSONS_MAX) {
      full = true;
      break;
    }
    size += entry.length;
    texts.add(text);
    added.push(entry);
  }
  if (added.length === 0) return { raw, added: 0, full };
  const block = added.map((l) => `${l}${eol}`).join("");

  if (!section) {
    let head = raw;
    if (head && !head.endsWith("\n")) head += eol;
    if (head && !/\n[ \t\r]*\n$/.test(head)) head += eol;
    return { raw: `${head}${LESSONS_HEADING}${eol}${eol}${block}`, added: added.length, full };
  }

  const last = inSection.map((l) => ENTRY.test(l)).lastIndexOf(true);
  let at = last < 0 ? section.head + 1 : section.head + 2 + last;
  let lead = "";
  let tail = "";
  if (last < 0) {
    if (at < section.end && !lines[at]?.trim()) at++;
    else lead = eol;
    if (lines[at]?.trim()) tail = eol;
  } else {
    // Indented lines under the last entry belong to it.
    while (at < section.end && /^[ \t]+\S/.test(lines[at] ?? "")) at++;
  }
  const before = lines.slice(0, at).join("");
  const gap = before.endsWith("\n") ? "" : eol;
  return {
    raw: `${before}${gap}${lead}${block}${tail}${lines.slice(at).join("")}`,
    added: added.length,
    full,
  };
}

/** An entry's signature (day · run · ), wherever in a line it stands now. */
const LIFTED = /\d{4}-\d{2}-\d{2} · \S+ · /;

/**
 * The note body without the heading and entries, and the entries in file order. Entries are
 * lifted from the whole body: the operator may rename, repeat or split the section, or merge
 * an entry into prose or a table, and model text must not turn bare because of it. The whole
 * line goes.
 */
export function splitLessons(body: string): { rest: string; entries: string[] } {
  const lines = body.split(/(?<=\n)/);
  return {
    rest: lines.filter((l) => !LIFTED.test(l) && l.trimEnd() !== LESSONS_HEADING).join(""),
    entries: lines.filter((l) => LIFTED.test(l)).map((l) => l.trim()),
  };
}
