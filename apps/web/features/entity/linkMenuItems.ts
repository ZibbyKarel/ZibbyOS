import type { Project } from "@zibby/contracts";
import type { MenuButtonItem } from "@zibby/design-system";
import type { EntityT } from "./useEntityT";

/**
 * The "+" menu entries shared by the company and team pages: one item per candidate
 * project (its current owner as the description), or one disabled "nothing to add" row.
 */
export function linkMenuItems(
  candidates: Project[],
  ownerOf: (p: Project) => string | undefined,
  onLink: (projectId: string) => void,
  t: EntityT,
): MenuButtonItem[] {
  if (candidates.length === 0) {
    return [{ id: "none", label: t("inline.noCandidates"), disabled: true }];
  }
  return candidates.map((p) => ({
    id: p.id,
    label: p.name,
    description: ownerOf(p),
    onSelect: () => onLink(p.id),
  }));
}
