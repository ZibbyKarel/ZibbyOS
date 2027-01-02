import type { NoteDomain, SearchHit } from "@zibby/contracts";
import type { BoardRun } from "../blackboard/board-run";
import { envelopeInbound } from "../shared/text/untrusted-envelope";
import { type RunScope, hasTrustedId, mentionsProject, notesForRun } from "./run-wall";
import type { VaultService } from "./vault.service";

/** Cap on how many memory hits a recall surfaces — signal, not the whole vault. */
export const MAX_RECALL_HITS = 5;

/** Max matching conversation entries returned per Slack digest note. */
export const MAX_SLACK_ENTRIES = 3;

/** Characters of one note a run gets per hit: it has no tool that opens a note. */
export const RUN_EXCERPT = 2_000;

const SLACK_DIGEST_ID = /^slack-(\d{4}-\d{2}-\d{2})$/;

const fold = (s: string): string => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Query terms (>= 3 chars), case- and diacritics-folded. */
export function queryTerms(query: string, folded = true): string[] {
  return (folded ? fold(query) : query.toLowerCase())
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t.length >= 3);
}

/**
 * Pull the conversation entries of a Slack digest note (`slack-YYYY-MM-DD`) that
 * mention a query term — verbatim, so the per-conversation channel/time/link survive.
 * Full form: each `### …` block under `## Konverzace`; compacted form: each top-level
 * `- **…` bullet. No entry matches -> the `## Přehled` text / `**Shrnutí` line.
 * Returns `null` when the id is not a Slack digest. Prefixed with the date.
 */
