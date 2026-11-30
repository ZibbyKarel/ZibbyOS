import { type RunOutcome, RunOutcomeSchema } from "@zibby/contracts";

/**
 * Split an engine `output/summary.md` into its outcome and markdown body. The frontmatter is
 * read only for `outcome` (validated against the contract enum) and is never rendered — the
 * file is untrusted data. Without a frontmatter block the whole text is the body.
 */
export function parseRunSummary(raw: string): { outcome: RunOutcome | undefined; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(raw);
  if (!m) return { outcome: undefined, body: raw.trim() };
  const value = /^outcome:\s*["']?([\w-]+)["']?\s*$/m.exec(m[1] ?? "")?.[1];
  const parsed = RunOutcomeSchema.safeParse(value);
  return { outcome: parsed.success ? parsed.data : undefined, body: raw.slice(m[0].length).trim() };
}
