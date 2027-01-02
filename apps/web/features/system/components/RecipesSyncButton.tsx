"use client";

import { useTranslations } from "next-intl";
import { Button } from "@zibby/design-system";
import type { RecipesSyncResult } from "@zibby/contracts";
import { toastBus } from "../../../components/Toaster/toastBus";
import { useSyncRecipesMutation } from "../mutations/useSyncRecipesMutation";

export enum RecipesSyncButtonTestId {
  Button = "recipes-sync-button",
}

const OK_TOAST: Partial<
  Record<RecipesSyncResult["status"], "updated" | "pushed" | "cloned" | "upToDate">
> = {
  updated: "updated",
  pushed: "pushed",
  cloned: "cloned",
  "up-to-date": "upToDate",
};

/** AI sub-nav and Settings action: sync the recipes repo, then toast what happened. */
export function RecipesSyncButton() {
  const t = useTranslations("recipesSync");
  const { mutate, isPending } = useSyncRecipesMutation();
  return (
    <Button
      data-testid={RecipesSyncButtonTestId.Button}
      disabled={isPending}
      icon="refresh"
      intent="ghost"
      loading={isPending}
      onClick={() =>
        mutate(
          { body: {} },
          {
            onSuccess: ({ body }) => {
              const ok = OK_TOAST[body.status];
              if (ok) {
                toastBus.emit({ severity: "ok", message: t(ok) });
                return;
              }
              const reason = body.problems?.join("; ") || body.reason || body.status;
              const key =
                body.status === "pending" || body.status === "blocked" || body.status === "conflict"
                  ? body.status
                  : "failed";
              toastBus.emit({ severity: "error", message: t(`toast.${key}`, { reason }) });
            },
          },
        )
      }
      size="sm"
    >
      {t("button")}
    </Button>
  );
}
