"use client";

import { Typography } from "@zibby/design-system";
import { useTranslations } from "next-intl";
import { apiErrorMessage } from "../../../state/apiErrorMessage";
import { apiErrorStatus } from "../../../state/apiErrorStatus";
import { isOperatorTokenError } from "../../../state/operatorToken";
import { OperatorTokenNotice } from "../../ai-providers";

export enum ActionErrorTestId {
  Root = "blackboard-action-error",
}

/** Why an operator write failed: missing token, a changed record (409) or anything else. */
export function ActionError({ error }: { error: unknown }) {
  const t = useTranslations("blackboard.errors");
  if (!error) return null;
  if (isOperatorTokenError(error)) return <OperatorTokenNotice />;
  const reason = apiErrorMessage(error);
  return (
    <Typography data-testid={ActionErrorTestId.Root} role="alert" size="sm" tone="bad" type="text">
      {apiErrorStatus(error) === 409 ? t("conflict", { reason: reason ?? "" }) : t("failed")}
    </Typography>
  );
}
