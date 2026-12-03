"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { Typography } from "@zibby/design-system";
import { FloatingFormWindow } from "../../../components/FloatingFormWindow";
import { apiErrorMessage } from "../../../state/apiErrorMessage";
import { buildCreateGoalInput } from "../goalForm";
import { useCreateGoalMutation } from "../mutations";
import { GoalForm } from "./GoalForm";

export interface NewGoalSheetProps {
  onClose: () => void;
}

/**
 * The create form body (births a paused goal, then opens its detail page) — also hosted by the chat
 * overlay's side panel.
 */
export function NewGoalBody({ onClose }: NewGoalSheetProps) {
  const t = useTranslations("goals");
  const router = useRouter();
  const create = useCreateGoalMutation();
  return (
    <GoalForm
      error={create.isError ? (apiErrorMessage(create.error) ?? t("actionFailed")) : undefined}
      onCancel={onClose}
      onSubmit={(values) => {
        const body = buildCreateGoalInput(values);
        create.mutate(
          { body },
          {
            onSuccess: () => {
              onClose();
              router.push(`/work/goals/${encodeURIComponent(body.id)}`);
            },
          },
        );
      }}
      pending={create.isPending}
      submitLabel={t("form.create")}
    />
  );
}

/**
 * The CREATE-ONLY goal window (the same floating window as the new-task and note UIs): editing
 * lives on the goal's detail page (it mounts the same {@link GoalForm}).
 */
export function NewGoalSheet({ onClose }: NewGoalSheetProps) {
  const t = useTranslations("goals");
  const tk = useTranslations();
  return (
    <FloatingFormWindow
      closeLabel={tk("common.close")}
      onClose={onClose}
      title={
        <Typography mono size="md" type="note" weight="bold">
          {t("form.createTitle")}
        </Typography>
      }
    >
      <NewGoalBody onClose={onClose} />
    </FloatingFormWindow>
  );
}
