import { promises as fs } from "node:fs";
import * as path from "node:path";

/** Cap for evidence copied into a generated file (the tail is kept). */
const MAX_EVIDENCE_CHARS = 20_000;

/** Only these get engine-written text; anything else is structured and left alone. */
const TEXT_EXTENSIONS = new Set(["", ".md", ".markdown", ".txt"]);

const INCOMPLETE = "**Neúplný výstup:**";

/**
 * The agent's last text in a flattened stage log: what follows the last tool call and its
 * result (see `formatClaudeStreamLine` / `formatOpencodeStreamLine` for the line shapes).
 */
export function lastAssistantText(log: string): string {
  let state: "text" | "tool" | "result" = "text";
  let block: string[] = [];
  let last = "";
  const close = () => {
    const text = block.join("\n").trim();
    if (text) last = text;
    block = [];
  };
  for (const line of log.split("\n")) {
    if (line.startsWith("● ")) {
      close();
      state = "tool";
    } else if (line.startsWith("  ⎿")) {
      close();
      state = "result";
    } else if (/^(▶ |💭 |⚠ |─── |PROGRESS |INTENT )/.test(line)) {
      close();
      state = "text";
    } else if (state === "text" || (state === "result" && !line.startsWith("     "))) {
      state = "text";
      block.push(line);
    }
  }
  close();
  return last;
}

/**
 * Engine-assembled content: a notice after the first line (after the frontmatter, if any),
 * so first-line readers still work, and no passing verdict carried over from the source.
 */
export function markIncomplete(content: string, phaseId: string, source: string): string {
  const lines = content
    .replace(/<verdict>\s*pass\s*<\/verdict>/gi, "")
    .trim()
    .split("\n");
  if (lines.some((l) => l.includes(INCOMPLETE))) return `${lines.join("\n")}\n`;
  const fence = lines[0] === "---" ? lines.indexOf("---", 1) : -1;
  const at = fence > 0 ? fence + 1 : lines[0]?.startsWith("```") ? 0 : 1;
  const notice = `> ${INCOMPLETE} fáze „${phaseId}" byla přeskočena dřív, než tento soubor uložila; sestavil ho engine (zdroj: ${source}). Neber ho jako dokončenou práci.`;
  lines.splice(at, 0, "", notice, "");
  return `${lines.join("\n").trim()}\n`;
}

/** Where a partial `produces` file can come from, best first. */
export interface PartialEvidence {
  phaseId: string;
  /** Heading of the stub written when there is no evidence at all. */
  title: string;
  /** The same phase's `produces` file in earlier attempts, newest first. */
  earlier: string[];
  /** The agent's last text, newest attempt first. */
  lastTexts: () => Promise<string[]>;
  /** What the phase was given to work from. */
  handoff: string | null;
}

/**
 * Make sure `dest` (a stepped-past phase's `produces`) holds something the next phase can
 * read. A non-empty file is left untouched. An earlier attempt's file comes first; text
 * files then fall back to the agent's last text, the handoff and a stub. A structured file
 * with no earlier attempt stays missing — the previous phase's output is handed on.
 */
export async function ensurePartialArtifact(dest: string, from: PartialEvidence): Promise<void> {
  if (await hasContent(dest)) return;
  const text = TEXT_EXTENSIONS.has(path.extname(dest).toLowerCase());
  const read = (file: string) => fs.readFile(file, "utf8").catch(() => "");
  let content: string | Buffer | null = null;
  for (const file of from.earlier) {
    if (!(await hasContent(file))) continue;
    content = text
      ? markIncomplete(await read(file), from.phaseId, "dřívější pokus fáze")
      : await fs.readFile(file);
    break;
  }
  if (content === null) {
    if (!text) return;
    const said = (await from.lastTexts()).find((t) => t.trim());
    const given = said || !from.handoff ? "" : await read(from.handoff);
    const evidence = (said || given).slice(-MAX_EVIDENCE_CHARS);
    content = markIncomplete(
      evidence.trim() ? evidence : `# ${from.title}`,
      from.phaseId,
      said ? "poslední text agenta" : given.trim() ? "vstup fáze" : "žádný",
    );
  }
  await fs.mkdir(path.dirname(dest), { recursive: true });
  // Unlink first: `dest` may be the (dangling) handoff symlink into an earlier phase.
  await fs.rm(dest, { force: true });
  await fs.writeFile(dest, content);
  await fs.chmod(dest, 0o444);
}

async function hasContent(file: string): Promise<boolean> {
  return fs.stat(file).then(
    (s) => s.isDirectory() || s.size > 0,
    () => false,
  );
}
