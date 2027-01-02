"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { Chip, type ChipTone, Tooltip } from "@zibby/design-system";
import type { RecipesRepoState } from "@zibby/contracts";
import { useRecipesStatusQuery } from "../queries/useRecipesStatusQuery";

export enum RecipesStatusChipTestId {
  Link = "recipes-status-chip",
}

export const RECIPES_SETTINGS_HREF = "/system/settings/runtime#recipes";

export const RECIPES_STATE_TONE: Record<RecipesRepoState, ChipTone> = {
  clean: "done",
  pending: "working",
  dirty: "wait",
  unpushed: "wait",
  behind: "wait",
  conflict: "error",
  blocked: "error",
  error: "error",
  "not-configured": "idle",
};

/** Next to the sync button: shown only when the recipes repo needs attention; links to the details. */
export function RecipesStatusChip() {
  const t = useTranslations("recipesSync");
  const { data } = useRecipesStatusQuery();
  if (!data || data.state === "clean" || data.state === "not-configured") return null;
  const reasons = data.problems.join("; ") || data.error;
  return (
    <Tooltip
      content={
        reasons ||
        t("counts", {
          uncommitted: data.uncommitted,
          unpushed: data.unpushed,
          behind: data.behind,
        })
      }
      side="bottom"
    >
      <Link data-testid={RecipesStatusChipTestId.Link} href={RECIPES_SETTINGS_HREF}>
        <Chip dot tone={RECIPES_STATE_TONE[data.state]}>
          {t(`state.${data.state}`)}
        </Chip>
      </Link>
    </Tooltip>
  );
}
