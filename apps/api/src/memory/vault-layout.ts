import * as path from "node:path";
import type { MemoryTier } from "@zibby/contracts";

/** Vault-relative dirs of the raw/ + wiki/ layout (see docs/plans/mozek-raw-wiki.md). */
export const INBOX_DIR = path.join("raw", "inbox");
export const DAILY_DIR = path.join("raw", "daily");
/** Legacy folders still read (and swept by the layout migration). */
export const LEGACY_DIRS = ["daily", "knowledge", "_raw"] as const;

const TIERS: MemoryTier[] = ["memory", "daily", "knowledge"];

/** Machine/index notes that live in `wiki/meta/`. */
export const META_IDS: ReadonlySet<string> = new Set([
  "self-knowledge",
  "vault-lint",
  "vault-log",
  "knowledge-bases",
  "slack-index",
  "zibby-index",
  "generated-artifacts",
  "source-ledger",
  "vault-location",
  "automation-gaps",
  // Initiative engine I1: the operator's watchlist (read-only for ZIBBY, never ingested).
  "watchlist",
]);

/** True for a vault-relative path inside the quick-capture inbox (new or legacy `_raw/`). */
export function isInboxPath(rel: string): boolean {
  const top = rel.split(path.sep);
  return (top[0] === "raw" && top[1] === "inbox") || top[0] === "_raw";
}

/**
 * Tier of a vault-relative note path. Legacy `daily/`, `knowledge/`, `_raw/` keep
 * mapping as before (mixed vault during rollout).
 */
export function tierOfPath(rel: string, frontmatter: Record<string, unknown>): MemoryTier {
  const [top, second] = rel.split(path.sep);
  if (top === "_raw" || (top === "raw" && second === "inbox")) {
    return TIERS.find((t) => t === frontmatter.tier) ?? "knowledge";
  }
  if (top === "raw") return second === "daily" ? "daily" : "knowledge";
  if (top === "wiki") return "knowledge";
  if (top === "daily" || top === "knowledge") return top;
  // Vault root (MEMORY.md…) and `projects/**` are curated memory.
  return "memory";
}

/** Vault-relative dir ("" = root) a NEW note of `tier`/`id`/`frontmatter` is written to. */
export function placementFor(
  tier: MemoryTier,
  id: string,
  frontmatter: Record<string, unknown>,
): string {
  if (frontmatter.raw === true) return INBOX_DIR;
  if (tier === "memory") return "";
  if (tier === "daily") return DAILY_DIR;
  if (META_IDS.has(id)) return path.join("wiki", "meta");
  if (/^slack-\d/.test(id)) return path.join("raw", "slack");
  if (/distilled-|goal-.*-plan$|generated-|coloring-book-latest/.test(id)) {
    return path.join("raw", "runs");
  }
  if (frontmatter.type === "report" || /-(report|audit|published)$/.test(id))
    return path.join("raw", "reports");
  if (/^department-.*-moc$/.test(id)) return path.join("wiki", "departments");
  if (id.includes("shoptet-review-pack") || frontmatter.type === "review-pack") {
    return path.join("wiki", "review-packs");
  }
  return path.join("wiki", "topics");
}
