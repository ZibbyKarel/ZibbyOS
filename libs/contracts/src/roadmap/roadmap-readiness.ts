import type { RoadmapItem } from "./roadmap-item.schema";

/**
 * Is this dependency out of the way? `done` is; so is a closed item (`archived`
 * with a `resolution`). A plain `archived` one is only a copy the source stopped
 * returning, not proof that the work is over, so it keeps blocking. A duplicate
 * is only as cleared as the item it points to, because the work still has to
 * happen there. An id that does not resolve, and a duplicate chain that loops,
 * are not cleared (fail closed).
 */
export function isCleared(id: string, get: (id: string) => RoadmapItem | undefined): boolean {
  const seen = new Set<string>();
  let next = id;
  while (!seen.has(next)) {
    seen.add(next);
    const dep = get(next);
    if (dep?.lifecycle === "done") return true;
    if (dep?.lifecycle !== "archived" || !dep.resolution) return false;
    if (dep.resolution !== "duplicate") return true;
    if (!dep.duplicateOf) return false;
    next = dep.duplicateOf;
  }
  return false;
}

/**
 * `blocked(item) = !item.overrideBlocked && item.dependsOn.some(id =>
 * !isCleared(id, get))`. Pure: takes the lookup as a parameter rather than
 * importing a store, so it has no I/O and no zod runtime dependency (only the
 * `RoadmapItem` type).
 */
export function isBlocked(
  item: RoadmapItem,
  get: (id: string) => RoadmapItem | undefined,
): boolean {
  if (item.overrideBlocked) return false;
  return item.dependsOn.some((id) => !isCleared(id, get));
}

/**
 * The awaiting-merge parent this item can be stacked on, or `undefined`. Only a
 * PR-output item that is not overridden qualifies, and only when exactly one
 * dependency is still uncleared, that one is `awaiting-merge`, and its last run
 * has a `branch` and a `prNumber` and is not itself stacked (one level only).
 */
export function stackParent(
  item: RoadmapItem,
  get: (id: string) => RoadmapItem | undefined,
): RoadmapItem | undefined {
  if (item.overrideBlocked) return undefined;
  if (item.output && item.output.type !== "pr") return undefined;
  const open = item.dependsOn.filter((id) => !isCleared(id, get));
  if (open.length !== 1 || open[0] === undefined) return undefined;
  const parent = get(open[0]);
  if (parent?.lifecycle !== "awaiting-merge") return undefined;
  const last = parent.runs[parent.runs.length - 1];
  if (!last?.branch || last.prNumber == null || last.stackedOn) return undefined;
  return parent;
}

/** Blocked and not resolvable by stacking on an awaiting-merge parent. */
export function isGated(item: RoadmapItem, get: (id: string) => RoadmapItem | undefined): boolean {
  return isBlocked(item, get) && !stackParent(item, get);
}

/**
 * The board's five states, of which three are columns: `ready` (TO DO),
 * `in-progress` and `done`. `blocked` is a real state but no longer a column —
 * a blocked item renders inside TO DO carrying its own badge, sorted below
 * everything unblocked (see the web board's `BOARD_COLUMNS`). `archived` has
 * never been a column — the board filters it out entirely (DECISIONS.md D-004).
 */
export type RoadmapReadiness = "archived" | "blocked" | "ready" | "in-progress" | "done";

/**
 * Map an item + a dependency lookup to its board state. Order matters
 * (DECISIONS.md D-004): `done` first — a finished item stays finished even if
 * an edge is added to it later — then `archived`, then the derived `blocked`
 * check (`isGated`: blocked and not stackable on an awaiting-merge parent) (checked before lifecycle, so a blocked-but-`enqueued` item reads as
 * blocked rather than in-progress), then `enqueued`/`running`/
 * `awaiting-merge`/`external` → `in-progress`, and everything else (`todo`,
 * `failed`) → `ready`. `failed` deliberately maps to TO DO, not its own column: the
 * operator can act on it right now (Restart/Resume), and it still never
 * unblocks a dependent (see {@link isCleared}).
 */
export function readiness(
  item: RoadmapItem,
  get: (id: string) => RoadmapItem | undefined,
): RoadmapReadiness {
  if (item.lifecycle === "done") return "done";
  if (item.lifecycle === "archived") return "archived";
  if (isGated(item, get)) return "blocked";
  if (
    item.lifecycle === "enqueued" ||
    item.lifecycle === "running" ||
    item.lifecycle === "awaiting-merge" ||
    item.lifecycle === "external"
  ) {
    return "in-progress";
  }
  return "ready";
}
