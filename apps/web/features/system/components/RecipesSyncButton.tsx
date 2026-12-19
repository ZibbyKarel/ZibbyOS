"use client";

import { useTranslations } from "next-intl";
import { Button } from "@zibby/design-system";
import { toastBus } from "../../../components/Toaster/toastBus";
import { useSyncRecipesMutation } from "../mutations/useSyncRecipesMutation";

export enum RecipesSyncButtonTestId {
  Button = "recipes-sync-button",
}

/** AI sub-nav action: pull the recipes repo, then toast what happened. */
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
              if (body.status === "updated") {
                toastBus.emit({ severity: "ok", message: t("updated") });
              } else if (body.status === "cloned") {
                toastBus.emit({ severity: "ok", message: t("cloned") });
              } else if (body.status === "up-to-date") {
                toastBus.emit({ severity: "ok", message: t("upToDate") });
              } else {
                toastBus.emit({
                  severity: "error",
                  message: t("failed", { reason: body.reason ?? body.status }),
                });
              }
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
