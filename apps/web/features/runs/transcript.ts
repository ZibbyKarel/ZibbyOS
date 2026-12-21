/**
 * Client-side re-parser for a flattened run transcript.
 *
 * The server already flattens `claude -p --output-format stream-json` into a
 * plain-text log (`apps/api/src/runner/claude-stream-format.ts` — the plain log
 * file stays the source of truth). That log is NOT plain prose, though: it is
 * glyph-prefixed scaffolding interleaved with the agent's own markdown text.
 * This re-parses it back into typed segments so the UI can render the agent text
 * as formatted markdown while keeping the scaffolding legible as mono rows.
 *
 * The glyph vocabulary mirrors the formatter (kept deliberately small) and is
 * matched STRICTLY at line-start:
 *
 *   - `▶ `   → system  (model / session header)        [formatSystem]
 *   - `💭 `  → thinking (extended thinking, truncated)  [renderAssistantBlock]
 *   - `● `   → tool     (a tool call)                   [renderToolUse]
 *   - `  ⎿ ` → result   (a tool-result block; 5-space   [renderUserBlock]
 *               continuation lines fold into it)
 *   - `⛨ `  → gate    (a permission-gate decision line)
 *   - `─── ` → footer   (the closing `─── done …` line) [formatResult]
 *   - a `rate_limit_event` JSON line → dropped (operator noise; the formatter
 *               passes these through verbatim).
 *
 * Everything else accumulates into a contiguous `text` (markdown) segment, so a
 * multi-line list or fenced code block reaches the renderer as ONE source
 * string. No fenced-glyph state machine: the glyphs are box-drawing/dot
 * characters that effectively never start a line of prose or code, and result
 * bodies are already mono via their indentation — line-start anchoring suffices.
 */

export type TranscriptSegment =
  | { kind: "text"; markdown: string } // contiguous agent text → markdown
  | { kind: "thinking"; text: string } // 💭 line (glyph stripped)
  | { kind: "tool"; text: string } // ● line (glyph stripped)
  | { kind: "result"; text: string } // ⎿ block (multi-line, grouped; kept raw)
  | { kind: "system"; text: string } // ▶ line (glyph stripped)
  | { kind: "gate"; text: string } // ⛨ line (glyph stripped)
  | { kind: "footer"; text: string }; // ─── line (glyph stripped)

/** A `⎿` result continuation line: the formatter indents these with 5 spaces. */
const RESULT_CONTINUATION = /^ {5}/;

/** True for a line the formatter passed through verbatim that is operator noise. */
function isDroppedJsonLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) return false; // cheap guard before JSON.parse
  let value: unknown;
  try {
    value = JSON.parse(trimmed);
  } catch {
    return false;
  }
  return (
    typeof value === "object" &&
    value !== null &&
    ((value as Record<string, unknown>).type === "rate_limit_event" ||
      "rate_limit_info" in (value as Record<string, unknown>))
  );
}

/** SGR colour codes — a non-claude stage CLI (pnpm, tsc, vitest) writes them to its log. */

