import { isDeepStrictEqual } from "node:util";
import type { Goal, GoalCeiling, GoalScope, UpdateGoalInput } from "@zibby/contracts";

const CEILING_RANK: Record<GoalCeiling, number> = { tier1: 1, tier2: 2, tier3: 3 };

/** Fields whose every change needs the operator token (they can grant more work or spend). */
const GUARDED_ON_CHANGE = [
  "engine",
  "director",
  "loop",
  "plannerModel",
  "plannerEffort",
  "deadline",
  "cadence",
  "cycleHours",
] as const;

/** A cap goes up or away (absent = unlimited); adding or lowering one narrows. */
const capWidens = (before: number | undefined, after: number | undefined) =>
  before !== undefined && (after === undefined || after > before);

/** `none`, a subset of a stored projects list, or the identical scope; anything else widens. */
function scopeNarrows(before: GoalScope, after: GoalScope): boolean {
  if (after.kind === "none" || isDeepStrictEqual(before, after)) return true;
  if (after.kind !== "projects" || before.kind !== "projects") return false;
  return after.projectIds.every((id) => before.projectIds.includes(id));
}

/**
 * Which fields of `patch` widen the stored goal's mandate (the operator token is then needed):
 * enabling it, raising the ceiling, raising or removing a budget cap, adding a directional block
 * or raising its monthly decision cap, a scope that is not provably narrower, adding a mandate
 * verb or clearing the verbs, moving `expiresAt` later or clearing it, or any change to
 * the engine, director, loop, planner model/effort or timing. Values are compared with the stored goal, so re-sending
 * unchanged fields is open. Empty = the patch only narrows or edits text.
 */
export function goalPatchWidens(stored: Goal, patch: UpdateGoalInput): string[] {
  const widened: string[] = [];
  if (patch.enabled === true && !stored.enabled) widened.push("enabled");
  if (patch.ceiling && CEILING_RANK[patch.ceiling] > CEILING_RANK[stored.ceiling]) {
    widened.push("ceiling");
  }
  // `budget` and `directional` replace the stored object whole (`null` clears it).
  if (patch.budget !== undefined) {
    const next = patch.budget ?? {};
    if (
      capWidens(stored.budget?.maxRunsPerCycle, next.maxRunsPerCycle) ||
      capWidens(stored.budget?.maxCostUsdPerCycle, next.maxCostUsdPerCycle)
    ) {
      widened.push("budget");
    }
  }
  // A directional block is what lets the engine start decisions on its own (capped per month):
  // adding one or raising its cap widens, clearing it narrows.
  if (
    patch.directional &&
    (!stored.directional ||
      patch.directional.maxDecisionsPerMonth > stored.directional.maxDecisionsPerMonth)
  ) {
    widened.push("directional");
  }
  if (patch.scope && !scopeNarrows(stored.scope, patch.scope)) widened.push("scope");
  // Verbs only filter: clearing them, or adding a kind the stored list lacks, allows more.
  // `triage-ticket` is opt-in, so listing it widens even a goal that had no list.
  if (patch.verbs !== undefined) {
    const before = stored.verbs;
    const added = patch.verbs?.some((v) => (before ? !before.includes(v) : v === "triage-ticket"));
    if (added || (patch.verbs === null && before)) widened.push("verbs");
  }
  // The end of the mandate: moving it later or removing it widens. NaN-safe: against an
  // unparseable stored value every change widens.
  if (patch.expiresAt !== undefined && stored.expiresAt !== undefined) {
    const before = Date.parse(stored.expiresAt);
    if (patch.expiresAt === null || !(Date.parse(patch.expiresAt) <= before)) {
      widened.push("expiresAt");
    }
  }
  for (const key of GUARDED_ON_CHANGE) {
    // An absent engine is the planner.
    const was = key === "engine" ? (stored.engine ?? "planner") : stored[key];
    if (patch[key] !== undefined && !isDeepStrictEqual(patch[key] ?? undefined, was)) {
      widened.push(key);
    }
  }
  return widened;
}