export function extractSlackEntries(id: string, body: string, query: string): string | null {
  const date = SLACK_DIGEST_ID.exec(id)?.[1];
  if (!date) return null;
  const terms = queryTerms(query);
  const lines = body.split("\n");
  const blocks: string[] = [];
  const compacted = lines.some((l) => l.startsWith("**Shrnutí"));
  if (compacted) {
    blocks.push(...lines.filter((l) => l.startsWith("- **")));
  } else {
    const start = lines.findIndex((l) => /^##\s+Konverzace/.test(l));
    let cur: string[] | null = null;
    for (const l of start < 0 ? [] : lines.slice(start + 1)) {
      if (/^##\s/.test(l)) break;
      if (l.startsWith("### ")) {
        if (cur) blocks.push(cur.join("\n").trim());
        cur = [];
      }
      cur?.push(l);
    }
    if (cur) blocks.push(cur.join("\n").trim());
  }
  const matched = blocks
    .filter((b) => terms.some((t) => fold(b).includes(t)))
    .slice(0, MAX_SLACK_ENTRIES);
  if (matched.length > 0) return `${date}\n${matched.join("\n")}`;
  let fallback: string;
  if (compacted) {
    fallback = lines.find((l) => l.startsWith("**Shrnutí")) ?? "";
  } else {
    const at = lines.findIndex((l) => /^##\s+Přehled/.test(l));
    const rest = at < 0 ? [] : lines.slice(at + 1);
    const end = rest.findIndex((l) => /^##\s/.test(l));
    fallback = (end < 0 ? rest : rest.slice(0, end)).join("\n").trim();
  }
  return `${date}\n${fallback}`.trim();
}

/**
 * The part of a note a run sees: all of it when it fits, else the lines sharing most terms
 * with the query (later ones first on a tie, so the newest lessons win), then the note's
 * start, in note order.
 */
function excerpt(body: string, query: string): string {
  const text = body.trim();
  if (text.length <= RUN_EXCERPT) return text;
  const terms = queryTerms(query);
  const lines = text.split("\n").map((line, at) => {
    const folded = fold(line);
    return { line, at, score: terms.filter((t) => folded.includes(t)).length };
  });
  const ranked = [...lines].sort(
    (a, b) => b.score - a.score || (a.score > 0 ? b.at - a.at : a.at - b.at),
  );
  const picked: typeof lines = [];
  let size = 0;
  for (const l of ranked) {
    const line = l.line.slice(0, RUN_EXCERPT);
    if (size + line.length + 1 > RUN_EXCERPT) continue;
    size += line.length + 1;
    picked.push({ ...l, line });
  }
  return picked
    .sort((a, b) => a.at - b.at)
    .map((l, i, all) => (i > 0 && all[i - 1]?.at !== l.at - 1 ? `…\n${l.line}` : l.line))
    .join("\n");
}

/** DI token for the run → scope lookup (memory must not depend on the runners). */
export const RUN_PROJECT_RESOLVER = Symbol("RUN_PROJECT_RESOLVER");
export interface RunProjectResolver {
  projectIdForRun(runId: string): Promise<string | null>;
  /** The life-domain of a run that has no project; absent means work. */
  domainForRun?(runId: string): Promise<NoteDomain | undefined>;
  /** The blackboard identity of a run; null when the run or its project cannot be determined. */
  boardRun?(runId: string, phaseId?: string): Promise<BoardRun | null>;
}

/**
 * Search the Obsidian vault and render the top few hits compactly (title +
 * snippet), in Czech — the shared implementation behind the `recall_memory`
 * MCP tool, reused by both the chat-scoped controller (`chat-mcp.controller.ts`)
 * and the entity-directory controller (`entity-mcp.controller.ts`) so the
 * vault-search + formatting logic lives in exactly one place. A hit's title and
 * snippet are vault-note content (imports, model output), so both sit inside the
 * envelope (Law 4); only the tier stays bare.
 *
 * With `run` (the `zibby-entities` MCP any run is granted) the search itself sees only
 * the notes behind {@link notesForRun}, the wall grounding uses, and each hit carries an
 * excerpt of the note. A query naming the run's project always returns its own note.
 * Without `run` this is the operator's own chat recall, unscoped: the operator is the
 * principal (F8 decision).
 */
export async function recallMemory(
  vault: VaultService,
  query: string,
  run?: RunScope,
): Promise<string> {
  const within = run && (await notesForRun(vault, run));
  let hits = await searchWithTermFallback((q) => vault.search(q, within), query);
  // The run's brief says to search its project, whose id need not stand in the note.
  const projectId = run?.projectId;
  if (within && projectId && mentionsProject(query, projectId)) {
    const own = within.find((n) => n.id === projectId && hasTrustedId(n));
    if (own) {
      const hit = { id: own.id, title: own.title, tier: own.tier, snippet: "" };
      hits = [hit, ...hits.filter((h) => h.id !== own.id)];
    }
  }
  if (hits.length === 0) {
    return `V paměti jsem nic k „${query}" nenašel.`;
  }
  const lines = await Promise.all(
    hits.slice(0, MAX_RECALL_HITS).map(async (h) => {
      // By id, so only for the operator: a run reads the file that was checked.
      const slack =
        !run && SLACK_DIGEST_ID.test(h.id)
          ? extractSlackEntries(h.id, (await vault.note(h.id)).body ?? "", query)
          : null;
      const note = within?.find((n) => n.id === h.id);
      const found = slack ?? (excerpt(note?.body ?? "", query) || h.snippet);
      const title = h.title.replace(/\s+/g, " ");
      return `- (${h.tier}): ${envelopeInbound(`Title: ${title}\n\n${found}`)}`;
    }),
  );
  return [`Našel jsem v paměti k „${query}":`, ...lines].join("\n");
}

/**
 * `vault.search` is a whole-query substring match, so a natural-language question
 * ("s kým jsem řešil migraci DNS…") never matches. When the full query finds nothing,
 * search each term (>= 3 chars) and rank notes by rarity-weighted term coverage.
 */
async function searchWithTermFallback(
  search: (q: string) => Promise<SearchHit[]>,
  query: string,
): Promise<SearchHit[]> {
  const direct = await search(query);
  if (direct.length > 0) return direct;
  // raw (unfolded) terms: search is a plain substring match on the original text
  const terms = [...new Set(queryTerms(query, false))];
  if (terms.length < 2) return direct;
  const byId = new Map<string, { hit: SearchHit; score: number }>();
  for (const term of terms) {
    const found = await search(term);
    for (const hit of found) {
      const prev = byId.get(hit.id);
      const w = 1 / found.length;
      byId.set(hit.id, { hit: prev?.hit ?? hit, score: (prev?.score ?? 0) + w });
    }
  }
  return [...byId.values()].sort((a, b) => b.score - a.score).map((e) => e.hit);
}