const ANSI = /\u001b\[[0-9;]*m/g;
const GLYPH_LINE = /^(▶ |💭 |● |⛨ |─── | {2}⎿)/m;
/** A gate line is denied only when its text says so — never judged by error words. */
const DENIED_GATE = /→ denied:/;
export const isDeniedGate = (text: string): boolean => DENIED_GATE.test(text);
/** pnpm install chatter: the `Progress:` ticker and the `+++` added-packages bar. */
const INSTALL_NOISE = /^(Progress: |\+{3,}$)/;

/**
 * A glyph-less log carrying colour codes or install noise is raw stage-CLI output
 * (e.g. `verify`), not agent prose — rendering it as markdown mangles `+++`,
 * `---`, `#` and `*`. Show it as one mono row, minus both kinds of noise.
 */
function parseRawLog(text: string): TranscriptSegment[] {
  const body = text
    .split("\n")
    .map((l) => l.replace(/\r+$/, ""))
    .filter((l) => !INSTALL_NOISE.test(l))
    .join("\n")
    .trim();
  return body ? [{ kind: "result", text: body }] : [];
}

/**
 * A tool phase's log (a non-claude stage CLI) as raw mono rows: ANSI stripped, a
 * `\r` redraw keeps only its final state, install noise and blank lines dropped,
 * leading indentation kept.
 */
export function rawLogLines(rawText: string): string[] {
  return rawText
    .replace(ANSI, "")
    .split("\n")
    .map((l) => {
      const crlf = l.replace(/\r+$/, "");
      return crlf.slice(crlf.lastIndexOf("\r") + 1);
    })
    .filter((l) => l.trim() && !INSTALL_NOISE.test(l));
}

/**
 * A non-empty log with no transcript glyph line (a fire log, a plain stage CLI): its
 * lines are not agent prose, so it renders raw mono — markdown would join them.
 */
export function isPlainLog(rawText: string): boolean {
  return rawText.length > 0 && !GLYPH_LINE.test(rawText.replace(ANSI, ""));
}

export function parseTranscript(rawText: string): TranscriptSegment[] {
  const text = rawText.replace(ANSI, "");
  const hasNoise = text !== rawText || /^Progress: /m.test(text);
  if (hasNoise && !GLYPH_LINE.test(text)) return parseRawLog(text);
  const segments: TranscriptSegment[] = [];
  let textBuf: string[] = [];
  let resultBuf: string[] | null = null;

  const flushText = (): void => {
    if (textBuf.length === 0) return;
    // Trim blank leading/trailing LINES only — never the leading whitespace of a
    // real first line (an indented code block would otherwise lose its indent).
    const markdown = textBuf.join("\n").replace(/^\n+|\n+$/g, "");
    textBuf = [];
    if (markdown.trim()) segments.push({ kind: "text", markdown });
  };
  const flushResult = (): void => {
    if (resultBuf && resultBuf.length > 0) {
      segments.push({ kind: "result", text: resultBuf.join("\n") });
    }
    resultBuf = null;
  };

  for (const raw of text.split("\n")) {
    // A bare `\r` is a terminal redraw (tqdm/progress bars from a non-claude stage
    // CLI): only the text after the last one is what a terminal would show. Such a
    // line is tool output, not agent prose — render its final state as a raw mono row.
    const crlf = raw.replace(/\r+$/, "");
    const cr = crlf.lastIndexOf("\r");
    const line = cr === -1 ? crlf : crlf.slice(cr + 1);
    if (cr !== -1 && !resultBuf) {
      flushText();
      if (line.trim()) segments.push({ kind: "result", text: line });
      continue;
    }

    // Inside a result block, fold 5-space continuation lines; anything else ends it.
    if (resultBuf) {
      if (RESULT_CONTINUATION.test(line)) {
        resultBuf.push(line);
        continue;
      }
      flushResult();
    }

    if (isDroppedJsonLine(line)) {
      // A rate_limit event marks a message boundary — flush any pending text.
      flushText();
      continue;
    }

    if (line.startsWith("  ⎿")) {
      flushText();
      resultBuf = [line];
      continue;
    }
    if (line.startsWith("▶ ")) {
      flushText();
      segments.push({ kind: "system", text: line.slice(2) });
      continue;
    }
    if (line.startsWith("💭 ")) {
      flushText();
      segments.push({ kind: "thinking", text: line.replace(/^💭 /, "") });
      continue;
    }
    if (line.startsWith("● ")) {
      flushText();
      segments.push({ kind: "tool", text: line.slice(2) });
      continue;
    }
    if (line.startsWith("⛨ ")) {
      flushText();
      segments.push({ kind: "gate", text: line.slice(2) });
      continue;
    }
    if (line.startsWith("─── ")) {
      flushText();
      segments.push({ kind: "footer", text: line.slice(4) });
      continue;
    }

    textBuf.push(line);
  }

  flushResult();
  flushText();
  return segments;
}

/**
 * A grouped transcript unit: every {@link TranscriptSegment} passes through
 * unchanged EXCEPT a `tool` segment immediately followed by its `result` — those
 * fold into one `toolCall` group so the UI can render a single collapsible unit
 * (trigger row + optional body) instead of two adjacent segments.
 */
export type TranscriptGroup =
  | TranscriptSegment // everything else, unchanged
  | { kind: "toolCall"; tool: string; result?: string } // ● + its immediate ⎿, folded
  | { kind: "hidden"; count: number }; // focus mode: this many lines were dropped here

/**
 * Fold `tool` + immediately-following `result` segments into one `toolCall` group.
 * `parseTranscript` itself stays untouched (its output and tests are unaffected) —
 * this is a pure post-processing pass. A `tool` segment not followed by a `result`
 * becomes a `toolCall` with no `result` (a tool call with no output). A `result`
 * with no preceding `tool` (rare) passes through unchanged, as does everything else.
 */
export function groupTranscript(segments: TranscriptSegment[]): TranscriptGroup[] {
  const groups: TranscriptGroup[] = [];
  let i = 0;
  while (i < segments.length) {
    const seg = segments[i];
    if (!seg) break;

    if (seg.kind === "tool") {
      // Gate lines may sit between the call and its result; they follow the fold.
      let j = i + 1;
      while (segments[j]?.kind === "gate") j += 1;
      const next = segments[j];
      if (next && next.kind === "result") {
        groups.push({ kind: "toolCall", tool: seg.text, result: next.text });
        for (let k = i + 1; k < j; k += 1) {
          const gate = segments[k];
          if (gate) groups.push(gate);
        }
        i = j + 1;
        continue;
      }
      groups.push({ kind: "toolCall", tool: seg.text });
      i += 1;
      continue;
    }

    groups.push(seg);
    i += 1;
  }
  return groups;
}

/** A log line that reports a failure — kept visible in focus mode. */
export const ERROR_PATTERN = /\b(error|failed|exception|traceback|chyba|selhal)\b/i;
/** A log line that says the run is waiting on the operator — kept visible in focus mode. */
export const WAITING_PATTERN =
  /(awaiting[- ]approval|čeká na (schválení|operátora|tebe)|waiting for (approval|operator))/i;

const important = (text: string): boolean => ERROR_PATTERN.test(text) || WAITING_PATTERN.test(text);
const lineCount = (text: string): number => text.split("\n").length;

/**
 * Focus mode: only what matters in a grouped transcript. Keeps system headers, the
 * footer, every tool call as a one-line header, standalone results (a raw stage-CLI
 * log), the LAST text block (the current summary / result) and anything matching
 * {@link ERROR_PATTERN} / {@link WAITING_PATTERN}. Drops thinking and earlier text;
 * each run of dropped lines becomes one `hidden` marker. A tool result that reports
 * an error or a wait is split out as a visible `result` (a collapsed one would hide it).
 */
export function focusTranscript(groups: TranscriptGroup[]): TranscriptGroup[] {
  let lastText = -1;
  groups.forEach((g, i) => {
    if (g.kind === "text") lastText = i;
  });
  const out: TranscriptGroup[] = [];
  let hidden = 0;
  const keep = (g: TranscriptGroup): void => {
    if (hidden > 0) out.push({ kind: "hidden", count: hidden });
    hidden = 0;
    out.push(g);
  };
  groups.forEach((g, i) => {
    if (g.kind === "toolCall") {
      if (g.result !== undefined && important(g.result)) {
        keep({ kind: "toolCall", tool: g.tool });
        out.push({ kind: "result", text: g.result });
      } else keep(g);
    } else if (g.kind === "text") {
      if (i === lastText || important(g.markdown)) keep(g);
      else hidden += lineCount(g.markdown);
    } else if (g.kind === "thinking") {
      if (important(g.text)) keep(g);
      else hidden += lineCount(g.text);
    } else if (g.kind === "gate") {
      if (isDeniedGate(g.text)) keep(g);
      else hidden += 1;
    } else keep(g);
  });
  if (hidden > 0) out.push({ kind: "hidden", count: hidden });
  return out;
}
