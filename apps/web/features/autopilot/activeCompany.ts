import type { Company } from "@zibby/contracts";

/** What the top-bar company segment shows for this machine's `companies` list. */
export type ActiveCompanyView =
  | { kind: "all" }
  | { kind: "one"; company: Company }
  | { kind: "many"; count: number }
  | { kind: "unknown" };

/** Missing or empty `ids` = every company runs here (see `isCompanyArmed`). */
export function activeCompanyView(
  companies: readonly Company[],
  ids: readonly string[] | undefined,
): ActiveCompanyView {
  if (!ids || ids.length === 0) return { kind: "all" };
  if (ids.length > 1) return { kind: "many", count: ids.length };
  const company = companies.find((c) => c.id === ids[0]);
  return company ? { kind: "one", company } : { kind: "unknown" };
}
