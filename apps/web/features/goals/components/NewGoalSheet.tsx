"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { Container, Sheet } from "@zibby/design-system";
import { apiErrorMessage } from "../../../state/apiErrorMessage";
import { buildCreateGoalInput } from "../goalForm";
import { useCreateGoalMutation } from "../mutations";
import { GoalForm } from "./GoalForm";

export interface NewGoalSheetProps {
  onClose: () => void;
}

/**
 * The CREATE-ONLY goal sheet (the same right-edge `Sheet` as the new-task sheet): births a paused
 * goal and navigates to its detail page, where editing lives (it mounts the same {@link GoalForm}).
 */
export function NewGoalSheet({ onClose }: NewGoalSheetProps) {
  const t = useTranslations("goals");
  const tk = useTranslations();
  const router = useRouter();
  const create = useCreateGoalMutation();
  return (
    <Sheet
      open
      ariaLabel={t("form.createTitle")}
      closeLabel={tk("common.close")}
      onClose={onClose}
      title={t("form.createTitle")}
      width="xl"
    >
      <Container padding={["200", "250"]}>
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
      </Container>
    </Sheet>
  );
}
