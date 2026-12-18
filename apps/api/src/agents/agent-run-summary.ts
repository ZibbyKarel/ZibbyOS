import { SUMMARY_TEXT_CAP } from "../workflows/run-summary";

/** An agent's own "I could not finish" line (OPERATING_CONTRACT), at the start of a log line. */
const BLOCKED_LINE = /^ZIBBY_STATUS:\s*blocked\b(.*)$/;
/** Log lines that are not the agent's own text: status, gate, tool, thinking, footer, error markers. */
const NOISE_LINE = /^(ZIBBY_STATUS:|[●💭▶⚠✖⛨]|───|PROGRESS\b|INTENT\b)/u;
/** A tool call, a tool result head or a gate line — the agent's final text starts after the last one. */
const BOUNDARY_LINE = /^(● {1}| {2}⎿|⛨ )/u;

export interface AgentSummaryFacts {
  agentId: string;
  /** Terminal run status. */
  status: "done" | "error" | "interrupted";
}

/** Body when there is nothing real to say — {@link summaryBody} reports it as empty. */
const NO_SUMMARY = "_No run summary was written._";

const cap = (s: string): string =>
  s.length > SUMMARY_TEXT_CAP ? `${s.slice(0, SUMMARY_TEXT_CAP)}\n\n[truncated]` : s;

/** The reason of the LAST `ZIBBY_STATUS: blocked <why>` line in the log, else null. */
export function blockedReasonOf(log: string): string | null {
  let reason: string | null = null;
  for (const line of log.split(/\r?\n/)) {
    const m = BLOCKED_LINE.exec(line);
    if (m) reason = m[1]?.trim() || "blocked";
  }
  return reason;
}

/**
 * The agent's final message: the text after the last tool result at the end of the log, with
 * status / gate / footer / error marker lines dropped. Empty when the log ends in a tool call.
 */
export function lastAgentText(log: string): string {
  const lines = log.split(/\r?\n/);
  // Trailing noise first: a blocked run ends text → ZIBBY_STATUS → ✖ → ⛨ gate lines.
  let end = lines.length;
  while (end > 0 && (!lines[end - 1]?.trim() || NOISE_LINE.test(lines[end - 1] ?? ""))) end--;
  let start = end;
  while (start > 0 && !BOUNDARY_LINE.test(lines[start - 1] ?? "")) start--;
  // The head of a tool result is followed by 5-space continuation lines: not agent text.
  if (/^ {2}⎿/u.test(lines[start - 1] ?? "")) {
    while (start < end && /^ {5}/.test(lines[start] ?? "")) start++;
  }
  return lines
    .slice(start, end)
    .filter((l) => !NOISE_LINE.test(l))
    .join("\n")
    .trim();
}

/**
 * The engine's `output/summary.md` for an agent run, same shape the web parser and the memory
 * distiller read from a workflow run: frontmatter, then `## Summary`. `outcome` is set only
 * when it is a fact (blocked → needs-decision, error/interrupted → failed); otherwise omitted.
 */
export function buildAgentRunSummary(
  f: AgentSummaryFacts,
  prose: string | null,
  log: string,
): string {
  const blocked = blockedReasonOf(log);
  const outcome = blocked ? "needs-decision" : f.status === "done" ? null : "failed";
  const front = [
    "---",
    ...(outcome ? [`outcome: ${outcome}`] : []),
    `agent: ${JSON.stringify(f.agentId)}`,
    `status: ${f.status}`,
    "---",
  ].join("\n");
  const text = prose?.trim()
    ? prose.trim()
    : [
        blocked ? `**Blocked:** ${blocked}` : "",
        !blocked && f.status === "error" ? "**Failed:** the run ended with an error." : "",
        f.status === "interrupted"
          ? "**Interrupted:** the run was stopped before it finished."
          : "",
        lastAgentText(log),
      ]
        .filter(Boolean)
        .join("\n\n") || NO_SUMMARY;
  return `${front}\n\n## Summary\n\n${cap(text)}\n`;
}

/** Placeholder bodies: an agent run's, and a workflow run's (with or without a handoff below). */
const PLACEHOLDER_LINE = /^_No run summary was written[^_]*_$/;
/** A line labelled as the ask (the run-summary skill's "Asked — what the task was"). */
const ASK_LINE = /^(asked|zadání|úkol|task|request|požadavek)\s*[:—-]/i;

/**
 * The prose under `## Summary` (to the next `## ` heading or EOF) of an agent run summary or a
 * workflow one (frontmatter, blockquote, facts table before it). Placeholder-only bodies are empty.
 */
export function summaryBody(md: string): string {
  const body = /^## Summary[^\n]*\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(md)?.[1]?.trim() ?? "";
  return PLACEHOLDER_LINE.test(body) ? "" : body;
}

const norm = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/**
 * A one-line excerpt for the task outcome: first meaningful line, markdown stripped, ≤ `max`
 * chars. Skips placeholder lines, ask-labelled lines and (given `echo`, the task text) lines
 * repeating the task; `Blocked:` / `Failed:` leads are never skipped. If all are skipped, the
 * first meaningful line wins.
 */
export function summaryLine(md: string, max: number, echo?: string): string {
  const lines = summaryBody(md)
    .split(/\r?\n/)
    .map((l) =>
      l
        .replace(/^\s*(?:[-*]|#+|\d+\.)\s+/, "")
        .replace(/`|\*\*|__/g, "")
        .trim(),
    )
    .filter(Boolean);
  const task = norm(echo ?? "").slice(0, 200);
  const isEcho = (l: string): boolean => {
    const a = norm(l);
    return a.length >= 12 && task.length >= 12 && (task.startsWith(a) || a.startsWith(task));
  };
  const first =
    lines.find((l) => !PLACEHOLDER_LINE.test(l) && !ASK_LINE.test(l) && !isEcho(l)) ??
    lines[0] ??
    "";
  return first.length > max ? `${first.slice(0, max - 1)}…` : first;
}
